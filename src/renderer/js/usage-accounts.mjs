/// <reference path="./panel-bridge.d.ts" />
import { modelIcon } from './model-icon.mjs';
import { formatQuotaShort, openGeminiLimits, quotaDetails, quotaPercent } from './quota-ui.mjs';
import { usageLink } from './provider-portals.mjs';

const windowName = label => ({ '5h': '5 小时', '7d': '7 天' })[label] || label;

// The account section follows the active provider. Local session totals below
// it have no account identifier and must never be attributed to this login.
export function createUsageAccounts({ $, S, api, esc, toast, switchAccount, manageAccounts, loadQuota }) {
  const modal = $('#usageDetailModal'), toggle = $('#usageAccountToggle');
  const menu = $('#usageAccountMenu'), list = $('#usageAccountList');
  const allowance = $('#usageAllowance');
  let visible = false, pending = false, loading = false;
  let provider, row, version = 0, menuVersion = 0;
  const current = () => row?.accounts?.find(a => a.id === row.currentId);
  // The CLI can change the login without changing the provider. Only pair a
  // named account with the balance matched by its credential in the bridge.
  function quota() {
    const account = current();
    if (account) return account.quota;
    return S.quota?.provider === provider ? S.quota.data : null;
  }

  function renderQuota() {
    const q = quota();
    const windows = q?.windows?.filter(w => Number.isFinite(w.remaining)) || [];
    const portal = usageLink(row?.portalId === undefined ? provider : row.portalId, current()?.type);
    const showLink = provider === 'google' || portal;
    const cards = windows.map(w => {
      const remaining = Math.min(1, Math.max(0, w.remaining));
      const reset = w.resetAt ? new Date(w.resetAt * 1000).toLocaleString('zh-CN',
        { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' 重置' : '';
      return `<div class="usage-window${remaining < .15 ? ' low' : ''}">
        <div><span>${esc(windowName(w.label))}剩余</span><b>${quotaPercent(remaining)}</b></div>
        <div class="usage-track"><i style="width:${remaining * 100}%"></i></div>
        ${reset ? `<small>${esc(reset)}</small>` : ''}</div>`;
    }).join('');
    let note = '';
    if (pending) note = '正在切换账户…';
    else if (q?.authExpired) note = '登录已过期，请切换账户或重新登录';
    else if (q?.error) note = '暂时无法获取额度，可稍后刷新';
    else if (!cards) {
      const detail = q?.kind === 'points' ? (q.label || '积分') + ' ' + (q.value ?? 0).toLocaleString() : quotaDetails(q);
      note = detail || formatQuotaShort(q) || row?.quotaNotice ||
        (provider === 'google' ? '项目限额由 Google AI Studio 提供' :
          provider === 'anthropic' ? '额度随对话响应更新' : row?.configured ? '平台暂未提供额度数据' : '');
    }
    const resets = $('#usageReset');
    resets.hidden = pending || provider !== 'openai-codex' || !Number.isSafeInteger(q?.resetCredits) || q.resetCredits < 0;
    resets.textContent = resets.hidden ? '' : '重置卡 ' + q.resetCredits;
    const shares = provider === 'google-ai-ultra' && q?.modelUsages?.length
      ? q.modelUsages.map(item => item.modelId + ' ' + item.usedPercentage + '%').join('　') : '';
    allowance.innerHTML = (cards && !pending && !q.error ? `<div class="usage-windows" title="${esc(quotaDetails(q))}">${cards}</div>` : '') +
      (shares && !pending ? `<div class="ultra-usage">已用额度构成 · ${esc(shares)}</div>` : '') +
      (note || showLink ? `<div class="usage-summary-heading"><span>${esc(note)}</span></div>` : '');
    if (!showLink) return;
    const link = document.createElement('button');
    link.type = 'button';
    link.textContent = portal ? '官网查看用量 ↗' : 'AI Studio 查看项目限额 ↗';
    link.title = '使用浏览器当前登录的账户查看';
    link.onclick = async () => {
      if (!portal) return openGeminiLimits(api, toast);
      const result = await api.openExternal(portal).catch(() => null);
      if (!result?.ok) toast('无法打开官网，请检查默认浏览器', 'err');
    };
    $('.usage-summary-heading', allowance).append(link);
  }

  function render() {
    const account = current();
    const label = account?.label || (loading ? '正在读取账户…' : !provider ? '尚未选择模型' :
      !row ? '未获取到账户信息' : row.configured ? '当前登录账户' : '尚未登录');
    $('#usageAccountName').textContent = label;
    $('#usageAccountName').title = label;
    $('#usagePlan').hidden = !account?.plan;
    $('#usagePlan').textContent = account?.plan || '';
    $('#usageProviderName').textContent = [row?.name || provider, S.state?.model?.name].filter(Boolean).join(' · ');
    const canChoose = row?.accounts?.length;
    $('#usageSwitchLabel').textContent = pending ? '切换中…' : canChoose ? '切换账户' : '管理账户';
    toggle.disabled = loading || pending;
    toggle.setAttribute('aria-busy', String(loading || pending));
    renderQuota();
  }

  function hideMenu(focus = false) {
    menuVersion++;
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (focus) toggle.focus({ preventScroll: true });
  }

  async function readProvider() {
    const seq = ++version;
    const result = await api.authProviders().catch(() => null);
    if (!visible || seq !== version) return;
    const next = result?.data?.find(p => p.id === provider);
    if (!menu.hidden && (next?.currentId !== row?.currentId ||
        next?.accounts?.length !== row?.accounts?.length || next?.accounts?.some((a, i) =>
          a.id !== row.accounts[i].id || a.credentialUnavailable !== row.accounts[i].credentialUnavailable))) hideMenu();
    row = next;
    loading = false;
    render();
    return row;
  }

  async function open(force = false) {
    version++;
    visible = true;
    hideMenu();
    provider = S.state?.model?.provider;
    row = null;
    loading = !!provider;
    $('#usageProviderIcon').replaceChildren(modelIcon(provider));
    render();
    if (!provider) return;
    // On open, let the bridge validate its cached quota against the live
    // credential. The manual refresh button bypasses that cache.
    await Promise.all([readProvider(), !pending && loadQuota(provider, force)]);
  }

  function sync(recheck = false) {
    if (!visible) return;
    if (provider !== S.state?.model?.provider) void open();
    else if (recheck && !pending) void readProvider();
    else if (!pending && !loading) render();
  }

  function close() {
    visible = false;
    version++;
    hideMenu();
  }

  function setAccountQuota(button, account, value) {
    const short = formatQuotaShort(value);
    $('.usage-option-quota', button).textContent = account.credentialUnavailable ? '凭据不可用' :
      short && value?.windows?.length ? '剩余 ' + short : short;
    button.title = [account.label, quotaDetails(value)].filter(Boolean).join(' · ');
  }

  async function showMenu() {
    if (!row?.accounts?.length) return manageAccounts();
    const seq = ++menuVersion;
    list.replaceChildren();
    for (const account of row.accounts) {
      const selected = account.id === row.currentId;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.usageAccount = account.id;
      button.setAttribute('aria-current', String(selected));
      button.disabled = selected || account.credentialUnavailable;
      const method = account.type === 'api_key' ? 'API Key' : 'OAuth';
      button.innerHTML = `<span class="usage-option-name"><b>${esc(account.label)}</b><small>${esc([account.plan, method].filter(Boolean).join(' · '))}</small></span>
        <span class="usage-option-quota"></span><span class="usage-option-action">${selected ? '✓ 当前' : account.credentialUnavailable ? '' : '切换'}</span>`;
      setAccountQuota(button, account, selected ? quota() : account.quota);
      list.append(button);
    }
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    list.scrollTop = 0;
    (list.querySelector('button:enabled') || $('#usageManageAccounts')).focus({ preventScroll: true });
    if (row.quotaKind === 'context' || !row.accounts.some(a => !a.credentialUnavailable && a.id !== row.currentId)) return;
    // Query only this provider, and only when comparing accounts.
    const reply = await api.authAccountQuotas(provider).catch(() => null);
    if (seq !== menuVersion || !reply?.ok) return;
    const results = new Map(reply.data.map(item => [item.id, item.quota]));
    for (const [i, account] of row.accounts.entries()) {
      const value = results.get(account.id);
      if (value) {
        account.quota = value;
        setAccountQuota(list.children[i], account, value);
      }
    }
    renderQuota();
  }

  toggle.onclick = () => menu.hidden ? void showMenu() : hideMenu(true);
  $('#usageManageAccounts').onclick = manageAccounts;
  list.onclick = async event => {
    const button = event.target.closest('button[data-usage-account]:enabled');
    if (!button || pending || menu.hidden || provider !== S.state?.model?.provider) return;
    hideMenu();
    pending = true;
    render();
    try { await switchAccount(provider, button.dataset.usageAccount); }
    finally {
      pending = false;
      // Re-read the actual login, including after a failed switch or close/reopen.
      if (visible) {
        await open();
        if (visible && document.activeElement === document.body) toggle.focus({ preventScroll: true });
      }
    }
  };
  modal.addEventListener('keydown', event => {
    if (menu.hidden || event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); hideMenu(true); }
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const options = [...menu.querySelectorAll('button:enabled')];
    const i = options.indexOf(document.activeElement);
    options[(i + (event.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length].focus();
  });
  const dismiss = event => {
    if (!menu.hidden && !menu.contains(event.target) && !toggle.contains(event.target)) hideMenu();
  };
  modal.addEventListener('pointerdown', dismiss);
  modal.addEventListener('focusin', dismiss);
  return { open, close, sync };
}
