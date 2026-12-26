import { peekQueue, replaceQueue } from './queue-promotion.mjs';

// Pi 1.10.0 has no public operation to start an idle follow-up queue. Keep this
// adapter beside queue-promotion: inputs here already passed SDK handlers and
// skill/template expansion, so starting them must not process that input twice.
export async function startCompactionQueue(session) {
  if (session.isStreaming || session.isCompacting || !session.pendingMessageCount) return;
  if (typeof session._startRun !== 'function' || typeof session._emitQueueUpdate !== 'function') {
    throw new Error('当前核心不支持压缩后执行队列');
  }
  const agent = session.agent;
  const steering = session.getSteeringMessages().length > 0;
  const queue = steering ? session._steeringMessages : session._followUpMessages;
  const kind = steering ? 'steering' : 'followUp';
  const [message, ...rest] = peekQueue(session, kind);
  if (!message || rest.length + 1 !== queue.length) throw new Error('压缩后的消息队列已变化');
  replaceQueue(agent, kind, rest);
  let started = false;
  /** @type {(() => void) | undefined} */
  let unsubscribe;
  try {
    await session._startRun({ messageType: 'user',
      prompt: message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'),
      images: message.content.filter(part => part.type === 'image') }, () => {
      started = true;
      // Pi removes the first matching text on message_start. If the text
      // repeats, let that event consume the correct entry exactly once.
      if (queue.indexOf(queue[0], 1) < 0 && !(steering && session.getFollowUpMessages().includes(queue[0]))) {
        queue.shift();
        session._emitQueueUpdate();
      } else {
        // Image resizing can append hints, preventing Pi's text match. Only
        // remove a leftover display entry, never the next identical message.
        unsubscribe = session.subscribe(event => {
          if (event.type !== 'message_start' || event.message.role !== 'user') return;
          unsubscribe?.();
          unsubscribe = undefined;
          if (queue.length > peekQueue(session, kind).length) {
            queue.shift();
            session._emitQueueUpdate();
          }
        });
      }
    });
  } catch (error) {
    if (!started) {
      // Preparation failed before accepting the user message. Keep it retryable.
      replaceQueue(agent, kind, [message, ...peekQueue(session, kind)]);
      session._emitQueueUpdate();
    }
    throw error;
  } finally { unsubscribe?.(); }
}
