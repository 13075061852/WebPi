import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import {
  createDynamicModelManager,
  isChatModelId,
  parseModelListResponse,
  resolveDiscoverySpec,
  synthesizeModelDefinition,
} from '../src/main/dynamic-models.mjs';
import { registerStepfunProvider } from '../src/main/stepfun-provider.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-dynamic-models-'));

try {
  // 1. Chat model filtering across providers
  assert.equal(isChatModelId('minimax', 'MiniMax-M4'), true);
  assert.equal(isChatModelId('minimax', 'MiniMax-M4-highspeed'), true);
  assert.equal(isChatModelId('minimax', 'MiniMax-M5-Preview'), true);
  assert.equal(isChatModelId('minimax', 'MiniMax-H3'), false);
  assert.equal(isChatModelId('minimax', 'speech-02-hd'), false);
  assert.equal(isChatModelId('minimax', 'music-2.0'), false);
  assert.equal(isChatModelId('minimax', 'embo-01'), false);

  assert.equal(isChatModelId('openai', 'gpt-6.0'), true);
  assert.equal(isChatModelId('openai', 'o4-mini'), true);
  assert.equal(isChatModelId('openai', 'whisper-1'), false);
  assert.equal(isChatModelId('openai', 'tts-1-hd'), false);
  assert.equal(isChatModelId('openai', 'text-embedding-3-large'), false);
  assert.equal(isChatModelId('openai', 'gpt-4o-realtime-preview'), false);

  assert.equal(isChatModelId('google', 'gemini-4.0-pro', { supportedGenerationMethods: ['generateContent'] }), true);
  assert.equal(isChatModelId('google', 'gemini-embedding-001', { supportedGenerationMethods: ['embedContent'] }), false);
  assert.equal(isChatModelId('google', 'imagen-4', { supportedGenerationMethods: ['predict'] }), false);

  assert.equal(isChatModelId('stepfun', 'step-6'), true);
  assert.equal(isChatModelId('stepfun', 'step-tts-mini'), false);
  assert.equal(isChatModelId('stepfun', 'step-asr'), false);
  assert.equal(isChatModelId('stepfun', 'step-1o-audio'), false);
  assert.equal(isChatModelId('stepfun', 'step-audio-2'), false);
  assert.equal(isChatModelId('stepfun', 'step-audio-r1.5'), false);
  assert.equal(isChatModelId('stepfun', 'step-gui'), false);
  assert.equal(isChatModelId('stepfun', 'step-router-v1'), false);
  assert.equal(isChatModelId('deepseek', 'deepseek-v4'), true);
  assert.equal(isChatModelId('together', 'org/chat-model', { type: 'chat' }), true);
  assert.equal(isChatModelId('together', 'org/embed-model', { type: 'embedding' }), false);

  // 2. Endpoint discovery resolution (including future unknown providers)
  const mmSpec = resolveDiscoverySpec({ id: 'minimax', baseUrl: 'https://api.minimax.io/anthropic' });
  assert.equal(mmSpec.endpoints[0].url, 'https://api.minimax.io/v1/models');
  assert.equal(mmSpec.endpoints[1].url, 'https://api.minimax.io/anthropic/v1/models');
  assert.equal(resolveDiscoverySpec({ id: 'minimax-cn', baseUrl: 'https://api.minimaxi.com/anthropic' }).endpoints[0].url, 'https://api.minimaxi.com/v1/models');
  assert.equal(resolveDiscoverySpec({ id: 'anthropic', baseUrl: 'https://api.anthropic.com' }).endpoints[0].url, 'https://api.anthropic.com/v1/models');
  assert.equal(resolveDiscoverySpec({ id: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }).endpoints[0].url, 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(resolveDiscoverySpec({ id: 'future-ai', baseUrl: 'https://api.future.ai/v1' }).endpoints[0].url, 'https://api.future.ai/v1/models');
  assert.equal(resolveDiscoverySpec({ id: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' }), null);
  assert.equal(resolveDiscoverySpec({ id: 'openai-codex', baseUrl: 'https://chatgpt.com/backend-api' }), null);
  assert.equal(resolveDiscoverySpec({ id: 'google-ai-ultra', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }), null);
  assert.equal(resolveDiscoverySpec({ id: 'huggingface', baseUrl: 'https://router.huggingface.co/v1' }), null);

  // 3. Response parser (OpenAI, Anthropic, Together array, Google paginated)
  assert.deepEqual(
    parseModelListResponse('openai', { object: 'list', data: [{ id: 'MiniMax-M4' }] }).items.map((x) => x.id),
    ['MiniMax-M4'],
  );
  assert.deepEqual(
    parseModelListResponse('anthropic', { data: [{ id: 'claude-5', display_name: 'Claude 5' }] }).items,
    [{ id: 'claude-5', name: 'Claude 5', type: undefined, contextWindow: undefined, maxTokens: undefined }],
  );
  assert.equal(parseModelListResponse('openai', [{ id: 'together-chat', type: 'chat', context_length: 262144 }]).items[0].contextWindow, 262144);
  const gParsed = parseModelListResponse('google', {
    models: [{ name: 'models/gemini-4.0-pro', displayName: 'Gemini 4.0 Pro', inputTokenLimit: 2000000, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'] }],
    nextPageToken: 'page-2',
  });
  assert.equal(gParsed.items[0].id, 'gemini-4.0-pro');
  assert.equal(gParsed.nextPageToken, 'page-2');

  // 4. Live discovery, fallback endpoint, Google pagination, persistence & offline restore
  const cacheFile = path.join(tmpDir, 'dynamic-models.json');
  const seenUrls = [];
  const mockFetch = async (url, init) => {
    seenUrls.push({ url, auth: init.headers.authorization || init.headers['x-api-key'] || init.headers['x-goog-api-key'] });
    if (url === 'https://api.minimax.io/v1/models') {
      // Force fallback to /anthropic/v1/models
      return new Response('not found', { status: 404 });
    }
    if (url === 'https://api.minimax.io/anthropic/v1/models') {
      assert.equal(init.headers['x-api-key'], 'sk-mm');
      return new Response(JSON.stringify({
        data: [
          { id: 'MiniMax-M3' },
          { id: 'MiniMax-M4' },
          { id: 'MiniMax-M4-highspeed' },
          { id: 'MiniMax-M5-Preview' },
          { id: 'MiniMax-H3' },
          { id: 'speech-02-hd' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === 'https://api.stepfun.com/v1/models') {
      return new Response(JSON.stringify({
        data: [{ id: 'step-5' }, { id: 'step-6-ultra' }, { id: 'step-tts-mini' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models')) {
      const page2 = url.includes('pageToken=next-page');
      return new Response(JSON.stringify(page2
        ? { models: [{ name: 'models/gemini-4.5-flash', displayName: 'Gemini 4.5 Flash', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'] }] }
        : { models: [{ name: 'models/gemini-4.0-pro', displayName: 'Gemini 4.0 Pro', inputTokenLimit: 2000000, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'next-page' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };

  const rt1 = await ModelRuntime.create({ allowModelNetwork: false, modelsPath: null });
  const sessionRt = await ModelRuntime.create({ allowModelNetwork: false, modelsPath: null });
  registerStepfunProvider(rt1);
  registerStepfunProvider(sessionRt);
  rt1.getAuth = async (id) => ({
    minimax: { auth: { apiKey: 'sk-mm' } },
    stepfun: { auth: { apiKey: 'sk-sf' } },
    google: { auth: { apiKey: 'sk-gg' } },
  })[id];

  const mgr1 = createDynamicModelManager({ cacheFile, fetchImpl: mockFetch });
  const refresh1 = await mgr1.refresh(rt1, {
    providers: ['minimax', 'stepfun', 'google'],
    force: true,
    runtimes: [sessionRt],
  });

  assert.deepEqual(refresh1.refreshedProviders.sort(), ['google', 'minimax', 'stepfun']);
  assert.equal(refresh1.addedIds.includes('minimax/MiniMax-M4'), false, 'Official kernel MiniMax-M4 must not be overwritten dynamically');
  assert.ok(refresh1.addedIds.includes('minimax/MiniMax-M4-highspeed'));
  assert.ok(refresh1.addedIds.includes('minimax/MiniMax-M5-Preview'));
  assert.ok(refresh1.addedIds.includes('stepfun/step-6-ultra'));
  assert.ok(refresh1.addedIds.includes('google/gemini-4.0-pro'));
  assert.ok(refresh1.addedIds.includes('google/gemini-4.5-flash'));

  // Built-in MiniMax-M3/M4 retain official specs; MiniMax-M4-highspeed gets curated hint; MiniMax-M5-Preview inherits flagship template without forceAdaptiveThinking
  const m3 = rt1.getModel('minimax', 'MiniMax-M3');
  const m4 = rt1.getModel('minimax', 'MiniMax-M4');
  const m4h = rt1.getModel('minimax', 'MiniMax-M4-highspeed');
  const m5 = rt1.getModel('minimax', 'MiniMax-M5-Preview');
  assert.ok(Array.isArray(m3.cost.tiers) && m3.cost.tiers.length > 0, 'Built-in MiniMax-M3 pricing must stay intact');
  assert.equal(m4.contextWindow, 1_000_000);
  assert.equal(m4.cost.input, 0.8);
  assert.equal(m4.cost.output, 3.1);
  assert.equal(m4h.contextWindow, 1_000_000);
  assert.equal(m4h.maxTokens, 262_144);
  assert.equal(m5.contextWindow, 1_000_000);
  assert.equal(m5.reasoning, true);
  assert.equal(m5.compat?.forceAdaptiveThinking, undefined);
  assert.equal(rt1.getModel('minimax', 'MiniMax-H3'), undefined);
  assert.equal(rt1.getModel('minimax', 'speech-02-hd'), undefined);

  // Synced to session runtime too
  assert.ok(sessionRt.getModel('minimax', 'MiniMax-M4'));
  assert.ok(sessionRt.getModel('minimax', 'MiniMax-M4-highspeed'));
  assert.ok(sessionRt.getModel('stepfun', 'step-6-ultra'));
  assert.ok(sessionRt.getModel('google', 'gemini-4.5-flash'));

  // 5. Cold-start offline restore from persisted cache (zero network!)
  assert.equal(fs.existsSync(cacheFile), true);
  const prevOffline = process.env.PI_OFFLINE;
  process.env.PI_OFFLINE = '1';
  try {
    let offlineFetches = 0;
    const rtOffline = await ModelRuntime.create({ allowModelNetwork: false, modelsPath: null });
    registerStepfunProvider(rtOffline);
    const mgrOffline = createDynamicModelManager({
      cacheFile,
      fetchImpl: async () => { offlineFetches++; throw new Error('must not fetch offline'); },
    });
    const applied = mgrOffline.applyToRuntime(rtOffline);
    assert.ok(applied.added >= 5);
    assert.ok(rtOffline.getModel('minimax', 'MiniMax-M4-highspeed'));
    assert.ok(rtOffline.getModel('minimax', 'MiniMax-M5-Preview'));
    assert.ok(rtOffline.getModel('stepfun', 'step-6-ultra'));
    assert.ok(rtOffline.getModel('google', 'gemini-4.0-pro'));

    // Automatic (non-forced) refresh respects PI_OFFLINE and makes zero requests
    const skipped = await mgrOffline.refresh(rtOffline, { force: false });
    assert.equal(offlineFetches, 0);
    assert.equal(skipped.refreshedProviders.length, 0);
  } finally {
    if (prevOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = prevOffline;
  }

  // 6. Transient failure must preserve previously cached dynamic models
  const failingMgr = createDynamicModelManager({
    cacheFile,
    fetchImpl: async () => new Response('upstream error', { status: 500 }),
  });
  const rtFail = await ModelRuntime.create({ allowModelNetwork: false, modelsPath: null });
  rtFail.getAuth = async (id) => id === 'minimax' ? { auth: { apiKey: 'sk-mm' } } : undefined;
  failingMgr.applyToRuntime(rtFail);
  const failRes = await failingMgr.refresh(rtFail, { providers: ['minimax'], force: true });
  assert.ok(failRes.errors.minimax);
  assert.ok(rtFail.getModel('minimax', 'MiniMax-M4-highspeed'), 'Cached dynamic model must survive transient API errors');

  // 7. Kernel upgrade precedence: if a newer Pi kernel ships official MiniMax-M4-highspeed, dynamic layer never overrides it
  const officialM4h = {
    id: 'MiniMax-M4-highspeed',
    name: 'MiniMax-M4-highspeed Official',
    api: 'anthropic-messages',
    provider: 'minimax',
    baseUrl: 'https://api.minimax.io/anthropic',
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 0.77, output: 2.99, cacheRead: 0.04, cacheWrite: 0 },
    contextWindow: 2_000_000,
    maxTokens: 524_288,
    type: 'chat',
  };
  let registeredWith = null;
  const futureKernelRuntime = {
    getProviders: () => [{ id: 'minimax', baseUrl: 'https://api.minimax.io/anthropic' }],
    getAllModels: () => [officialM4h],
    registerProvider: (id, cfg) => { registeredWith = { id, models: cfg.models }; },
    unregisterProvider: () => {},
  };
  failingMgr.applyToRuntime(futureKernelRuntime, ['minimax']);
  assert.ok(registeredWith, 'Still appends MiniMax-M5-Preview missing from future kernel');
  const m4hEntry = registeredWith.models.find((m) => m.id === 'MiniMax-M4-highspeed');
  const m5Entry = registeredWith.models.find((m) => m.id === 'MiniMax-M5-Preview');
  assert.equal(m4hEntry.name, 'MiniMax-M4-highspeed Official');
  assert.equal(m4hEntry.cost.input, 0.77);
  assert.equal(m4hEntry.contextWindow, 2_000_000);
  assert.ok(m5Entry, 'Even newer dynamic model still appended alongside future kernel model');

  // 8. Pure synthesis check for completely unknown provider
  const synth = synthesizeModelDefinition('custom-ai', { id: 'custom-v9' }, [{
    id: 'custom-v8',
    api: 'openai-completions',
    baseUrl: 'https://api.custom.ai/v1',
    reasoning: true,
    input: ['text', 'image'],
    contextWindow: 512_000,
    maxTokens: 32_768,
  }]);
  assert.equal(synth.id, 'custom-v9');
  assert.equal(synth.api, 'openai-completions');
  assert.equal(synth.contextWindow, 512_000);
  assert.equal(synth.reasoning, true);

  console.log('PASS dynamic model discovery: filtering, endpoint fallback, pagination, persistence, offline restore, error resilience and kernel-upgrade precedence');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
