// Keep the reader's position independent of the size of each incoming delta.
export function initChatScroll() {
  const messages = document.getElementById('messages');
  const button = document.getElementById('chatJump');
  const label = document.getElementById('chatJumpLabel');
  let following = true;
  let streaming = false;
  let pinnedTop = 0;
  const atEnd = () => messages.scrollHeight - messages.clientHeight - messages.scrollTop <= 2;

  function render() {
    button.hidden = !streaming && following;
  }

  function scrollDown(force = false) {
    if (messages.classList.contains('restoring')) return;
    // A wheel/keyboard scroll may have happened before its scroll event fires.
    if (!force && following && messages.scrollTop < pinnedTop - 2 && !atEnd()) following = false;
    if (force || following) {
      // Smooth scrolling restarts on each token and can never catch up.
      messages.scrollTo({ top: messages.scrollHeight, behavior: 'instant' });
      pinnedTop = messages.scrollTop;
      following = true;
    } else if (atEnd()) {
      following = true;
      pinnedTop = messages.scrollTop;
    }
    render();
  }

  messages.addEventListener('scroll', () => {
    following = atEnd();
    if (following) pinnedTop = messages.scrollTop;
    render();
  }, { passive: true });
  button.addEventListener('click', () => scrollDown(true));

  // Composer resizing and delayed layout in the latest reply can move the end.
  // Observe only two elements, even in a long conversation.
  const resize = new ResizeObserver(() => scrollDown());
  resize.observe(messages);
  let tail = messages.lastElementChild;
  if (tail) resize.observe(tail);
  new MutationObserver(() => {
    if (tail === messages.lastElementChild) return;
    if (tail) resize.unobserve(tail);
    tail = messages.lastElementChild;
    if (tail) resize.observe(tail);
    else scrollDown(true);
  }).observe(messages, { childList: true });

  function setStreaming(active) {
    if (active === streaming) return;
    streaming = active;
    button.classList.toggle('is-streaming', active);
    label.textContent = active ? '正在输出' : '回到底部';
    button.setAttribute('aria-label', active ? '正在输出，点击回到底部' : '回到底部');
    render();
  }
  return { scrollDown, setStreaming };
}
