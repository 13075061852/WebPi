// Minimal DOM for the renderer benchmark: count all writes, including appends
// and updates of the live tail. The Electron suite separately checks real nodes.
export function markdownElement() {
  let base = '', tail, last = null;
  const counts = { resets: 0, appends: 0, tailWrites: 0, chars: 0 };
  function insert(html) {
    counts.chars += html.length;
    const marker = '<span class="md-tail">';
    const pos = html.lastIndexOf(marker);
    base += pos < 0 ? html : html.slice(0, pos);
    last = base ? {} : null;
    if (pos < 0) return;
    let body = html.slice(pos + marker.length, -7);
    tail = {
      set innerHTML(value) { counts.chars += value.length; counts.tailWrites++; body = value; },
      get innerHTML() { return body; },
      remove() { tail = null; },
    };
  }
  return {
    counts,
    get lastElementChild() { return tail || last; },
    get innerHTML() { return base + (tail ? '<span class="md-tail">' + tail.innerHTML + '</span>' : ''); },
    set innerHTML(value) { counts.resets++; base = ''; tail = null; insert(value); },
    insertAdjacentHTML(position, html) {
      if (position !== 'beforeend' || tail) throw Error('Unexpected markdown append');
      counts.appends++;
      insert(html);
    },
  };
}
