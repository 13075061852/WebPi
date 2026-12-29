import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as nextTick } from 'node:timers/promises';
import { initLiveSettings } from '../src/renderer/js/live/live-settings.mjs';
import { isLivePreferences, liveDefaults, liveLanguages, liveVoices, voicesFor } from '../src/shared/live-voices.mjs';

const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
assert.match(html, /data-pane="live"[^>]*aria-controls="setPane-live"/);
const pane = html.match(/id="setPane-live"[^>]*>([\s\S]*?)<\/form>/)[1];
assert.match(pane, /阿里云百炼.*北京/);
assert.match(pane, /响应模式.*对话模型费用另计/s);
assert.match(pane, /for="liveAsr">语音识别.*id="liveAsrCost">按时长计费.*id="liveAsr" aria-describedby="liveAsrCost"/s);
assert.match(pane, /id="liveAsr".*for="liveModel">语言处理<\/label>\s*<select id="liveModel">.*id="liveTts"/s);
assert.match(pane, /id="liveLocalLanguageRow" hidden>.*for="liveLocalLanguage">识别语言<\/label>\s*<select id="liveLocalLanguage">\s*<option value="zh">中文优先<\/option>\s*<option value="auto">自动识别<\/option>/s);
assert.match(pane, /for="liveTts">语言输出.*id="liveTtsCost">按字符计费.*id="liveTts" aria-describedby="liveTtsCost"/s);
assert.match(pane, /for="liveNetwork">网络模式<\/label>\s*<select id="liveNetwork">/);
assert.doesNotMatch(pane, /Qwen-Audio-Live|按会话时长|合成|live-costs/);
assert.match(pane, /id="liveSettingsAvatar".*id="liveVoice" aria-label="音色".*id="liveLanguage" aria-label="语言".*id="livePreview"/s);
assert.match(pane, /<details id="liveServiceConfig">\s*<summary>.*服务配置.*<\/summary>.*id="liveKeyProvider".*id="liveSave".*<\/details>/s);
assert.match(pane, /id="liveApiKey"[^>]*type="password"[^>]*autocomplete="new-password"/);
const serviceOptions = pane.match(/<select id="liveKeyProvider"[^>]*>([\s\S]*?)<\/select>/)[1];
assert.deepEqual([...serviceOptions.matchAll(/<option value="(\w+)"/g)].map(m => m[1]), ['bailian', 'minimax', 'doubao']);
const fields = Object.fromEntries([...pane.matchAll(/id="(live\w+)"/g)].map(([, id]) => [
  id, Object.assign(new EventTarget(), {
    value: '', style: {}, classList: { toggle() {} }, setAttribute(name, value) { this[name] = value; },
    toggleAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; }, focus() { this.focused = true; },
    options: [], replaceChildren(...children) { this.options = children; },
  }),
]));
const modeGroup = pane.match(/<fieldset id="liveMode">([\s\S]*?)<\/fieldset>/)[1];
const modes = [...modeGroup.matchAll(/<label>([\s\S]*?)<\/label>/g)].map(([, card]) => {
  const [, value, attrs] = card.match(/<input type="radio" name="liveMode" value="(\w+)"([^>]*)\/>/);
  const label = card.match(/<strong>([^<]+)<\/strong>/)[1];
  const description = card.match(/<span>([^<]+)<\/span>/)[1];
  return Object.assign(new EventTarget(), { value, label, description, checked: attrs.includes('checked') });
});
assert.deepEqual(modes.map(m => [m.value, m.label, m.description]), [
  ['fast', '极速', '最低推理强度，快速回复'],
  ['smart', '智能', '按问题难度调整推理强度'],
  ['deep', '深度', '沿用当前对话的推理强度'],
]);
const selectedModes = () => modes.filter(m => m.checked).map(m => m.value);
assert.deepEqual(selectedModes(), [liveDefaults.mode]);
const selectMode = value => {
  const target = modes.find(m => m.value === value);
  target.checked = true;
  target.dispatchEvent(new Event('change'));
};
const root = { getElementById: id => fields[id], createElement: () => ({}),
  querySelectorAll: selector => selector === '#liveMode input' ? modes : [] };
const { liveSettingsForm: form, liveWorkspaceId: workspace, liveApiKey: key, liveClearKey: clear,
  liveServiceConfig: config, liveServiceNames: services, liveServiceStatus: routeStatus,
  liveSave: save, liveKeyStatus: status, liveSettingsError: error,
  livePreset: preset, liveAsr: asr, liveTts: tts, liveNetwork: network, liveKeyProvider: provider, liveMissingKey: missing,
  liveLocalInstall: install, liveInstallError: installError, liveLocalLanguage: localLanguage, liveModel: model,
  liveLanguage: language, liveVoice: voice, liveRate: rate, liveVolume: volume, livePreview: preview } = fields;
for (const [, id, min, max] of pane.matchAll(/class="live-range"><input id="(\w+)" type="range" min="([\d.]+)" max="([\d.]+)"/g)) {
  Object.assign(fields[id], { min, max, parentElement: { style: { setProperty(name, value) { this[name] = value; } } } });
}
const fraction = slider => Number(slider.parentElement.style['--fraction']);
const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
const input = (el = key) => el.dispatchEvent(new Event('input'));
const choose = (el, value) => {
  el.value = String(value);
  input(el);
  el.dispatchEvent(new Event('change'));
};
const listen = () => preview.dispatchEvent(new Event('click'));
const changes = [], writes = [], previews = [], playing = [];
let emit, pending, cancels = 0;
const env = { workspaceId: 'env-id', configured: true, hasKey: true, fromEnv: true };
let data = { workspaceId: '', configured: false, hasKey: false, fromEnv: false, preferences: liveDefaults,
  providers: { minimax: { hasKey: false, fromEnv: false }, doubao: { hasKey: false, fromEnv: false } }, senseVoiceReady: false };
const installation = Promise.withResolvers();
let installs = 0;
const chatModels = ['first', 'second'].map(provider => ({ provider, id: 'vendor/chat', name: 'Chat', reasoning: true }));
let available = [...chatModels, { error: 'ignored' }];
const api = {
  onLiveEvent(fn) { emit = fn; },
  listModels: async () => ({ ok: true, data: available }),
  async saveLivePreferences(preferences) {
    writes.push(preferences);
    if (pending) await pending;
    data.preferences = preferences;
    return { ok: true, data: preferences };
  },
  async previewLiveVoice(preferences) {
    previews.push(preferences);
    if (pending) await pending;
    return { ok: true, data: Uint8Array.of(1, 0, 128, 0, 64, 2).subarray(1, 5) };
  },
  async cancelLivePreview() { cancels++; },
  async installSenseVoice() {
    if (++installs === 1) return installation.promise;
    data.senseVoiceReady = true;
    return { ok: true, data: true };
  },
  liveSettings: async () => ({ ok: true, data: structuredClone(data) }),
  async saveLiveSettings(change) {
    changes.push(change);
    if (change.provider) {
      data = { ...data, providers: { ...data.providers, [change.provider]: { hasKey: !change.clearKey, fromEnv: false } } };
      return { ok: true, data: structuredClone(data) };
    }
    if (change.workspaceId === 'invalid') return { ok: false, error: '无效的业务空间 ID' };
    data = { ...data, ...(change.clearKey ? env : { workspaceId: change.workspaceId, configured: true, hasKey: true, fromEnv: false }) };
    return { ok: true, data: structuredClone(data) };
  },
};
let selected;
const controller = initLiveSettings({ root, api, openSettings: pane => { selected = pane; }, onPreviewChange: v => playing.push(v) });
controller.open();
assert.equal(selected, 'live');
await controller.refresh();
assert.equal(config.open, true, 'First-time setup should expose the missing key');
assert.equal(routeStatus.textContent, '待配置');
assert.equal(services.textContent, '百炼');
assert.equal(save.disabled, true);
assert.equal(clear.hidden, true);
assert.equal(fields.livePreferences.disabled, false);
assert.equal(fraction(rate), 1 / 3);
assert.equal(fraction(volume), .5);
assert.deepEqual(selectedModes(), ['smart']);
assert.deepEqual(network.options.map(o => [o.value, o.textContent]), [
  ['smart', '智能分流'], ['direct', '强制直连'], ['global', '跟随全局'],
]);
assert.equal(network.value, 'smart', 'Existing preferences use smart routing without a migration write');
assert.equal(fields.liveLocalLanguageRow.hidden, true);
assert.equal(writes.length, 0);
assert.deepEqual(model.options.map(o => [o.value, o.textContent]), [
  ['', '跟随文本模型'], ['first/vendor/chat', 'Chat · first'], ['second/vendor/chat', 'Chat · second'],
]);
assert.equal(model.value, '');
const voiceModel = { provider: 'second', id: 'vendor/chat' };
choose(model, 'second/vendor/chat');
await nextTick();
assert.deepEqual(data.preferences, { ...liveDefaults, model: voiceModel });
await controller.refresh();
assert.equal(model.value, 'second/vendor/chat');
available = [chatModels[0]];
await controller.refresh();
assert.equal(model.value, 'second/vendor/chat', 'A missing login must not silently change the model');
assert.match(model.options[1].textContent, /不可用/);
assert.equal(model.options[1].disabled, true);
assert.equal(writes.length, 1);
choose(model, '');
await nextTick();
assert.deepEqual(data.preferences, liveDefaults, 'Resetting to follow removes the saved override');
assert.equal(model.options.length, 2);
available = [{ error: 'unavailable' }];
await controller.refresh();
assert.equal(model.value, '');
assert.equal(model.options[1].disabled, true);
assert.match(model.options[1].textContent, /加载失败/);
available = chatModels;
await controller.refresh();
choose(model, 'second/vendor/chat');
await nextTick();
for (const value of ['direct', 'smart', 'global']) {
  const next = { ...data.preferences, network: value };
  choose(network, value);
  await nextTick();
  assert.deepEqual(data.preferences, next);
}
for (const mode of ['fast', 'smart', 'deep']) {
  selectMode(mode);
  await nextTick();
  assert.deepEqual(selectedModes(), [mode]);
  assert.equal(data.preferences.mode, mode);
}
assert.deepEqual(language.options.map(o => o.value), liveLanguages.map(l => l.id));
assert.equal(preview.disabled, true);
listen();
assert.equal(previews.length, 0);
for (const { id } of liveLanguages) {
  choose(language, id);
  assert.equal(voice.value, liveDefaults.voices[id]);
  assert.deepEqual(voice.options.map(o => o.value), liveVoices.filter(v => v.languages.includes(id)).map(v => v.id));
  await nextTick();
}
choose(language, 'en');
const customVoice = voice.options.find(o => o.value !== voice.value).value;
choose(voice, customVoice);
choose(language, 'zh');
assert.equal(voice.value, liveDefaults.voices.zh);
choose(language, 'en');
assert.equal(voice.value, customVoice);
await nextTick();
const before = writes.length;
rate.value = '1.25';
input(rate);
assert.equal(fields.liveRateLabel.textContent, '1.25×');
assert.equal(fraction(rate), .5);
for (const value of ['1.1', '1.3', '1.5']) { rate.value = value; input(rate); }
assert.equal(fields.liveRateLabel.textContent, '1.5×');
assert.equal(writes.length, before, 'Do not write every movement while dragging');
const deferred = Promise.withResolvers();
pending = deferred.promise;
choose(rate, 1.5);
choose(volume, 30);
choose(volume, 70);
assert.equal(writes.length, before + 1);
deferred.resolve();
pending = null;
await nextTick();
assert.equal(writes.length, before + 2, 'Coalesce intermediate choices while saving');
assert.ok(writes.every(isLivePreferences));
assert.equal(data.preferences.mode, 'deep');
assert.equal(data.preferences.volume, 70);
assert.equal(data.preferences.rate, 1.5);
assert.equal(data.preferences.voices.en, customVoice);
assert.equal(changes.length, 0, 'Preferences should not require or update credentials');

workspace.value = ' demo ';
key.value = ' test-key ';
input();
assert.equal(save.disabled, false);
assert.equal(submit(), false);
submit();
await nextTick();
assert.deepEqual(changes, [{ workspaceId: 'demo', apiKey: 'test-key' }]);
assert.equal(key.value, '');
assert.equal(clear.hidden, false);
assert.equal(status.textContent, '已配置');

workspace.value = 'updated';
input(workspace);
submit();
await nextTick();
assert.deepEqual(changes.at(-1), { workspaceId: 'updated' });
workspace.value = 'invalid';
key.value = 'pending';
input();
await controller.refresh();
assert.equal(key.value, 'pending');
config.open = false;
submit();
await nextTick();
assert.equal(error.hidden, false);
assert.equal(config.open, true, 'Save errors must be visible');
controller.close();
assert.equal(config.open, false);
assert.equal(routeStatus.textContent, '已配置');
assert.equal(key.value, '');
assert.equal(error.hidden, true);
assert.equal(workspace.value, 'updated');

key.value = 'replacement';
input();
submit();
await nextTick();
assert.deepEqual(changes.at(-1), { workspaceId: 'updated', apiKey: 'replacement' });
assert.equal(key.value, '');
clear.dispatchEvent(new Event('click'));
await nextTick();
assert.deepEqual(changes.at(-1), { workspaceId: 'updated', clearKey: true });
assert.equal(clear.hidden, true);
assert.equal(workspace.value, env.workspaceId);
assert.match(status.textContent, /环境变量/);
workspace.value = 'other';
input(workspace);
assert.equal(save.disabled, true, 'Do not copy the environment key to another workspace');
controller.close();
await controller.refresh();
assert.equal(voice.value, customVoice);
assert.deepEqual(selectedModes(), ['deep']);
assert.equal(network.value, 'global');
assert.equal(preview.disabled, false, 'Environment credentials allow previews');
choose(volume, 0);
assert.equal(preview.disabled, true);
assert.equal(fields.liveVolumeLabel.textContent, '静音');
assert.equal(fraction(volume), 0);
choose(volume, 70);
await nextTick();

const contexts = [];
globalThis.AudioContext = class {
  constructor({ sampleRate }) { this.sampleRate = sampleRate; contexts.push(this); }
  async resume() {}
  createBuffer(channels, size, sampleRate) {
    this.channels = channels;
    this.bufferRate = sampleRate;
    this.samples = new Float32Array(size);
    return { getChannelData: () => this.samples, duration: size / sampleRate };
  }
  createBufferSource() {
    this.source = { connect() {}, start() { this.started = true; }, stop() { this.stopped = true; }, disconnect() {} };
    return this.source;
  }
  async close() { this.closed = true; }
};
listen();
await nextTick();
assert.deepEqual(previews, [data.preferences], 'Only preference fields are sent, never custom text or credentials');
assert.equal(previews[0].network, 'global');
assert.equal(contexts[0].sampleRate, 24000);
assert.equal(contexts[0].channels, 1);
assert.equal(contexts[0].bufferRate, 24000);
assert.deepEqual([...contexts[0].samples], [-1, .5], 'PCM16LE must respect offsets in the backing buffer');
assert.equal(preview.textContent, '停止');
assert.equal(preview['aria-pressed'], 'true');
assert.deepEqual(playing, [true]);
contexts[0].source.onended();
assert.equal(contexts[0].closed, true);
assert.deepEqual(playing, [true, false]);

const late = Promise.withResolvers();
pending = late.promise;
listen();
await nextTick();
controller.close();
assert.equal(cancels, 1);
assert.equal(contexts[1].closed, true);
pending = null;
await controller.refresh();
listen();
await nextTick();
late.resolve();
await nextTick();
assert.equal(contexts[1].source, undefined, 'An obsolete reply cannot play in the next preview');
assert.equal(contexts[2].source.started, true);
const previousWrites = writes.length;
emit({ type: 'preferences', preferences: { ...data.preferences, language: 'ja' } });
assert.equal(voice.value, liveDefaults.voices.ja);
assert.deepEqual(selectedModes(), ['deep']);
assert.equal(contexts[2].source.stopped, true);
assert.equal(preview.textContent, '试听');
assert.equal(preview['aria-pressed'], 'false');
assert.equal(writes.length, previousWrites, 'No write-back loop on spoken changes');
listen();
await nextTick();
listen();
assert.ok(contexts.every(c => c.closed));
assert.deepEqual(playing, [true, false, true, false, true, false]);
const { saveLivePreferences, previewLiveVoice } = api;
api.saveLivePreferences = async () => ({ ok: false, error: '偏好保存失败' });
choose(model, '');
await nextTick();
assert.equal(model.value, 'second/vendor/chat');
choose(network, 'direct');
await nextTick();
assert.equal(network.value, 'global');
selectMode('fast');
await nextTick();
assert.deepEqual(selectedModes(), ['deep']);
choose(language, 'en');
await nextTick();
assert.equal(language.value, 'ja', 'Roll back to the last persisted selection if saving fails');
assert.equal(fields.livePreferencesError.textContent, '偏好保存失败');
api.previewLiveVoice = async () => ({ ok: false, error: '无法连接输出服务' });
listen();
await nextTick();
assert.equal(fields.livePreferencesError.textContent, '无法连接输出服务');
assert.equal(contexts.at(-1).closed, true);
assert.equal(preview.textContent, '试听');
Object.assign(api, { saveLivePreferences, previewLiveVoice });
controller.close();
await controller.refresh();

const routes = [
  ['balanced', '日常均衡', 'fun', 'cosy'],
  ['smart', '智能增强', 'qwen', 'qwen'],
  ['natural', '拟人助理', 'qwen', 'minimax'],
  ['expressive3', '情感交流 · 3.0', 'fun', 'doubao3'],
  ['expressive', '情感交流 · 2.0', 'fun', 'doubao'],
  ['economy', '经济节能', 'sensevoice', 'cosy'],
];
assert.deepEqual(preset.options.map(o => [o.value, o.textContent]), [...routes.map(r => r.slice(0, 2)), ['custom', '自定义']]);
assert.equal(preset.options.at(-1).disabled, true);
assert.deepEqual(asr.options.map(o => o.value), ['fun', 'qwen', 'paraformer', 'sensevoice']);
assert.deepEqual(tts.options.map(o => o.value), ['cosy', 'qwen', 'minimax', 'doubao3', 'doubao']);
assert.ok(tts.options.every(o => !o.textContent.includes('合成')));
assert.equal(preset.value, 'balanced', 'Legacy settings default to Fun-ASR and CosyVoice');
const keyWrites = changes.length;
const change = async (field, value) => { choose(field, value); await nextTick(); };
await change(language, 'zh');
for (const [id, , recognition, synthesis] of routes) {
  await change(preset, id);
  const prefs = data.preferences;
  assert.deepEqual([preset.value, asr.value, tts.value], [id, recognition, synthesis]);
  assert.deepEqual([prefs.asr, prefs.tts ?? 'cosy'], [recognition, synthesis]);
  assert.equal(prefs.network, 'global', 'A speech preset must not change the network mode');
  assert.deepEqual(prefs.model, voiceModel, 'The language model remains independent of the speech preset');
  assert.deepEqual(selectedModes(), ['deep'], 'A speech preset must not change the reasoning mode');
  assert.deepEqual(voice.options.map(o => o.value), voicesFor(prefs).filter(v => v.languages.includes('zh')).map(v => v.id));
  assert.equal(voice.value, prefs.voices.zh);
  const external = synthesis === 'minimax' || synthesis === 'doubao' || synthesis === 'doubao3';
  assert.equal(services.textContent, external ? '百炼 · ' + (synthesis === 'minimax' ? 'MiniMax' : '豆包') : '百炼');
  assert.equal(routeStatus.textContent, external ? '待配置' : '已配置');
  assert.equal(fields.liveAsrCost.textContent, recognition === 'sensevoice' ? '本地运行'
    : recognition === 'qwen' ? '按 Token 计费' : '按时长计费');
  assert.equal(fields.liveTtsCost.textContent, synthesis === 'qwen' ? '按 Token 计费' : '按字符计费');
  assert.equal(provider.value, synthesis === 'doubao3' ? 'doubao' : external ? synthesis : 'bailian');
  assert.equal(fields.liveWorkspaceField.hidden, external);
  assert.equal(preview.disabled, external, 'A Bailian key must not enable another service');
  assert.equal(missing.hidden, !external);
  assert.equal(install.hidden, recognition !== 'sensevoice');
  assert.equal(fields.liveLocalLanguageRow.hidden, recognition !== 'sensevoice');
}
assert.equal(changes.length, keyWrites, 'Selecting a preset must never submit credentials');
assert.equal(fields.liveAsrCost.textContent, '本地运行');
assert.equal(localLanguage.value, 'zh');
await change(language, 'en');
assert.equal(localLanguage.value, 'auto');
assert.ok(!Object.hasOwn(data.preferences, 'localLanguage'), 'An implicit default follows the reply language without saving an override');
await change(localLanguage, 'zh');
assert.equal(data.preferences.localLanguage, 'zh');
assert.equal(language.value, 'en');
await change(language, 'zh');
await change(localLanguage, 'auto');
assert.equal(data.preferences.localLanguage, 'auto');
await change(asr, 'paraformer');
assert.equal(fields.liveLocalLanguageRow.hidden, true);
assert.deepEqual([preset.value, tts.value, data.preferences.asr], ['custom', 'cosy', 'paraformer']);
await change(tts, 'qwen');
assert.deepEqual([preset.value, asr.value, data.preferences.tts], ['custom', 'paraformer', 'qwen']);
assert.equal(fields.liveTtsCost.textContent, '按 Token 计费');
await change(asr, 'qwen');
assert.equal(preset.value, 'smart', 'Recognize a preset selected with independent controls');
await change(asr, 'sensevoice');
await controller.refresh();
assert.equal(fields.liveLocalLanguageRow.hidden, false);
assert.equal(localLanguage.value, 'auto', 'Changing providers preserves the explicit local recognition setting');
assert.equal(language.value, 'zh');
const click = el => el.dispatchEvent(new Event('click'));
assert.equal(install.hidden, false);
click(install);
click(install);
assert.equal(installs, 1);
assert.equal(install.disabled, true);
emit({ type: 'sensevoice-progress', callId: '', percent: 37 });
assert.match(install.textContent, /37%/);
installation.resolve({ ok: false, error: '安装失败，请重试' });
await nextTick();
assert.equal(installError.hidden, false);
assert.equal(installError.textContent, '安装失败，请重试');
assert.equal(install.disabled, false);
click(install);
await nextTick();
assert.equal(installError.hidden, true);
assert.equal(install['data-ready'], true);
assert.equal(install.disabled, true);
emit({ type: 'sensevoice-progress', callId: '', percent: 99 });
assert.equal(install.textContent, '本地模型已安装');
await controller.refresh();
click(install);
assert.equal(installs, 2, 'An installed local model must not be downloaded again');

await change(tts, 'minimax');
assert.match(missing.textContent, /MiniMax/);
await change(provider, 'doubao');
key.value = 'unsaved-doubao';
input();
config.open = false;
click(missing);
assert.equal(config.open, true);
assert.equal(provider.value, 'doubao');
assert.equal(key.value, 'unsaved-doubao', 'The missing-key shortcut must preserve unsaved input');
assert.equal(error.hidden, false);
await change(provider, 'bailian');
assert.equal(key.value, '');
assert.equal(workspace.value, env.workspaceId);
config.open = false;
click(missing);
assert.equal(config.open, true);
assert.equal(provider.value, 'minimax');
assert.ok(key.focused && workspace.disabled);
assert.equal(workspace.value, '');
const choices = {};
for (const service of ['minimax', 'doubao']) {
  if (tts.value !== service) await change(tts, service);
  assert.equal(provider.value, service);
  assert.equal(clear.hidden, true);
  assert.equal(preview.disabled, true);
  const count = previews.length;
  listen();
  await nextTick();
  assert.equal(previews.length, count);
  key.value = ' ' + service + '-fixture ';
  input();
  assert.equal(save.disabled, false);
  submit();
  await nextTick();
  assert.deepEqual(changes.at(-1), {provider: service, apiKey: service + '-fixture'});
  assert.equal(key.value, '');
  assert.equal(clear.hidden, false);
  assert.equal(preview.disabled, false);
  choices[service] = voice.options.find(o => o.value !== voice.value).value;
  await change(voice, choices[service]);
  await change(provider, 'bailian');
  assert.equal(tts.value, service, 'The credential editor must not reroute synthesis');
  assert.equal(services.textContent, service === 'minimax' ? 'MiniMax' : '豆包');
  assert.equal(routeStatus.textContent, '已配置');
  listen();
  await nextTick();
  assert.equal(previews.length, count + 1);
  assert.ok(isLivePreferences(previews.at(-1)));
  assert.equal(previews.at(-1).tts, service);
  assert.equal(previews.at(-1).voices.zh, choices[service]);
  assert.equal(contexts.at(-1).source.started, true);
}
await change(tts, 'cosy');
assert.ok(contexts.every(c => c.closed), 'Switching synthesis must stop active previews');
await change(language, 'en');
assert.equal(voice.value, customVoice);
await change(language, 'zh');
controller.close();
await controller.refresh();
assert.equal(config.open, false, 'Saved credentials should collapse when returning to settings');
for (const service of ['minimax', 'doubao']) {
  await change(tts, service);
  assert.equal(voice.value, choices[service]);
  assert.equal(preview.disabled, false);
}
const beforeV3 = changes.length;
await change(tts, 'doubao3');
assert.equal(provider.value, 'doubao');
assert.equal(preview.disabled, false);
assert.equal(voice.options.length, 12);
assert.equal(voice.value, 'multi_female_tuanzi_v3_uranus_bigtts');
await change(voice, 'multi_male_m191_v3_uranus_bigtts');
listen();
await nextTick();
assert.equal(previews.at(-1).tts, 'doubao3');
assert.equal(previews.at(-1).voices.zh, 'multi_male_m191_v3_uranus_bigtts');
await change(tts, 'doubao');
assert.equal(voice.value, choices.doubao);
await change(tts, 'doubao3');
assert.equal(voice.value, 'multi_male_m191_v3_uranus_bigtts');
assert.equal(changes.length, beforeV3, 'Versions share a provider key without rewriting it');
click(clear);
await nextTick();
assert.deepEqual(changes.at(-1), {provider: 'doubao', clearKey: true});
assert.equal(preview.disabled, true);
await change(tts, 'doubao');
assert.equal(preview.disabled, true);
await change(tts, 'minimax');
assert.equal(preview.disabled, false, 'Clearing Doubao must not remove the MiniMax key');
assert.equal(voice.value, choices.minimax);
data = { ...data, workspaceId: '', configured: false, hasKey: false, fromEnv: false };
await controller.refresh();
assert.equal(missing.hidden, true, 'Local recognition with MiniMax needs no Bailian account');
await change(asr, 'fun');
assert.equal(missing.hidden, false);
assert.match(missing.textContent, /百炼/);
assert.equal(preview.disabled, false, 'Speech synthesis previews do not require recognition credentials');
click(missing);
assert.equal(provider.value, 'bailian');
assert.ok(workspace.focused);
await change(asr, 'sensevoice');
assert.equal(missing.hidden, true);
assert.ok(writes.every(isLivePreferences));
console.log('PASS live modes, sliders, six presets, independent routing, SenseVoice installation, provider keys, voice recall, serialized preferences, playback, cancellation and spoken updates');
