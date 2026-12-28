// The SDK owns the order. During a gesture only paint a drop marker, then
// submit one move on release. A queue update invalidates the whole gesture.
/** @param {HTMLElement} row
 * @param {(kind:'steering'|'followUp', index:number, toIndex:number) => Promise<boolean>} reorder */
export function createQueueOrder(row, reorder) {
  let drag = null, frame = 0, busy = false;

  function addGrip(chip, index, length, text) {
    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'queue-grip';
    grip.title = '拖动排序，或按 ↑ ↓ 调整顺序';
    grip.setAttribute('aria-label', `调整顺序，第 ${index + 1} 项，共 ${length} 项，${text.slice(0, 48)}`);
    grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Home End');
    grip.innerHTML = '<svg viewBox="0 0 16 20" aria-hidden="true"><circle cx="5" cy="4" r="1.45"/><circle cx="11" cy="4" r="1.45"/><circle cx="5" cy="10" r="1.45"/><circle cx="11" cy="10" r="1.45"/><circle cx="5" cy="16" r="1.45"/><circle cx="11" cy="16" r="1.45"/></svg>';
    chip.prepend(grip);
  }

  function group(chip) {
    const kind = chip.dataset.queueKind === 'steering' ? 'steering' : 'followUp';
    const peers = [...row.querySelectorAll(`.queue-chip[data-queue-kind="${kind}"]`)];
    return { kind, peers, index: peers.indexOf(chip) };
  }

  async function move({ kind, index, peers }, toIndex, keyboard = false) {
    if (busy || index === toIndex || toIndex < 0 || toIndex >= peers.length) return;
    busy = true;
    row.setAttribute('aria-busy', 'true');
    try {
      if (!await reorder(kind, index, toIndex)) return;
      const moved = row.querySelectorAll(`.queue-chip[data-queue-kind="${kind}"]`)[toIndex];
      if (!moved) return;
      moved.scrollIntoView({ block: 'nearest' });
      const grip = moved.querySelector('.queue-grip');
      if (keyboard && grip instanceof HTMLButtonElement) grip.focus({ preventScroll: true });
    } finally {
      busy = false;
      row.removeAttribute('aria-busy');
    }
  }

  function cancel() {
    if (!drag) return;
    const { id, chip, marker } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    chip.classList.remove('queue-moving');
    marker?.removeAttribute('data-drop');
    row.classList.remove('queue-sorting');
    if (row.hasPointerCapture(id)) row.releasePointerCapture(id);
  }

  function position() {
    cancelAnimationFrame(frame);
    const { peers, index, x, y } = drag;
    const bounds = row.getBoundingClientRect();
    drag.marker?.removeAttribute('data-drop');
    drag.toIndex = index;
    if (x < bounds.left || x > bounds.right || y < bounds.top - 10 || y > bounds.bottom + 10) return;
    // Scroll while the pointer rests near an edge, including when it stops moving.
    const edge = Math.min(26, bounds.height / 4);
    const dy = Math.max(0, y - bounds.bottom + edge) - Math.max(0, bounds.top + edge - y);
    if ((dy < 0 && row.scrollTop > 0) || (dy > 0 && row.scrollTop + row.clientHeight < row.scrollHeight)) {
      frame = requestAnimationFrame(() => {
        row.scrollTop += Math.sign(dy) * Math.ceil(Math.abs(dy) / 3);
        position();
      });
    }
    // Count rows above the insertion point, ignoring the source. This works
    // for a mixture of one-line tasks, expanded text and attachment cards.
    let next = 0;
    for (const [i, peer] of peers.entries()) {
      if (i === index) continue;
      const rect = peer.getBoundingClientRect();
      if (y < rect.top + rect.height / 2) break;
      next++;
    }
    if (next === index) return;
    drag.toIndex = next;
    drag.marker = peers[next];
    drag.marker.dataset.drop = next < index ? 'before' : 'after';
  }

  row.addEventListener('scroll', () => { if (drag?.moving) position(); });
  row.addEventListener('pointerdown', event => {
    if (busy || drag || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const chip = event.target.closest('.queue-chip');
    if (!chip?.querySelector('.queue-grip')) return;
    const grip = event.target.closest('.queue-grip');
    if (!grip && (event.pointerType !== 'mouse' || event.target.closest('.queue-actions, .queue-attachments, .queue-image-name, [aria-expanded=true]'))) return;
    if (grip) {
      event.preventDefault();
      row.setPointerCapture(event.pointerId);
    }
    drag = { ...group(chip), chip, id: event.pointerId, start: event.clientY, moving: false };
  });
  window.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    if (!drag.moving) {
      if (Math.abs(event.clientY - drag.start) < 4) return;
      row.setPointerCapture(event.pointerId);
      drag.moving = true;
      drag.chip.classList.add('queue-moving');
      row.classList.add('queue-sorting');
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    position();
  });
  window.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    const gesture = drag;
    if (gesture.moving) {
      gesture.x = event.clientX;
      gesture.y = event.clientY;
      position();
    }
    cancel();
    if (gesture.moving) void move(gesture, gesture.toIndex);
  });
  const cancelPointer = event => { if (event.pointerId === drag?.id) cancel(); };
  window.addEventListener('pointercancel', cancelPointer);
  row.addEventListener('lostpointercapture', cancelPointer);
  window.addEventListener('blur', cancel);
  window.addEventListener('keydown', event => {
    if (!drag || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }, true);
  row.addEventListener('keydown', event => {
    if (drag || !(event.target instanceof Element) || !event.target.matches('.queue-grip')) return;
    const source = group(event.target.closest('.queue-chip'));
    const positions = { ArrowUp: source.index - 1, ArrowDown: source.index + 1, Home: 0, End: source.peers.length - 1 };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    void move(source, positions[event.key], true);
  });
  return { addGrip, cancel };
}
