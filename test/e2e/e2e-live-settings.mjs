import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

// Exercise the real renderer, IPC and v1 preference file, without a voice key,
// physical microphone, model calls or an installed copy's settings.
const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-live-settings-')));
const profile = path.join(fixture, 'profile'), cwd = path.join(fixture, 'project');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, TEMP: fixture, TMP: fixture, PI_OFFLINE: '1',
  APPDATA: path.join(fixture, 'roaming'), LOCALAPPDATA: path.join(fixture, 'local'),
  PI_CODING_AGENT_DIR: path.join(fixture, 'agent'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
};
for (const dir of [profile, cwd, env.APPDATA, env.LOCALAPPDATA, env.PI_CODING_AGENT_DIR]) fs.mkdirSync(dir);
const settings = path.join(profile, 'halo-settings.json'), voice = path.join(profile, 'halo-live.json');
const globalProxy = { mode: 'proxy', port: 1 };
fs.writeFileSync(settings, JSON.stringify({ cwd, projects: [{ cwd }], globalProxy }), 'utf8');
fs.writeFileSync(voice, JSON.stringify({ version: 1, workspaceId: '' }), 'utf8');
const selected = 'multi_male_m191_v3_uranus_bigtts';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

async function verify(restart) {
  const app = await launchElectronApp({ fixture, profile, env, fakeMedia: true });
  const { evaluate } = app;
  const select = async (id, value) => {
    const changed = await evaluate(`(() => {
      const control = document.getElementById(${JSON.stringify(id)});
      if (!control.getClientRects().length || control.matches(':disabled')) return false;
      control.value = ${JSON.stringify(value)};
      control.dispatchEvent(new Event('change', { bubbles: true }));
      return control.value;
    })()`);
    assert.equal(changed, value, id);
  };
  const values = () => evaluate(`['livePreset','liveAsr','liveTts','liveNetwork','liveVoice']
    .map(id => document.getElementById(id).value)`);
  const portrait = name => waitUntil(() => evaluate(`document.querySelector('#liveSettingsAvatar[data-avatar-ready]')
    ?.style.backgroundImage.includes(${JSON.stringify(name)})`), 'Missing local avatar ' + name);
  try {
    await evaluate(`document.getElementById('btnSettings').click();
      document.querySelector('#settingsModal [data-pane="live"]').click()`);
    await waitUntil(() => evaluate(`!!document.querySelector('#setPane-live.active #livePreferences:enabled')
      && document.getElementById('liveSettingsForm').getAttribute('aria-busy') === 'false'`), 'Voice settings unavailable');
    assert.equal(await evaluate("document.getElementById('livePreview').disabled"), true);
    if (!restart) {
      // Use Chromium's synthetic device while keeping the application's permission handler.
      assert.deepEqual(await evaluate(`(async () => {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        try { return stream.getTracks().map(track => [track.kind, track.readyState]); }
        finally { stream.getTracks().forEach(track => track.stop()); }
      })()`), [['audio', 'live']]);
      assert.deepEqual((await values()).slice(0, 4), ['balanced', 'fun', 'cosy', 'smart']);
      await select('liveNetwork', 'global');
      await waitUntil(() => read(voice).preferences?.network === 'global', 'Global routing was not persisted');
      await select('livePreset', 'expressive3');
      assert.deepEqual(await values(), ['expressive3', 'fun', 'doubao3', 'global', 'multi_female_tuanzi_v3_uranus_bigtts']);
      await portrait('tuanzi.png');
      await select('liveVoice', selected);
      await select('liveNetwork', 'direct');
      await select('liveTts', 'doubao');
      assert.equal((await values())[0], 'expressive');
      await select('liveTts', 'doubao3');
      await waitUntil(() => {
        const p = read(voice).preferences;
        return p?.network === 'direct' && p.tts === 'doubao3' && p.voices.zh === selected && p.voiceSets?.doubao;
      }, 'Versioned voices and routing did not reach the profile');
    }
    assert.deepEqual(await values(), ['expressive3', 'fun', 'doubao3', 'direct', selected]);
    await portrait('m191.png');
    assert.equal(await evaluate("document.getElementById('livePreferencesError').hidden"), true);
    assert.deepEqual(read(settings).globalProxy, globalProxy);
    await app.close();
  } catch (error) {
    await app.stop();
    throw error;
  }
}

await verify(false);
await verify(true);
console.log(JSON.stringify({ ok: true, fixture, packaged: !!process.env.HALO_PACKAGED_EXE,
  checks: ['synthetic microphone permission', 'v1 defaults', 'routing isolation', 'Doubao 2/3 presets', 'avatar assets', 'restart persistence'] }));
