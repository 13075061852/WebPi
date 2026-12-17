const siteUI = (() => {
  'use strict';

  const find = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];

  function select(buttons, index) {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
  }

  return { find, all, select };
})();
