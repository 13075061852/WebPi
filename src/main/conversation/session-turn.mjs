import { OutputRate } from '../../shared/output-rate.mjs';

// Each session keeps its own in-flight state, including when it is in the background.
// Only snapshots and forwarded events cross the renderer boundary.
export class SessionTurn {
  constructor() {
    this.reset();
  }

  reset() {
    // Tool IDs come from the model. Keep even prototype names as ordinary keys.
    this.partial = null;
    this.thinking = null;
    this.thinkParts = new Map();
    this.thoughtsByMessage = new WeakMap();
    this.activeTools = Object.create(null);
    this.toolTimings = Object.create(null);
    this.pendingToolResults = new Map();
    this.imageProgress = Object.create(null);
    this.videoProgress = Object.create(null);
    this.subagentProgress = Object.create(null);
  }

  update(event) {
    if (event.type === 'agent_start' || event.type === 'agent_settled') {
      if (event.type === 'agent_start') this.startedAt = Date.now();
      // The bridge still needs startedAt at settlement. Rates reset on the next user message.
      this.reset();
      return event;
    }
    if (event.type === 'message_start' && event.message?.role === 'user') {
      this.outputRate = new OutputRate();
      this.rateUserTimestamp = event.message.timestamp;
    }
    if (event.type === 'message_start' && event.message?.role === 'assistant') {
      (this.outputRate ||= new OutputRate()).start();
      this.partial = event.message;
      this.thinking = null;
      this.thinkParts = new Map();
    }
    const update = event.type === 'message_update' && event.assistantMessageEvent;
    if (update?.partial) this.partial = update.partial;
    if (update && ['text_delta', 'thinking_delta', 'toolcall_delta'].includes(update.type)) {
      (this.outputRate ||= new OutputRate()).delta(update.delta);
    }
    // Match the renderer's thinking boundaries even while this session is in the background.
    const assistantEnd = event.type === 'message_end' && event.message?.role === 'assistant';
    const toolEvent = event.type === 'tool_execution_start' || event.type === 'tool_execution_end';
    const closeThink = this.thinking && (update?.type === 'text_delta' || event.type === 'tool_execution_start' || assistantEnd);
    let forwardedEvent = event;
    if (toolEvent || closeThink || (update?.type === 'thinking_delta' && !this.thinking)) {
      forwardedEvent = { ...event, stepAt: Date.now() };
    }
    if (update?.type === 'thinking_delta') {
      this.thinking ||= { start: forwardedEvent.stepAt };
      this.thinkParts.set(update.contentIndex ?? 0, this.thinking);
    } else if (closeThink) {
      this.thinking.end = forwardedEvent.stepAt;
      this.thinking = null;
    }
    if (event.type === 'message_end') {
      this.partial = null;
      if (event.message?.role === 'toolResult') this.pendingToolResults.delete(event.message.toolCallId);
    }
    if (assistantEnd) {
      if (this.thinkParts.size) this.thoughtsByMessage.set(event.message, this.thinkParts);
      this.outputRate?.end(event.message.usage);
    }
    if (toolEvent) this.#recordTool(event, forwardedEvent.stepAt);
    if (event.type === 'tool_execution_update') return this.#updateProgress(event);
    if (assistantEnd && this.outputRate?.ms > 0) {
      forwardedEvent = { ...forwardedEvent, outputRate: this.outputRate.snapshot() };
    }
    return forwardedEvent;
  }

  #recordTool(event, stepAt) {
    const id = event.toolCallId;
    if (typeof id !== 'string' || !id) return;
    if (event.type === 'tool_execution_start') {
      if (!Object.hasOwn(this.activeTools, id)) this.toolTimings[id] = { start: stepAt };
      this.pendingToolResults.delete(id);
      this.activeTools[id] = event.toolName;
      return;
    }
    // Keep completed tools until settlement so a live restore can time the entire group.
    const timing = this.toolTimings[id];
    if (timing && timing.end === undefined) {
      timing.end = stepAt;
      // Parallel calls finish independently, but Pi publishes their messages together.
      this.pendingToolResults.set(id, {
        role: 'toolResult', toolCallId: id, toolName: this.activeTools[id], isError: !!event.isError,
        content: event.result?.content, durationMs: event.durationMs, timestamp: stepAt,
        ...(this.activeTools[id] === 'delegate_tasks' && { details: event.result?.details }),
      });
    }
    delete this.activeTools[id];
    delete this.imageProgress[id];
    delete this.videoProgress[id];
    delete this.subagentProgress[id];
  }

  #updateProgress(event) {
    const id = event.toolCallId;
    const tool = this.activeTools[id];
    const details = (event.partialResult || event.partial || event.result)?.details;
    if (tool === 'delegate_tasks') {
      if (Array.isArray(details?.subagents)) this.subagentProgress[id] = details.subagents;
    } else if (tool === 'image_generate') {
      const progress = details?.imageProgress;
      if (progress) this.imageProgress[id] = { stage: progress.stage, startedAt: progress.startedAt };
    } else if (tool === 'video_generate') {
      if (details && details.model && details.provider && !details.confirmation && details.status !== 'awaiting_confirmation') {
        this.videoProgress[id] = {
          status: details.status, provider: details.provider, provider_name: details.provider_name,
          model: details.model, duration: details.duration, resolution: details.resolution, ratio: details.ratio,
          prompt: details.prompt, hasFirstFrame: details.hasFirstFrame, task_id: details.task_id,
          progress: details.progress, estimate: details.estimate || details.billing?.estimate || null,
          startedAt: details.startedAt || this.videoProgress?.[id]?.startedAt || Date.now(),
        };
      } else if (details?.confirmation || details?.status === 'awaiting_confirmation') {
        delete this.videoProgress[id];
      }
    } else if (tool === 'desktop_control' && typeof details?.desktopProgress === 'string') {
      return { type: 'desktop_progress', toolCallId: id, message: details.desktopProgress };
    }
    return event;
  }

  snapshot() {
    const partial = this.partial ? structuredClone(this.partial) : null;
    if (partial?.role === 'assistant') {
      for (const [part, timing] of this.thinkParts) {
        if (partial.content?.[part]?.type === 'thinking') partial.content[part].stepTiming = { ...timing };
      }
    }
    return {
      partial,
      startedAt: this.startedAt || null, activeTools: { ...this.activeTools }, toolTimings: structuredClone(this.toolTimings),
      imageProgress: structuredClone(this.imageProgress), videoProgress: structuredClone(this.videoProgress),
      subagentProgress: structuredClone(this.subagentProgress),
    };
  }
}
