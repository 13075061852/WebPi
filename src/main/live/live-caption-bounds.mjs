// Electron screen points and window bounds are both in device-independent
// pixels, including on displays to the left or above the primary monitor.
const clamp = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)));
const widthFor = (area, width) => clamp(width, 240, area.width);
const heightFor = (area, height) => clamp(height, 64, Math.min(area.height, 420));
const positions = new Set(['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right']);

function fit(area, x, y, width, height) {
  return { x: clamp(x, area.x, area.x + area.width - width), y: clamp(y, area.y, area.y + area.height - height),
    width, height };
}
function place(area, width, height, position) {
  const dx = area.width - width, dy = area.height - height;
  const mx = Math.min(28, dx / 2), my = Math.min(28, dy / 2);
  const x = position.endsWith('left') ? mx : position.endsWith('right') ? dx - mx : dx / 2;
  const y = position.startsWith('top') ? my : position.startsWith('bottom') ? dy - my : dy / 2;
  return fit(area, area.x + x, area.y + y, width, height);
}
export function defaultCaptionBounds(area) {
  return place(area, widthFor(area, Math.min(420, area.width * .92)), heightFor(area, 76), 'bottom');
}
export function restoreCaptionBounds(screen, saved) {
  const fallback = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(v => Number.isInteger(v) && Math.abs(v) < 100000) ||
      saved.width <= 0 || saved.height <= 0) return defaultCaptionBounds(fallback());
  const { x, y, width, height } = saved;
  const area = screen.getDisplayMatching({ x, y, width, height }).workArea;
  if (x + width <= area.x || x >= area.x + area.width || y + height <= area.y || y >= area.y + area.height) {
    const current = fallback();
    return place(current, widthFor(current, width), heightFor(current, height), 'bottom');
  }
  return fit(area, x, y, widthFor(area, width), heightFor(area, height));
}

export function adjustCaptionBounds(area, bounds, command) {
  const { x, y, width, height } = bounds;
  if (command.action === 'reset') return defaultCaptionBounds(area);
  if (command.action === 'place' && positions.has(command.position)) return place(area, width, height, command.position);
  if (command.action === 'move' && Number.isFinite(command.x) && Number.isFinite(command.y)) {
    return fit(area, x + command.x, y + command.y, width, height);
  }
  let w, h;
  if (command.action === 'scale' && Number.isFinite(command.factor) && command.factor > 0) {
    w = width * command.factor;
    h = height * command.factor;
  } else if (command.action === 'resize') {
    w = width + (command.width ?? 0);
    h = height + (command.height ?? 0);
  } else if (command.action === 'size') {
    w = command.width ?? width;
    h = command.height ?? height;
  }
  if (!Number.isFinite(w) || !Number.isFinite(h)) return;
  w = widthFor(area, w);
  h = heightFor(area, h);
  return fit(area, x + (width - w) / 2, y + (height - h) / 2, w, h);
}

// Always use the initial grab point. Applying incremental pointer deltas
// after each resize would drift when a minimum size or an edge is reached.
export function dragCaptionBounds(area, { bounds, point, edge }, cursor) {
  const { x, y, width, height } = bounds;
  const dx = cursor.x - point.x, dy = cursor.y - point.y;
  if (edge === 'move') return fit(area, x + dx, y + dy, widthFor(area, width), heightFor(area, height));
  const left = edge.includes('w'), top = edge.includes('n');
  const w = Math.min(widthFor(area, width + (left ? -dx : edge.includes('e') ? dx : 0)),
    left ? x + width - area.x : area.x + area.width - x);
  const h = Math.min(heightFor(area, height + (top ? -dy : edge.includes('s') ? dy : 0)),
    top ? y + height - area.y : area.y + area.height - y);
  return fit(area, left ? x + width - w : x, top ? y + height - h : y, w, h);
}
