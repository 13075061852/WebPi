/// <reference path="./panel-bridge.d.ts" />
import { modelIcon } from './model-icon.mjs';
/* 默认模型选择面板 */
export function createSettingsModels({ $, esc, fmtTokens, toast, api = window.halo }) {
  let selectedModelProvider = "";

  async function loadDefaultModels() {
    const list = $("#defModelList");
    if (!list) return;
    const manage = $("#settingsAuth");
    list.innerHTML = '<div class="model-provider-column"><nav class="model-providers" aria-label="模型供应商"></nav><div class="model-provider-actions"></div></div><div class="provider-models"></div>';
    list.querySelector('.model-provider-actions').appendChild(manage);
    const nav = list.querySelector('.model-providers'), panel = list.querySelector('.provider-models');
    panel.innerHTML = `<div class="pkg-empty">读取模型列表…</div>`;
    const [mr, dr] = await Promise.all([api.listModels(), api.defaultModelGet()]);
    const models = (mr?.data || []).filter((m) => 'provider' in m);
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
      b.append(modelIcon(prov), name, count); b.onclick = () => renderProvider(prov); buttons.set(prov, b); nav.appendChild(b);
    }
    renderProvider(selectedModelProvider);
  }

  return { loadDefaultModels };
}
