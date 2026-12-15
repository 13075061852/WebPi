/// <reference path="./panel-bridge.d.ts" />
import { matchesSkillQuery } from '../../shared/builtin-skill-info.mjs';

// Keep the examples and requirements off the model's discovery prompt.
export function createBuiltinPanel({ $, state, esc, toast, showPending, api = window.halo }) {
  /** @type {BuiltinSkill[] | null} */
  let skills = null;
  let request = 0;
  let saving = false;
  const expanded = new Set();
  const box = $('#pkgBuiltin');

  function renderBuiltin() {
    if (!skills) return;
    const active = document.activeElement;
    const focused = active instanceof HTMLElement ? active.dataset.builtinName : null;
    for (const details of box.querySelectorAll('details[data-skill]')) {
      if (details.open) expanded.add(details.dataset.skill);
      else expanded.delete(details.dataset.skill);
    }
    const groups = new Map();
    for (const item of skills) {
      if (!matchesSkillQuery(item, state.pkgQuery || '')) continue;
      const category = item.category || '内置技能';
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(item);
    }
    box.innerHTML = [...groups].map(([category, rows]) => `
      <section class="builtin-group" aria-label="${esc(category)}">
        <h4>${esc(category)}<span>已启用 ${rows.filter(row => row.enabled).length} / ${rows.length}</span></h4>
        <div class="builtin-list">${rows.map(renderRow).join('')}</div>
      </section>`).join('') || '<div class="pkg-empty" role="status">没有匹配的内置技能</div>';
    if (focused) box.querySelector(`[data-builtin-name="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  /** @param {BuiltinSkill} item */
  function renderRow(item) {
    const name = esc(item.name);
    const title = esc(item.title);
    return `<div class="pkg-row${item.enabled ? '' : ' off'}">
      <div class="pkg-main">
        <span class="pkg-name">${title}</span>${item.requires ? `<span class="pkg-req">${esc(item.requires)}</span>` : ''}
        <div class="pkg-installed-desc">${esc(item.summary || item.description)}</div>
        <details class="builtin-detail" data-skill="${name}" ${expanded.has(item.name) ? 'open' : ''}>
          <summary aria-label="${title}用法示例">用法示例</summary>
          <div class="builtin-example">
            <code>/skill:${name} ${esc(item.example || '')}</code>
            ${(item.highlights || []).map(tip => `<p>${esc(tip)}</p>`).join('')}
          </div>
        </details>
      </div>
      <div class="pkg-ops"><button type="button" class="ext-switch${item.enabled ? ' on' : ''}" role="switch"
        aria-checked="${item.enabled}" aria-label="${title}" title="${item.enabled ? '关闭' : '开启'} ${title}"
        data-builtin-name="${name}" ${saving ? 'disabled' : ''}></button></div>
    </div>`;
  }

  async function onBuiltinClick(event) {
    const button = event.target.closest('[data-builtin-name]');
    if (!button || saving) return;
    const item = skills?.find(row => row.name === button.dataset.builtinName);
    if (!item) return;
    saving = true;
    ++request;
    for (const toggle of box.querySelectorAll('[data-builtin-name]')) toggle.disabled = true;
    try {
      const result = await api.pkgBuiltinToggle(item.name, !item.enabled);
      if (!result?.ok || !Array.isArray(result.data)) throw Error(result?.error || '保存失败');
      skills = result.data;
      showPending(item.name, skills);
    } catch (error) {
      toast(`内置技能设置失败：${error?.message || '保存失败'}`, 'err');
    } finally {
      saving = false;
      const restoreFocus = document.activeElement === document.body || document.activeElement === button;
      renderBuiltin();
      if (restoreFocus) box.querySelector(`[data-builtin-name="${CSS.escape(item.name)}"]`)?.focus({ preventScroll: true });
    }
  }

  async function loadBuiltin() {
    if (saving) return;
    const current = ++request;
    if (skills) renderBuiltin();
    else box.innerHTML = '<div class="pkg-loading" role="status">读取内置技能…</div>';
    try {
      const result = await api.pkgBuiltin();
      if (current !== request) return;
      if (!result?.ok || !Array.isArray(result.data)) throw Error(result?.error || '读取失败');
      skills = result.data;
      showPending(null, skills);
      renderBuiltin();
    } catch {
      if (current !== request) return;
      if (skills) toast('未能刷新内置技能，已保留上次列表', 'err');
      else box.innerHTML = '<div class="pkg-empty" role="status">无法读取内置技能，请重新打开此列表</div>';
    }
  }
  return { renderBuiltin, onBuiltinClick, loadBuiltin };
}
