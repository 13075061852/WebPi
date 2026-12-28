// Project the SDK stream only at the final IPC boundary. The desktop observer,
// notification code and session snapshots still need the original events.
export function rendererEvent(payload, focusedId) {
  const { event, sessionId } = payload;
  const background = sessionId && focusedId && sessionId !== focusedId;
  const type = event?.type;
  if (type === 'message_update') {
    // Both message and assistantMessageEvent.partial may contain the entire
    // growing answer. Re-cloning them every token costs quadratic IPC traffic.
    const part = event.assistantMessageEvent;
    if (background || !['text_delta', 'thinking_delta', 'toolcall_delta'].includes(part?.type)) return null;
    return { ...payload, event: { type, ...(event.stepAt && { stepAt: event.stepAt }),
      assistantMessageEvent: { type: part.type, delta: part.delta } } };
  }
  if (background && type === 'tool_execution_update') return null;
  if (type === 'agent_end') return { ...payload, event: { type, willRetry: event.willRetry } };
  // The renderer only observes the boundary. Large screenshots and tool
  // output are already sent with tool_execution_end.
  if (type === 'turn_end' || (type === 'message_end' && event.message?.role === 'toolResult')) {
    return { ...payload, event: { type } };
  }
  return payload;
}
