// Pi polls steering before prepareRequest and after finishTurn. Only interrupt
// between those boundaries: aborting before a poll would consume the new input
// on a dead signal. Keep AgentSession alive so it continues with a fresh signal.
export function installImmediateSteering(session) {
  const { agent } = session;
  const { prepareRequest, finishTurn } = agent;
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

function takeQueuedMessage(session, kind, index, expected) {
  if (kind !== 'steering' && kind !== 'followUp') throw new Error('无效的队列类型');
  const pending = kind === 'steering' ? session.getSteeringMessages() : session.getFollowUpMessages();
  if (!Number.isInteger(index) || index < 0 || index >= pending.length || JSON.stringify(pending) !== JSON.stringify(expected)) {
    throw new Error('队列已变化，请重新确认');
  }
  const messages = peekQueue(session, kind);
  if (messages.length !== pending.length) throw new Error('消息正在执行，请稍后重试');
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
