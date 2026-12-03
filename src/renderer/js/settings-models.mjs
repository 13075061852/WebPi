/* ============================================================
   Pi Halo — 内置技能开关与默认模型选择面板
   ============================================================ */

export function createSettingsModels({ $, S, esc, fmtTokens, toast, showPending, api = window.halo }) {
  let builtinItems = null;
  let builtinRequest = 0;
  let builtinSaving = false;
  let selectedModelProvider = "";

  function renderBuiltin() {
    const box = $('#pkgBuiltin');
    if (!builtinItems) return;
    const query = (S.pkgQuery || '').toLocaleLowerCase();
    const items = builtinItems.filter(item => `${item.name} ${item.title} ${item.category || ''} ${item.requires || ''} ${item.description}`.toLocaleLowerCase().includes(query));
    box.innerHTML = items.length ? items.map(item => {
      const highlights = Array.isArray(item.highlights) && item.highlights.length
        ? `<details class="builtin-detail"><summary>查看要点</summary><ul>${item.highlights.map(line => `<li>${esc(line)}</li>`).join('')}</ul></details>`
        : '';
      return `<div class="pkg-row${item.enabled ? '' : ' off'}">
      <div class="pkg-main"><span class="pkg-name">${esc(item.title)}</span><span class="pkg-type t-skill">${esc(item.category || '内置技能')}</span>${item.requires ? `<span class="pkg-req">${esc(item.requires)}</span>` : ''}
      <div class="pkg-installed-desc">${esc(item.description)}</div>
      <div class="pkg-subrow"><span class="pkg-kind">${esc(item.name)}</span>${highlights}</div></div>
      <div class="pkg-ops"><button type="button" class="ext-switch${item.enabled ? ' on' : ''}" role="switch" aria-checked="${!!item.enabled}" aria-label="${esc(item.title)}" title="${item.enabled ? '关闭' : '开启'} ${esc(item.title)}" data-builtin-name="${esc(item.name)}" ${builtinSaving ? 'disabled' : ''}></button></div>
      </div>`;
    }).join('') : '<div class="pkg-empty">没有匹配的内置技能</div>';
  }

  async function onBuiltinClick(event) {
    const button = event.target.closest('[data-builtin-name]');
    if (!button || builtinSaving) return;
    const item = builtinItems?.find(row => row.name === button.dataset.builtinName);
    if (!item) return;
    builtinSaving = true;
    ++builtinRequest;
    renderBuiltin();
    try {
      const result = await api.pkgBuiltinToggle(item.name, !item.enabled);
      if (!result?.ok || !Array.isArray(result.data)) throw Error(result?.error || '保存失败');
      builtinItems = result.data;
      showPending();
    } catch (error) {
      toast(`内置技能设置失败：${error?.message || '保存失败'}`, 'err');
    } finally {
      builtinSaving = false;
      renderBuiltin();
    }
  }

  async function loadBuiltin() {
    if (builtinSaving) return;
    const request = ++builtinRequest;
    if (builtinItems) renderBuiltin();
    else $('#pkgBuiltin').innerHTML = '<div class="pkg-loading" role="status">读取内置技能…</div>';
    try {
      const result = await api.pkgBuiltin();
      if (request !== builtinRequest) return;
      if (!result?.ok || !Array.isArray(result.data)) throw Error(result?.error || '读取失败');
      builtinItems = result.data;
      renderBuiltin();
    } catch {
      if (request !== builtinRequest) return;
      if (!builtinItems) {
        $('#pkgBuiltin').innerHTML = '<div class="pkg-empty" role="status">无法读取内置技能，请重新打开此列表</div>';
      }
    }
  }

  async function loadDefaultModels() {
    const list = $("#defModelList");
    if (!list) return;
    const manage = $("#settingsAuth");
    list.innerHTML = '<div class="model-provider-column"><nav class="model-providers" aria-label="模型供应商"></nav><div class="model-provider-actions"></div></div><div class="provider-models"></div>';
    list.querySelector('.model-provider-actions').appendChild(manage);
    const nav = list.querySelector('.model-providers'), panel = list.querySelector('.provider-models');
    panel.innerHTML = `<div class="pkg-empty">读取模型列表…</div>`;
    const [mr, dr] = await Promise.all([api.listModels(), api.defaultModelGet()]);
    const models = (mr?.data || []).filter((m) => !m.error);
    let cur = dr?.data || "";
    if (!models.length) {
      panel.innerHTML = `<div class="pkg-empty">尚未发现可用模型，请先管理登录账号</div>`;
      return;
    }
    const groups = new Map();
    for (const m of models) {
      if (!groups.has(m.provider)) groups.set(m.provider, []);
      groups.get(m.provider).push(m);
    }

    if (!groups.has(selectedModelProvider)) selectedModelProvider = groups.has(cur.split('/')[0]) ? cur.split('/')[0] : groups.keys().next().value;
    const buttons = new Map();
    const renderProvider = prov => {
      selectedModelProvider = prov;
      for (const [id, b] of buttons) { b.classList.toggle('on', id === prov); b.setAttribute('aria-pressed', String(id === prov)); }
      panel.replaceChildren(); panel.scrollTop = 0;
      const ms = groups.get(prov);
      for (const m of ms) {
        const key = m.provider + "/" + m.id;
        const isCur = cur === key;
        const row = document.createElement("button");
        row.type = "button";
        row.className = "agent-row" + (isCur ? " on" : "");
        row.dataset.key = key;
        row.innerHTML = `
          <div class="pkg-main">
            <span class="pkg-name">${esc(m.name)}</span>
            <span class="agent-desc">${esc(m.provider)}/${esc(m.id)}${m.reasoning ? " · reasoning" : ""} · ${fmtTokens(m.contextWindow)}</span>
          </div>
          <div class="pkg-ops"><span class="agent-cur">默认</span></div>`;
        row.addEventListener("click", async () => {
          const r = await api.defaultModelSet(key);
          if (r?.ok) {
            cur = key;
            list.querySelectorAll(".agent-row").forEach((x) => x.classList.toggle("on", x === row));
            toast(`默认模型已设置：${m.name}`, "ok");
          } else toast(`设置失败：${r?.error || ""}`, "err");
        });
        panel.appendChild(row);
      }
    };
    for (const [prov, ms] of groups) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'model-provider'; b.title = prov;
      const name = document.createElement('span'); name.textContent = prov;
      const count = document.createElement('small'); count.textContent = ms.length;
      b.append(name, count); b.onclick = () => renderProvider(prov); buttons.set(prov, b); nav.appendChild(b);
    }
    renderProvider(selectedModelProvider);
  }

  return { renderBuiltin, onBuiltinClick, loadBuiltin, loadDefaultModels };
}
