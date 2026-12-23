// Preserve the current visual frame when an opening/closing dialog reverses.
/** @param {{syncPreview:(settle?:boolean)=>unknown}} options */
export function createModalMotion({ syncPreview }) {
  /** @type {WeakMap<HTMLElement,{opening:boolean, animations:Animation[]}>} */
  const states = new WeakMap();
  /** @type {WeakMap<HTMLElement,Element|null>} */
  const focus = new WeakMap();
  /** @type {HTMLElement[]} */
  const stack = [];
  /** @param {HTMLElement} element */
  const targets = element => [...element.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
    .filter(/** @returns {node is HTMLElement} */ node => node instanceof HTMLElement && !node.matches(':disabled') && node.tabIndex >= 0 && node.getClientRects().length > 0 && !node.closest('[hidden], [inert]'));
  /** @param {HTMLElement} element */
  const firstFocus = element => (targets(element)[0] || element).focus({ preventScroll: true });
  document.addEventListener('keydown', event => {
    const top = stack.at(-1);
    if (!top || event.key !== 'Tab') return;
    const nodes = targets(top), index = document.activeElement instanceof HTMLElement ? nodes.indexOf(document.activeElement) : -1;
    if (!nodes.length || (event.shiftKey ? index <= 0 : index === nodes.length - 1 || index < 0)) {
      event.preventDefault(); (event.shiftKey ? nodes.at(-1) || top : nodes[0] || top).focus({ preventScroll: true });
    }
  });
  document.addEventListener('focusin', event => {
    const top = stack.at(-1);
    if (top && event.target instanceof Node && !top.contains(event.target)) firstFocus(top);
  });
  /** @param {HTMLElement|null} element @param {boolean} opening */
  async function change(element, opening) {
    if (!element) return;
    const nativeDialog = element instanceof HTMLDialogElement;
    const closed = nativeDialog ? !element.open : element.hidden;
    if (!opening && closed) return;
    const previous = states.get(element);
    if (previous?.opening === opening) return;
    const returnFocus = focus.get(element) || document.activeElement;
    const inner = element.querySelector('.modal-panel');
    const panel = inner instanceof HTMLElement ? inner : element;
    const from = closed ? '0' : getComputedStyle(element).opacity;
    const transform = closed ? 'translateY(10px) scale(.985)' : getComputedStyle(panel).transform;
    previous?.animations.forEach(animation => animation.cancel());
    const state = { opening, animations: /** @type {Animation[]} */ ([]) };
    states.set(element, state);
    element.hidden = false;
    element.style.opacity = from;
    panel.style.transform = transform;
    element.classList.toggle('show', opening);
    if (nativeDialog && opening && !element.open) element.showModal();
    if (opening && !focus.has(element)) {
      focus.set(element, returnFocus);
      stack.push(element);
      element.setAttribute('role', 'dialog'); element.setAttribute('aria-modal', 'true');
      if (!element.hasAttribute('aria-label') && !element.hasAttribute('aria-labelledby')) {
        const heading = element.querySelector('h3');
        if (heading) { heading.id ||= `${element.id}-heading`; element.setAttribute('aria-labelledby', heading.id); }
      }
      element.tabIndex = -1;
      firstFocus(element);
    }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (opening && !reduced) await syncPreview(true);
    else void syncPreview();
    if (states.get(element) !== state) return;
    if (!reduced) {
      /** @type {KeyframeAnimationOptions} */
      const options = { duration: opening ? 200 : 160, easing: opening ? 'cubic-bezier(.2,.7,.2,1)' : 'ease-in', fill: 'both' };
      state.animations = [
        element.animate({ opacity: [from, opening ? '1' : '0'] }, options),
        panel.animate({ transform: [transform, opening ? 'none' : 'translateY(8px) scale(.985)'] }, options),
      ];
      await Promise.allSettled(state.animations.map(animation => animation.finished));
    }
    if (states.get(element) !== state) return;
    element.hidden = !opening;
    state.animations.forEach(animation => animation.cancel());
    element.style.removeProperty('opacity');
    panel.style.removeProperty('transform');
    states.delete(element);
    if (nativeDialog && !opening) element.close();
    if (!opening) {
      const previousFocus = focus.get(element);
      focus.delete(element);
      const index = stack.indexOf(element); if (index >= 0) stack.splice(index, 1);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected && previousFocus.getClientRects().length) previousFocus.focus({ preventScroll: true });
      else if (stack.length) firstFocus(stack[stack.length-1]);
    }
    void syncPreview();
  }
  /** @type {{open:(element:HTMLElement|null)=>void, close:(element:HTMLElement|null)=>void, top:()=>HTMLElement|undefined}} */
  const motion = {
    open: element => { void change(element, true); },
    close: element => { void change(element, false); },
    top: () => stack.at(-1),
  };
  return motion;
}
