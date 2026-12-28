// UI Automation reports physical rectangles. Convert each taskbar once,
// mapping its children relative to the same monitor on mixed-DPI desktops.
function slotsOnBar(screen, raw) {
  const { x, y, width, height } = screen.screenToDipRect(null, raw);
  const display = screen.getDisplayMatching({ x, y, width, height });
  const bounds = display.bounds;
  const top = Math.max(y, bounds.y), bottom = Math.min(y + height, bounds.y + bounds.height);
  // Ignore vertical and auto-hidden taskbars, or a missing accessibility tree.
  if (width < height || bottom - top < 28 || !raw.occupied.length) return;
  const scale = width / raw.width;
  const end = Math.min(x + width, bounds.x + bounds.width);
  const center = x + width / 2;
  const intervals = raw.occupied.filter(r => r.y < raw.y + raw.height && r.y + r.height > raw.y)
    .map(r => [Math.floor(x + (r.x - raw.x) * scale), Math.ceil(x + (r.x + r.width - raw.x) * scale)])
    .filter(([start, stop]) => start < end && stop > x)
    .sort((a, b) => a[0] - b[0]);
  if (!intervals.length) return;
  // Use the full visible taskbar as a transparent alignment box. A small
  // window may be enlarged by Windows after its top edge was calculated.
  const h = bottom - top;
  const maxWidth = 232;
  const slots = {};
  function consider(side, left, right) {
    const w = Math.min(maxWidth, right - left);
    if (w < 120 || w < (slots[side]?.width ?? 0)) return;
    if (side === 'right' && w === slots.right?.width) return;
    slots[side] = { x: side === 'left' ? right - w : left, y: top, width: w, height: h };
  }
  // Prefer the two gaps immediately beside the centered app buttons. With
  // left-aligned icons the same long gap can accommodate either preference.
  let cursor = Math.max(x, bounds.x);
  for (const [start, stop] of [...intervals, [end, end]]) {
    const margin = Math.min(16, Math.max(6, Math.floor((start - cursor - 120) / 2)));
    const left = cursor + margin, right = start - margin;
    if (left < center && right > center) {
      consider('left', left, Math.min(right, left + maxWidth));
      consider('right', Math.max(left, right - maxWidth), right);
    } else consider(right <= center ? 'left' : 'right', left, right);
    cursor = Math.max(cursor, stop);
  }
  return { id: display.id, slots };
}

export function captionSlots(screen, bars, anchor) {
  const preferred = screen.getDisplayMatching(anchor).id;
  const candidates = (bars || []).map(raw => slotsOnBar(screen, raw)).filter(Boolean);
  return (candidates.find(bar => bar.id === preferred) ?? candidates[0])?.slots ?? {};
}
