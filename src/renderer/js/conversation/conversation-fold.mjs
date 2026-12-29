// Shared by project, repository and remote server conversation groups.
export function addConversationFold(toggle, children, collapsed, key, name, onChange = () => {}) {
  const fold = document.createElement('button');
  fold.className = 'conversation-fold';
  fold.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>';
  let animation = null;
  const sync = () => {
    const expanded = !collapsed.has(key);
    fold.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-expanded', String(expanded));
    fold.setAttribute('aria-label', (expanded ? '收起' : '展开') + name + '的会话');
    fold.title = expanded ? '收起会话' : '展开会话';
  };
  sync();
  const toggleExpanded = e => {
    e.stopPropagation();
    const expand = collapsed.has(key);
    const fromHeight = children.getBoundingClientRect().height;
    const style = getComputedStyle(children);
    const fromOpacity = children.hidden ? 0 : Number(style.opacity);
    const fromMargin = children.hidden ? '0px' : style.marginTop;
    animation?.cancel();
    if (expand) collapsed.delete(key); else collapsed.add(key);
    onChange();
    sync();
    children.hidden = false;
    children.inert = !expand;
    const finish = () => {
      children.hidden = !expand;
      children.style.overflow = '';
      animation = null;
    };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const targetHeight = expand ? children.scrollHeight : 0;
    const targetMargin = expand ? getComputedStyle(children).marginTop : '0px';
    children.style.overflow = 'hidden';
    animation = children.animate([
      { height: fromHeight + 'px', opacity: fromOpacity, marginTop: fromMargin },
      { height: targetHeight + 'px', opacity: expand ? 1 : 0, marginTop: targetMargin },
    ], { duration: 200, easing: 'cubic-bezier(.2,.7,.2,1)' });
    animation.onfinish = finish;
  };
  fold.addEventListener('click', toggleExpanded);
  toggle.addEventListener('click', toggleExpanded);
  toggle.before(fold);
  return sync;
}
