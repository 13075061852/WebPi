import { AsyncLocalStorage } from 'node:async_hooks';
import { liveLanguages } from '../shared/live-voices.mjs';

// Input hooks can await before Pi builds its user message. Capture that exact
// object on the submitting async chain, even with simultaneous identical text.
const submissions = new AsyncLocalStorage();
export function trackSubmittedMessage(session, owner, submit) {
  return submissions.run({ agent: session.agent, owner }, submit);
}

// Pi polls steering before prepareRequest and after finishTurn. Only interrupt
// between those boundaries: aborting before a poll would consume the new input
// on a dead signal. Keep AgentSession alive so it continues with a fresh signal.
export function installImmediateSteering(session) {
  const { agent } = session;
  const voiceTasks = new WeakMap();
  // Pi passes these same objects to message_start, including after promotion.
  // The association stays in memory and never enters a persisted user message.
  for (const method of ['prompt', 'steer', 'followUp']) {
    const submit = agent[method];
    agent[method] = function (input, ...args) {
      const record = submissions.getStore();
      if (record?.agent === agent) {
        const message = Array.isArray(input) ? input.find(m => m.role === 'user') : input;
        if (message?.role === 'user') {
          record.owner.message = message;
          voiceTasks.set(message, record.owner);
          // A prompt's async context can live on through later turns.
          record.owner = record.agent = undefined;
        }
      }
      return submit.call(this, input, ...args);
    };
  }
  const { prepareRequest, finishTurn, beforeToolCall, transformContext } = agent;
  // Pi rebuilds its system prompt after prepareRequest. Add the language to
  // that final projection, never to the stored message or the next request.
  agent.transformContext = async (messages, signal) => {
    const user = messages.findLast(message => message.role === 'user');
    const work = voiceTasks.get(user);
    const projected = transformContext ? await transformContext.call(agent, messages, signal) : messages;
    if (!work) return projected;
    const language = liveLanguages.find(item => item.id === work.language);
    if (!language) return projected;
    const spoken = language.id === 'yue' ? '粤语口语，使用粤语用字' : language.name;
    const instruction = '本轮语音答复请用自然的' + spoken + '，简洁说明结果。翻译、引用、代码和交付物的语言遵照用户要求。';
    const [head, ...rest] = projected;
    if (head?.role !== 'system') return [{ role: 'system', content: instruction, timestamp: 0 }, ...projected];
    const content = typeof head.content === 'string' ? head.content + '\n\n' + instruction
      : [...head.content, { type: 'text', text: instruction }];
    return [{ ...head, content }, ...rest];
  };
  // A voice question about the screen must never become a click, a shell
  // command, or another change. Scope the guard to that exact Pi turn, even
  // when the question was queued and the user has since ended the call.
  agent.beforeToolCall = (request, signal) => {
    const user = request.context.messages.findLast(message => message.role === 'user');
    if (voiceTasks.get(user)?.readOnlyDesktop && (request.toolCall.name !== 'desktop_control' ||
        !['list', 'inspect', 'screenshot', 'revoke'].includes(request.args?.action))) {
      return { block: true, reason: '这轮仅查看指定窗口。只能用 desktop_control 的 list、inspect、screenshot 和 revoke。无法观察时说明具体原因。' };
    }
    return beforeToolCall?.call(agent, request, signal);
  };
  let activeSignal;
  agent.steeringMode = 'all';
  agent.prepareRequest = (request, signal) => {
    // Input can arrive while the SDK is normalizing images from its last
    // poll. Do not start another provider call with an already stale prompt.
    if (signal && agent.steeringQueue?.hasItems() && session.getSteeringMessages().length) {
      agent.abort();
      signal.throwIfAborted();
    }
    activeSignal = signal;
    return prepareRequest?.(request, signal);
  };
  agent.finishTurn = async (turn, signal) => {
    activeSignal = undefined;
    const decision = await finishTurn?.(turn, signal);
    // A cancelled tool batch still produces its paired results. End this
    // inner loop before it can dequeue steering or unrelated follow-ups.
    return signal?.aborted ? { action: 'end' } : decision;
  };
  return (compactionReason) => {
    if (!session.isStreaming && !compactionReason) return;
    if (!session.getSteeringMessages().length) return;
    // Overflow recovery is required before the provider can accept more input.
    if (compactionReason === 'manual' || compactionReason === 'threshold') session.abortCompaction();
    if (!session.isStreaming) return;
    if (session.isRetrying) session.abortRetry();
    else if (activeSignal && activeSignal === agent.signal && !activeSignal.aborted) agent.abort();
  };
}

// Pi 1.10.0 exposes only whole-queue clearing. Read and replace synchronously
// so the running agent cannot consume a different item midway.
export function peekQueue(session, kind) {
  // peekQueuedMessages() falls through to follow-ups while a steering image
  // has already been dequeued but is still being normalized for display.
  const queue = kind === 'steering' ? session.agent.steeringQueue : session.agent.followUpQueue;
  if (typeof queue?.peek !== 'function' || typeof session._emitQueueUpdate !== 'function' ||
      !Array.isArray(session._steeringMessages) || !Array.isArray(session._followUpMessages)) {
    throw new Error('当前核心不支持调整等待消息');
  }
  const previous = queue.mode;
  try {
    queue.mode = 'all';
    return queue.peek();
  } finally { queue.mode = previous; }
}

export function replaceQueue(agent, kind, messages) {
  if (kind === 'steering') agent.clearSteeringQueue(); else agent.clearFollowUpQueue();
  for (const message of messages) {
    if (kind === 'steering') agent.steer(message); else agent.followUp(message);
  }
}

// A later voice correction must follow its own queued message, not interrupt
// whoever is currently using the agent. Only allow edits to the exact plain
// text object captured on submission, even when another item has the same text.
export function queuedTextEditor(session, message, text) {
  if (message?.role !== 'user' || message.content?.length !== 1 || message.content[0].type !== 'text') return;
  return replacement => {
    const current = peekQueue(session, 'followUp');
    const position = current.indexOf(message);
    if (position < 0 || current.length !== session._followUpMessages.length ||
        session._followUpMessages[position] !== text || message.content[0].text !== text) return false;
    message.content[0].text = replacement;
    session._followUpMessages[position] = replacement;
    text = replacement;
    session._emitQueueUpdate();
    return true;
  };
}

function checkedQueue(session, kind, index) {
  if (kind !== 'steering' && kind !== 'followUp') throw new Error('无效的队列类型');
  const pending = kind === 'steering' ? session.getSteeringMessages() : session.getFollowUpMessages();
  if (!Number.isSafeInteger(index) || index < 0 || index >= pending.length) {
    throw new Error('队列已变化，请重新确认');
  }
  const messages = peekQueue(session, kind);
  if (messages.length !== pending.length) throw new Error('消息正在执行，请稍后重试');
  return { pending, messages };
}

export function reorderQueuedMessage(session, { kind, index, toIndex, queue }, attachments) {
  const { pending, messages } = checkedQueue(session, kind, index);
  if (!Number.isSafeInteger(toIndex) || toIndex < 0 || toIndex >= pending.length ||
      !Array.isArray(queue) || queue.length !== pending.length || pending.some((text, i) => {
        const message = messages[i], first = message?.content?.[0];
        return text !== queue[i] || message?.role !== 'user' || first?.type !== 'text' || first.text !== text;
      })) throw new Error('队列已变化，请重新确认');
  if (index === toIndex) return;

  // Pi's PendingMessageQueue drains its messages array. Check this private
  // layout before writing and swap whole arrays without clearing or submitting
  // anything. The original objects carry Pi's image and voice associations.
  const steering = kind === 'steering';
  const slots = [
    { owner: steering ? session.agent.steeringQueue : session.agent.followUpQueue, key: 'messages' },
    { owner: session, key: steering ? '_steeringMessages' : '_followUpMessages' },
    { owner: attachments, key: kind },
  ].map(({ owner, key }) => {
    const slot = Object.getOwnPropertyDescriptor(owner, key);
    if (!slot?.writable || !Array.isArray(slot.value) || slot.value.length !== pending.length) {
      throw new Error('当前核心不支持调整等待消息');
    }
    const next = [...slot.value];
    next.splice(toIndex, 0, next.splice(index, 1)[0]);
    return { owner, key, previous: slot.value, next };
  });
  if (slots[1].previous !== pending || messages.some((message, i) => message !== slots[0].previous[i])) {
    throw new Error('当前核心不支持调整等待消息');
  }
  try {
    for (const { owner, key, next } of slots) owner[key] = next;
    session._emitQueueUpdate();
  } catch (error) {
    for (const { owner, key, previous } of slots) owner[key] = previous;
    throw error;
  }
}

// Queue updates rebuild the visible rows. Only reuse previews for the same
// image object, after validating its current session and position.
const thumbnails = new WeakMap();
export function queuedImage(session, { kind, index, imageIndex, thumbnail = false }, nativeImage) {
  const { pending, messages } = checkedQueue(session, kind, index);
  const message = messages[index];
  const parts = message?.content;
  if (message?.role !== 'user' || !Array.isArray(parts) || parts[0]?.type !== 'text' || parts[0].text !== pending[index]) {
    throw new Error('队列已变化，请重新确认');
  }
  const image = Number.isSafeInteger(imageIndex) && imageIndex >= 0 && parts.filter(part => part?.type === 'image')[imageIndex];
  if (!image || typeof image.data !== 'string' || !image.data ||
      typeof image.mimeType !== 'string' || !/^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/i.test(image.mimeType)) {
    throw new Error('图片已不可用，请重新打开预览');
  }
  if (!thumbnail) return `data:${image.mimeType};base64,${image.data}`;
  const cached = thumbnails.get(image);
  if (cached) return cached;
  // Re-encode even a small source. Never fall back to the original bytes on decode or resize failure.
  try {
    const source = nativeImage.createFromBuffer(Buffer.from(image.data, 'base64'));
    if (source.isEmpty()) return '';
    const { width, height } = source.getSize();
    const scale = Math.min(1, 96 / Math.max(width, height));
    const thumb = scale === 1 ? source : source.resize({
      width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)),
    });
    const size = thumb.getSize();
    if (thumb.isEmpty() || Math.max(size.width, size.height) > 96) return '';
    const png = thumb.toPNG();
    if (!png.length || png.length > 65536) return '';
    const url = 'data:image/png;base64,' + png.toString('base64');
    thumbnails.set(image, url);
    return url;
  } catch { return ''; }
}

function takeQueuedMessage(session, kind, index, expected) {
  const { pending, messages } = checkedQueue(session, kind, index);
  if (JSON.stringify(pending) !== JSON.stringify(expected)) throw new Error('队列已变化，请重新确认');
  replaceQueue(session.agent, kind, messages.filter((_, i) => i !== index));
  (kind === 'steering' ? session._steeringMessages : session._followUpMessages).splice(index, 1);
  return messages[index];
}

export function promoteQueuedMessage(session, index, expected, beforeEmit = () => {}) {
  // Preserve the SDK's exact message object (including image normalization
  // tracking), and publish a single atomic update instead of clearing both queues.
  const message = takeQueuedMessage(session, 'followUp', index, expected);
  session.agent.steer(message);
  session._steeringMessages.push(expected[index]);
  beforeEmit();
  session._emitQueueUpdate();
}

export function removeQueuedMessage(session, kind, index, expected, beforeEmit = () => {}) {
  const message = takeQueuedMessage(session, kind, index, expected);
  beforeEmit();
  session._emitQueueUpdate();
  return message;
}
