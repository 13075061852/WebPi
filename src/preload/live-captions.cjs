// Isolated preload. The page has no bridge. Positions are read by the main
// process from the screen cursor, not supplied as arbitrary window bounds.
const { ipcRenderer } = require('electron');
const send = command => ipcRenderer.send('halo:caption-control', command);
const floatingActions = ['smaller', 'larger', 'reset', 'minimize'];
const dockActions = ['switch-side', 'restore'];
let visible = false, interactive = false, hovering = false, captured, dragFrame;
let dock = null, canDock = false;

function hit(target) {
  const element = target?.closest?.('[data-edge], button[data-action]');
  if (!element) return;
  const { action, edge } = element.dataset;
  if (dock) return dockActions.includes(action) ? element : undefined;
  if (edge || floatingActions.includes(action) || (canDock && action === 'taskbar')) return element;
}
function hover(target, event = undefined) {
  if (captured) return;
  const inside = !!target?.closest?.('main');
  if (inside !== hovering) {
    hovering = inside;
    document.body.toggleAttribute('data-hover', inside);
    if (dock && visible) follow();
    // The first forwarded mousemove may itself reveal a button beneath
    // the cursor. Make it clickable without requiring a second movement.
    if (inside && event) target = document.elementFromPoint(event.clientX, event.clientY);
  }
  const value = !!hit(target);
  if (value === interactive) return;
  interactive = value;
  send({ action: 'interactive', value });
}
// Electron forwards mousemove while clicks pass through the caption text.
document.addEventListener('mousemove', event => {
  if (visible && event.isTrusted) hover(event.target, event);
});
document.addEventListener('mouseleave', () => {
  if (visible) hover(null);
});
document.addEventListener('click', event => {
  if (!visible || !event.isTrusted || captured || event.button !== 0) return;
  const action = hit(event.target)?.dataset.action;
  if (action) send({ action });
});

document.addEventListener('pointerdown', event => {
  if (!visible || !event.isTrusted || captured || event.button !== 0) return;
  const handle = hit(event.target);
  const edge = handle?.dataset.edge;
  if (!edge) return;
  event.preventDefault();
  handle.setPointerCapture(event.pointerId);
  hover(handle);
  captured = { handle, id: event.pointerId };
  document.body.toggleAttribute('data-dragging', true);
  send({ action: 'begin', edge });
});
document.addEventListener('pointermove', event => {
  if (!captured || !event.isTrusted || event.pointerId !== captured.id || dragFrame != null) return;
  dragFrame = requestAnimationFrame(() => {
    dragFrame = undefined;
    send({ action: 'drag' });
  });
});
function endDrag(event = undefined) {
  if (!captured || (event && (!event.isTrusted || event.pointerId !== captured.id))) return;
  const { handle, id } = captured;
  captured = undefined;
  if (dragFrame != null) {
    // 'end' samples the final cursor position even between paint frames.
    cancelAnimationFrame(dragFrame);
    dragFrame = undefined;
  }
  if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
  document.body.toggleAttribute('data-dragging', false);
  send({ action: 'end' });
  hover(event?.type === 'pointerup' ? document.elementFromPoint(event.clientX, event.clientY) : null);
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) document.addEventListener(type, endDrag);

function follow() {
  // Scroll after both rows have their final height, including a previous
  // response shrinking to one line when a new speaker appears.
  for (const words of document.querySelectorAll('main > div:not([hidden]) > span')) {
    words.scrollTop = words.scrollHeight;
    // Compact lines never wrap. Follow their tail as buttons appear and
    // disappear. A right-to-left line scrolls towards negative offsets.
    if (words.scrollWidth > words.clientWidth) {
      words.scrollLeft = words.scrollWidth;
      if (!words.scrollLeft) words.scrollLeft = -words.scrollWidth;
    } else words.scrollLeft = 0;
  }
}
window.addEventListener('resize', follow);

ipcRenderer.on('halo:caption-rows', (_event, rows, layout) => {
  visible = rows.length > 0;
  const nextDock = visible && ['left', 'right'].includes(layout?.dock) ? layout.dock : null;
  if (!visible || nextDock !== dock) {
    endDrag();
    hover(null);
  }
  dock = nextDock;
  canDock = visible && layout?.canDock === true;
  document.body.toggleAttribute('data-docked', !!dock);
  document.body.toggleAttribute('data-light', !!dock && layout?.light === true);
  document.body.toggleAttribute('data-can-dock', canDock);
  const lines = document.querySelectorAll('main > div');
  lines.forEach((line, index) => {
    const row = rows[index];
    line.toggleAttribute('hidden', !row);
    line.setAttribute('data-speaker', row?.speaker || '');
    line.querySelector('strong').textContent = !row ? '' : row.speaker === 'user' ? '我' : '星环';
    line.querySelector('span').textContent = row?.text || '';
  });
  follow();
});
