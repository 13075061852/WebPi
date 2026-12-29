import { quickPrompts, starterPrompts } from './starter-prompts.mjs';
import { initWelcomeCat } from './welcome-cat.mjs';

/** @param {{input: HTMLTextAreaElement, drafts: ReturnType<typeof import('./composer/composer-drafts.mjs').createComposerDrafts>, isReady: () => boolean, resizeComposer: () => void}} options */
export function initWelcome({ input, drafts, isReady, resizeComposer }) {
  const messages = document.getElementById('messages');
  const suggestions = document.getElementById('welcomeSuggestions');
  const toggle = document.getElementById('toggleInspiration');
  const prompts = document.getElementById('welcomePrompts');
  const undo = document.getElementById('undoStarter');
  const texts = new Map(Object.entries(quickPrompts));
  for (const entry of starterPrompts) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.starter = entry.id;
    button.textContent = entry.title;
    button.title = entry.subtitle;
    prompts.append(button);
    texts.set(entry.id, entry.prompt);
  }
  function expand(open) {
    toggle.setAttribute('aria-expanded', String(open));
    prompts.hidden = !open;
  }
  toggle.addEventListener('click', () => expand(prompts.hidden));
  suggestions.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !prompts.hidden) {
      event.stopPropagation();
      expand(false);
      toggle.focus();
    }
  });

  // Never undo an edited prompt or a different conversation's draft.
  let inserted = null;
  function invalidate() {
    inserted = null;
    undo.hidden = true;
  }
  function fill(text) {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    input.setSelectionRange(text.length, text.length);
  }
  suggestions.addEventListener('click', event => {
    const button = event.target instanceof Element && event.target.closest('button[data-starter]');
    if (!button || input.value || messages.firstChild) return;
    const text = texts.get(button.getAttribute('data-starter'));
    if (!text) return;
    fill(text);
    inserted = { owner: drafts.current(), text };
    undo.hidden = false;
  });
  undo.addEventListener('click', () => {
    if (inserted && drafts.visible(inserted.owner) && input.value === inserted.text) fill('');
    invalidate();
  });
  input.addEventListener('input', () => {
    invalidate();
    if (input.value && !prompts.hidden) expand(false);
  });
  let empty = !messages.firstChild;
  function sync() {
    if (!input.hasAttribute('data-next-prompt')) {
      input.placeholder = !isReady() ? '核心唤醒中，请稍候…'
        : empty ? '描述任务，或输入 @ 引用项目文件' : '描述你要完成的任务…  Enter 发送 · Shift+Enter 换行';
    }
    if (inserted && (!empty || !drafts.visible(inserted.owner) || input.value !== inserted.text)) invalidate();
    if ((!empty || input.value) && !prompts.hidden) expand(false);
  }
  document.addEventListener('projectstatechange', sync);
  new MutationObserver(() => {
    if (empty === !messages.firstChild) return;
    empty = !messages.firstChild;
    sync();
    // The two composer layouts have different line heights and wrapping widths.
    // Reflow without counting a layout change as an edit to the draft.
    resizeComposer();
  }).observe(messages, { childList: true });
  sync();
  initWelcomeCat(document.getElementById('welcomeCat'), input);
  return sync;
}
