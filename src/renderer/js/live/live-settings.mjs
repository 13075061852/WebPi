/// <reference path="../panel-bridge.d.ts" />
import { liveDefaults, languagesFor, voicesFor, livePresets, liveNetworks, recognitionModels, synthesisModels,
  localRecognitionLanguage, synthesisProvider, synthesisReady, switchSynthesis } from '../../../shared/live-voices.mjs';
import { showLiveAvatar } from './live-avatar.mjs';

const services = {
  bailian: { name: '百炼', url: 'https://bailian.console.aliyun.com/?apiKey=1&tab=model' },
  minimax: { name: 'MiniMax', url: 'https://platform.minimax.cn/user-center/basic-information/interface-key' },
  doubao: { name: '豆包', url: 'https://console.volcengine.com/speech/new/setting/apikeys?projectName=default' },
};

/** @param {{openSettings: (pane: string) => void, onPreviewChange?: (playing: boolean) => void,
 *           root?: Document, api?: Window['halo']}} options */
export function initLiveSettings({ openSettings, onPreviewChange = () => {}, root = document, api = window.halo }) {
  const form = root.getElementById('liveSettingsForm');
  const config = /** @type {HTMLDetailsElement} */ (root.getElementById('liveServiceConfig'));
  const serviceNames = root.getElementById('liveServiceNames');
  const serviceStatus = root.getElementById('liveServiceStatus');
  const workspace = /** @type {HTMLInputElement} */ (root.getElementById('liveWorkspaceId'));
  const key = /** @type {HTMLInputElement} */ (root.getElementById('liveApiKey'));
  const save = /** @type {HTMLButtonElement} */ (root.getElementById('liveSave'));
  const clear = /** @type {HTMLButtonElement} */ (root.getElementById('liveClearKey'));
  const status = root.getElementById('liveKeyStatus');
  const error = root.getElementById('liveSettingsError');
  const provider = /** @type {HTMLSelectElement} */ (root.getElementById('liveKeyProvider'));
  const install = /** @type {HTMLButtonElement} */ (root.getElementById('liveLocalInstall'));
  const missing = /** @type {HTMLButtonElement} */ (root.getElementById('liveMissingKey'));
  const localError = root.getElementById('liveInstallError');
  /** @type {keyof typeof services} */
  let service = 'bailian';
  /** @type {LiveSettings | undefined} */
  let saved;
  let busy = false, installing = false, progress = 0;
  const preferences = initPreferences(root, api, onPreviewChange, (next, previous) => {
    if (!saved) return;
    if (synthesisProvider(next) !== synthesisProvider(previous) && !busy && !dirty()) {
      showService(synthesisProvider(next));
    }
    controls();
  });

  function feedback(message = '') {
    if (message) config.open = true;
    error.textContent = message;
    error.hidden = !message;
  }
  function dirty() {
    return !!key.value || (service === 'bailian' && workspace.value !== saved?.workspaceId);
  }
  function keyInfo() {
    return service === 'bailian' ? saved : saved?.providers?.[service];
  }
  /** @param {keyof typeof services} name */
  function showService(name) {
    service = provider.value = name;
    const info = keyInfo();
    const ready = name === 'bailian' ? saved?.configured : info?.hasKey;
    root.getElementById('liveWorkspaceField').hidden = name !== 'bailian';
    workspace.value = name === 'bailian' ? saved?.workspaceId || '' : '';
    key.value = '';
    key.placeholder = info?.fromEnv ? '环境变量' : info?.hasKey ? '已保存' : 'API Key';
    status.textContent = info?.fromEnv ? '已配置 · 环境变量' : ready ? '已配置' : '未配置';
    status.classList.toggle('ready', !!ready);
    root.getElementById('liveConsoleLabel').textContent = services[name].name + '控制台';
    feedback();
  }
  function needs() {
    const prefs = preferences.get();
    if (prefs.asr !== 'sensevoice' && !saved?.configured) return 'bailian';
    if (saved && !synthesisReady(saved, prefs)) return synthesisProvider(prefs);
    return null;
  }
  function controls() {
    const info = keyInfo();
    const localKey = info?.hasKey && !info.fromEnv;
    const bailian = service === 'bailian';
    provider.disabled = key.disabled = busy || !saved;
    workspace.disabled = !bailian || key.disabled;
    key.required = !localKey;
    clear.hidden = !localKey;
    clear.disabled = busy;
    save.disabled = busy || !saved || (bailian && !workspace.value.trim()) ||
      (!key.value.trim() && (!bailian || !localKey || workspace.value.trim() === saved.workspaceId));
    const prefs = preferences.get();
    const missingKey = needs();
    // The summary describes the active route, even when editing a different key.
    const output = synthesisProvider(prefs);
    const twoServices = prefs.asr !== 'sensevoice' && output !== 'bailian';
    serviceNames.textContent = (twoServices ? services.bailian.name + ' · ' : '') + services[output].name;
    serviceStatus.textContent = !saved ? '' : missingKey ? '待配置' : '已配置';
    serviceStatus.classList.toggle('ready', !!saved && !missingKey);
    missing.hidden = !saved || !missingKey;
    missing.disabled = busy;
    if (missingKey) missing.textContent = '配置' + services[missingKey].name + '密钥';
    install.hidden = prefs.asr !== 'sensevoice';
    localError.hidden = install.hidden || !localError.textContent;
    install.disabled = installing || !!saved?.senseVoiceReady || busy;
    install.toggleAttribute('data-ready', !!saved?.senseVoiceReady);
    install.textContent = saved?.senseVoiceReady ? '本地模型已安装' : installing ? '正在安装 · ' + progress + '%' : '安装本地模型 · 约 240 MB';
    preferences.enable(!!saved, !!saved && synthesisReady(saved, prefs) && !busy &&
      (service !== synthesisProvider(prefs) || !dirty()));
    form.setAttribute('aria-busy', String(busy));
  }
  function close() {
    preferences.close();
    config.open = false;
    showService(synthesisProvider(preferences.get()));
    controls();
  }
  /** @param {Parameters<MediaApi['saveLiveSettings']>[0]} [update] */
  async function run(update) {
    if (busy) return;
    busy = true;
    const snapshot = preferences.snapshot();
    feedback();
    controls();
    try {
      const reply = await (update ? api.saveLiveSettings(update) : api.liveSettings());
      if (!reply?.ok) return feedback(reply?.error || '实时语音配置操作失败');
      saved = reply.data;
      preferences.sync(saved.preferences, snapshot);
      const missingKey = needs();
      showService(update ? service : missingKey ?? synthesisProvider(preferences.get()));
      if (!update && missingKey) config.open = true;
    } catch {
      feedback(update ? '无法保存实时语音配置' : '无法读取实时语音配置');
    } finally {
      busy = false;
      controls();
    }
  }
  function refresh() {
    // Re-selecting the active tab must not erase a pending replacement key.
    if (saved && dirty()) return;
    return Promise.all([run(), preferences.refreshModels()]);
  }
  for (const field of [workspace, key]) {
    field.addEventListener('input', () => { feedback(); controls(); });
  }
  provider.addEventListener('change', () => {
    if (busy || !Object.hasOwn(services, provider.value)) return;
    showService(/** @type {keyof typeof services} */ (provider.value));
    controls();
  });
  missing.addEventListener('click', () => {
    const name = needs();
    if (!name || busy) return;
    config.open = true;
    if (name !== service) {
      if (dirty()) {
        feedback('请先保存当前服务配置');
        return key.focus();
      }
      showService(name);
      controls();
    }
    (name === 'bailian' && !workspace.value ? workspace : key).focus();
  });
  api.onLiveEvent(event => {
    if (event.type === 'preferences' && event.preferences) preferences.sync(event.preferences, preferences.get());
    if (installing && event.type === 'sensevoice-progress' && typeof event.percent === 'number') {
      progress = event.percent;
      install.textContent = '正在安装 · ' + progress + '%';
    }
  });
  install.addEventListener('click', async () => {
    if (install.disabled || install.hidden || !saved) return;
    progress = 0;
    installing = true;
    localError.textContent = '';
    controls();
    try {
      const reply = await api.installSenseVoice();
      if (reply?.ok && reply.data) saved.senseVoiceReady = true;
      else localError.textContent = reply?.error || '本地模型安装失败';
    } catch {
      localError.textContent = '本地模型安装失败，请检查网络后重试';
    } finally {
      installing = false;
      controls();
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (save.disabled) return;
    const apiKey = key.value.trim();
    if (service !== 'bailian') return void run({ provider: service, apiKey });
    void run({ workspaceId: workspace.value.trim(), ...(apiKey ? { apiKey } : {}) });
  });
  clear.addEventListener('click', () => {
    if (!clear.hidden) void run(service === 'bailian' ? { workspaceId: saved.workspaceId, clearKey: true }
      : { provider: service, clearKey: true });
  });
  root.getElementById('liveConsole').addEventListener('click', async () => {
    try {
      const reply = await api.openExternal(services[service].url);
      if (!reply?.ok) feedback('无法打开服务控制台');
    } catch { feedback('无法打开服务控制台'); }
  });
  return { open: () => openSettings('live'), refresh, close };
}

/** @param {Document} root @param {Window['halo']} api @param {(playing: boolean) => void} onPreviewChange
 * @param {(next:LivePreferences, previous:LivePreferences) => void} onRoute */
function initPreferences(root, api, onPreviewChange, onRoute) {
  const panel = /** @type {HTMLFieldSetElement} */ (root.getElementById('livePreferences'));
  const preset = /** @type {HTMLSelectElement} */ (root.getElementById('livePreset'));
  const asr = /** @type {HTMLSelectElement} */ (root.getElementById('liveAsr'));
  const localLanguage = /** @type {HTMLSelectElement} */ (root.getElementById('liveLocalLanguage'));
  const model = /** @type {HTMLSelectElement} */ (root.getElementById('liveModel'));
  const tts = /** @type {HTMLSelectElement} */ (root.getElementById('liveTts'));
  const network = /** @type {HTMLSelectElement} */ (root.getElementById('liveNetwork'));
  const modes = /** @type {NodeListOf<HTMLInputElement>} */ (root.querySelectorAll('#liveMode input'));
  const language = /** @type {HTMLSelectElement} */ (root.getElementById('liveLanguage'));
  const voice = /** @type {HTMLSelectElement} */ (root.getElementById('liveVoice'));
  const rate = /** @type {HTMLInputElement} */ (root.getElementById('liveRate'));
  const volume = /** @type {HTMLInputElement} */ (root.getElementById('liveVolume'));
  const preview = /** @type {HTMLButtonElement} */ (root.getElementById('livePreview'));
  const error = root.getElementById('livePreferencesError');
  /** @type {LivePreferences} */
  let current = liveDefaults;
  let persisted = current, queued, writing = false, configured = false;
  /** @type {{context: AudioContext, source?: AudioBufferSourceNode, pending?: boolean, timer?: ReturnType<typeof setTimeout>}} */
  let playback;

  function feedback(text = '') {
    error.textContent = text;
    error.hidden = !text;
  }
  function option(value, text) {
    const el = root.createElement('option');
    el.value = value;
    el.textContent = text;
    return el;
  }
  /** @type {Map<string, PanelModel>} */
  const models = new Map();
  const modelKey = item => item ? item.provider + '/' + item.id : '';
  let catalogVersion = 0, catalogStatus = '正在加载';
  function renderModel(selected) {
    const key = modelKey(selected);
    const options = [option('', '跟随文本模型')];
    // An expired login must not silently reroute a saved voice selection.
    if (key && !models.has(key)) {
      const missing = option(key, (catalogStatus || '不可用') + ' · ' + key);
      missing.disabled = true;
      options.push(missing);
    } else if (!models.size) {
      const empty = option('unavailable', catalogStatus || '暂无可用模型');
      empty.disabled = true;
      options.push(empty);
    }
    for (const [id, item] of models) {
      const row = option(id, (item.name || item.id) + ' · ' + item.provider);
      row.title = id;
      options.push(row);
    }
    model.replaceChildren(...options);
    model.value = key;
    model.title = key || '跟随文本模型';
  }
  async function refreshModels() {
    const version = ++catalogVersion;
    const reply = await api.listModels().catch(() => null);
    if (version !== catalogVersion) return;
    models.clear();
    for (const item of reply?.data ?? []) {
      if ('provider' in item) models.set(modelKey(item), item);
    }
    catalogStatus = !reply?.ok || (!models.size && reply.data.some(item => 'error' in item)) ? '模型列表加载失败' : '';
    renderModel(current.model);
  }
  function updatePreview() {
    preview.disabled = !configured || Number(volume.value) === 0;
    preview.textContent = playback ? '停止' : '试听';
    preview.setAttribute('aria-pressed', String(!!playback));
  }
  function updateLevels() {
    const speed = Number(rate.value).toFixed(2).replace(/0$/, '') + '×';
    const level = Number(volume.value) === 0 ? '静音' : volume.value + '%';
    root.getElementById('liveRateLabel').textContent = speed;
    root.getElementById('liveVolumeLabel').textContent = level;
    rate.setAttribute('aria-valuetext', speed);
    volume.setAttribute('aria-valuetext', level);
    for (const slider of [rate, volume]) {
      const min = Number(slider.min);
      const fraction = (Number(slider.value) - min) / (Number(slider.max) - min);
      slider.parentElement.style.setProperty('--fraction', String(fraction));
    }
    updatePreview();
  }
  /** @param {LivePreferences} value */
  function render(value) {
    const previous = current;
    for (const mode of modes) mode.checked = mode.value === value.mode;
    asr.value = value.asr ?? 'fun';
    root.getElementById('liveLocalLanguageRow').hidden = asr.value !== 'sensevoice';
    localLanguage.value = localRecognitionLanguage(value);
    if (!model.options.length || value.model !== current.model) renderModel(value.model);
    tts.value = value.tts ?? 'cosy';
    network.value = value.network ?? 'smart';
    preset.value = Object.keys(livePresets).find(key =>
      livePresets[key].asr === asr.value && livePresets[key].tts === tts.value) || 'custom';
    root.getElementById('liveAsrCost').textContent =
      asr.value === 'sensevoice' ? '本地运行' : asr.value === 'qwen' ? '按 Token 计费' : '按时长计费';
    root.getElementById('liveTtsCost').textContent = tts.value === 'qwen' ? '按 Token 计费' : '按字符计费';
    if (value.tts !== current.tts || !language.options.length) {
      language.replaceChildren(...languagesFor(value).map(item => option(item.id, item.name)));
    }
    language.value = value.language;
    if (value.tts !== current.tts || value.language !== current.language || !voice.options.length) {
      voice.replaceChildren(...voicesFor(value).filter(v => v.languages.includes(value.language))
        .map(v => option(v.id, `${v.name} · ${v.gender}声 · ${v.style}`)));
    }
    current = value;
    voice.value = value.voices[value.language];
    showLiveAvatar(root.getElementById('liveSettingsAvatar'), voice.value);
    rate.value = String(value.rate);
    volume.value = String(value.volume);
    updateLevels();
    onRoute(current, previous);
  }
  const custom = option('custom', '自定义');
  custom.disabled = true;
  preset.replaceChildren(...Object.entries(livePresets).map(([id, item]) => option(id, item.name)), custom);
  asr.replaceChildren(...Object.entries(recognitionModels).map(([id, name]) => option(id, name)));
  tts.replaceChildren(...Object.entries(synthesisModels).map(([id, name]) => option(id, name)));
  network.replaceChildren(...Object.entries(liveNetworks).map(([id, name]) => option(id, name)));
  render(current);

  // Serialize writes and keep only the latest choice while an earlier save is pending.
  async function commit(value) {
    stop();
    feedback();
    render(value);
    queued = value;
    if (writing) return;
    writing = true;
    while (queued) {
      const next = queued, previous = persisted;
      queued = undefined;
      const result = await api.saveLivePreferences(next).catch(() => null);
      if (persisted !== previous) continue; // A voice command superseded this write.
      if (result?.ok) persisted = result.data;
      else if (!queued) {
        stop();
        render(persisted);
        feedback(result?.error || '无法保存语音偏好');
      }
    }
    writing = false;
  }
  for (const mode of modes) {
    mode.addEventListener('change', () => {
      if (mode.checked) void commit({ ...current, mode: mode.value });
    });
  }
  preset.addEventListener('change', () => {
    const route = livePresets[preset.value];
    if (route) void commit({ ...switchSynthesis(current, route.tts), asr: route.asr });
  });
  asr.addEventListener('change', () => void commit({ ...current, asr: asr.value }));
  localLanguage.addEventListener('change', () => void commit({ ...current, localLanguage: localLanguage.value }));
  model.addEventListener('change', () => {
    const next = { ...current };
    const selected = models.get(model.value);
    if (selected) next.model = { provider: selected.provider, id: selected.id };
    else if (!model.value) delete next.model;
    else return;
    void commit(next);
  });
  tts.addEventListener('change', () => void commit(switchSynthesis(current, /** @type {NonNullable<LivePreferences['tts']>} */ (tts.value))));
  network.addEventListener('change', () => void commit({ ...current, network: network.value }));
  language.addEventListener('change', () => void commit({ ...current, language: language.value }));
  voice.addEventListener('change', () => void commit({
    ...current, voices: { ...current.voices, [current.language]: voice.value },
  }));
  for (const input of [rate, volume]) {
    input.addEventListener('input', () => { stop(); updateLevels(); });
    input.addEventListener('change', () => void commit({ ...current, rate: Number(rate.value), volume: Number(volume.value) }));
  }
  function sync(value, snapshot) {
    if (snapshot !== current) return;
    stop();
    feedback();
    queued = undefined;
    persisted = value;
    render(value);
  }

  function stop() {
    if (!playback) return;
    const job = playback;
    playback = undefined;
    clearTimeout(job.timer);
    if (job.pending) void api.cancelLivePreview().catch(() => {});
    if (job.source) {
      job.source.onended = null;
      try { job.source.stop(); } catch { /* Playback may have failed before start. */ }
      job.source.disconnect();
      onPreviewChange(false);
    }
    void job.context.close().catch(() => {});
    updatePreview();
  }
  preview.addEventListener('click', async () => {
    if (playback) return stop();
    if (preview.disabled) return;
    feedback();
    let context;
    try { context = new AudioContext({ sampleRate: 24000 }); }
    catch { return feedback('无法打开音频设备'); }
    playback = { context };
    const job = playback;
    updatePreview();
    job.timer = setTimeout(() => {
      if (playback === job) { stop(); feedback('试听超时'); }
    }, 30000);
    try {
      await context.resume();
      if (playback !== job) return;
      job.pending = true;
      const result = await api.previewLiveVoice(current);
      job.pending = false;
      if (playback !== job) return;
      if (!result.ok) { stop(); return feedback(result.error || '试听失败'); }
      const pcm = result.data;
      if (!pcm?.byteLength || pcm.byteLength % 2) throw Error('Invalid PCM');
      const bytes = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      const audio = context.createBuffer(1, bytes.byteLength / 2, 24000);
      const samples = audio.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = bytes.getInt16(i * 2, true) / 32768;
      const source = context.createBufferSource();
      source.buffer = audio;
      source.connect(context.destination);
      source.onended = () => { if (playback === job) stop(); };
      job.source = source;
      // Leave the whole clip playable after a slow request, but never leave
      // the microphone muted forever if the audio device stops responding.
      clearTimeout(job.timer);
      job.timer = setTimeout(() => { if (playback === job) stop(); }, audio.duration * 1000 + 2000);
      onPreviewChange(true);
      source.start();
    } catch {
      if (playback === job) { stop(); feedback('无法播放试听音频'); }
    }
  });
  return {
    get: () => current,
    snapshot: () => writing ? null : current,
    refreshModels,
    sync,
    enable(loaded, canPreview) {
      panel.disabled = !loaded;
      configured = canPreview;
      if (!configured) stop();
      updatePreview();
    },
    close() { stop(); feedback(); },
  };
}
