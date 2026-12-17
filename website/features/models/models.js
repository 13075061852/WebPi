(() => {
  'use strict';
  const { find, all, select } = siteUI;

  // Fictional accounts only. Mirror the quota types supported by quota-providers.mjs.
  const examples = {
    codex: { name: 'ChatGPT Plus / Pro', provider: 'OpenAI Codex',
      metrics: ['5 小时剩余', '7 天剩余'], windows: [[82, 56], [36, 91]], note: '两个时间窗分别计算，按各自的周期重置。' },
    anthropic: { name: 'Claude Pro / Max', provider: 'Anthropic',
      metrics: ['5 小时剩余', '7 天剩余'], windows: [[64, 42], [95, 78]], note: '新版预览 · 仅在对话返回用量时更新。' },
    copilot: { name: 'GitHub Copilot', metrics: ['AI 积分剩余'], windows: [[38], [84]],
      note: '新版预览 · 共享套餐可能没有个人额度。' },
    kimi: { name: 'Kimi Code', provider: 'Kimi For Coding',
      metrics: ['5 小时', '7 天', '本月'], windows: [[74, 46, 53], [92, 68, 85]], note: '新版预览 · 各周期剩余额度以套餐为准。' },
    deepseek: { name: 'DeepSeek', balance: ['¥ 86.50', '¥ 328.40'], note: '余额属于 API 账户，同一账户的密钥共享余额。' },
    openai: { name: 'OpenAI', credit: '可用赠金', balance: ['$ 3.20', '$ 9.60'], note: '这里只显示 API 赠金，与 ChatGPT 订阅分开。' },
    'google-ai-ultra': { name: 'Google AI Ultra plan', metrics: ['月度剩余'], windows: [[68], [94]],
      note: '试点预览 · 多模型共享月度额度' },
    minimax: { name: 'MiniMax', balance: ['$ 12.80', '$ 65.30'], note: '显示 API 账户余额，币种以平台返回为准。' },
  };
  const stage = find('.model-stage');
  const services = all('#models [data-service]');
  const accounts = all('.account-switch button');
  const active = new Map();

  function selectAccount(index) {
    active.set(stage.dataset.current, index);
    select(accounts, index);
    accounts.forEach((button, i) => {
      button.querySelector('.account-action').textContent = index === i ? '使用中' : '切换';
    });
    const account = accounts[index];
    find('.account-live').textContent = [
      find('#service-name').textContent,
      account.querySelector('.account-row strong').textContent,
      account.querySelector('.account-info').textContent.trim(),
    ].join('，');
  }

  function selectService(button) {
    const id = button.dataset.service;
    const { name, provider, windows, metrics, balance, credit, note } = examples[id];
    const key = button.matches('.key-providers button');
    const method = key ? 'API Key 接入' : '订阅登录';
    select(services, services.indexOf(button));
    stage.dataset.current = id;
    stage.classList.toggle('uses-key', key);
    find('#service-logo').src = button.querySelector('img').src;
    find('#service-name').textContent = name;
    find('#service-path').textContent = provider ? provider + ' · ' + method : method;
    find('#quota-source').textContent = note;
    const ultra = id === 'google-ai-ultra';
    find('#ultra-eligibility').hidden = !ultra;
    find('#work-label').textContent = ultra ? '备用个人账户' : '工作账户';

    accounts.forEach((account, index) => {
      const info = account.querySelector('.account-info');
      if (windows) {
        info.replaceChildren(...metrics.map((label, i) => {
          const metric = find('#quota-template').content.firstElementChild.cloneNode(true);
          const value = windows[index][i] + '%';
          metric.firstElementChild.textContent = label;
          metric.querySelector('strong').textContent = value;
          metric.style.setProperty('--remaining', value);
          return metric;
        }));
      } else if (balance) {
        const amount = document.createElement('strong');
        amount.textContent = balance[index];
        info.replaceChildren(credit || '账户余额', amount);
      } else {
        info.textContent = key ? 'API Key 已配置' : '订阅已授权';
      }
    });
    selectAccount(active.get(id) ?? 0);
  }

  for (const service of services) {
    service.addEventListener('click', () => {
      if (service.dataset.service !== stage.dataset.current) selectService(service);
    });
  }
  accounts.forEach((button, index) => button.addEventListener('click', () => selectAccount(index)));
  selectService(services[0]);
})();
