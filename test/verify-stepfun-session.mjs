import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerStepfunProvider } from '../src/main/stepfun-provider.mjs';
import { fetchProviderQuota, quotaKindFor } from '../src/main/quota/quota-providers.mjs';
import { quotaAuthExpired } from '../src/main/quota/quota-auth.mjs';
import { TurnCost } from '../src/renderer/js/turn-cost.mjs';

const EXPECTED_IDS = [
  'step-5',
  'step-5-preview',
  'step-3.7-flash',
  'step-3.5-flash',
  'step-3.5-flash-2603',
  'step-1o-turbo-vision',
];

function sseResponse(chunks) {
  const body = chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-stepfun-session-'));
process.env.PI_CODING_AGENT_DIR = dir;
process.env.PI_OFFLINE = '1';
delete process.env.STEPFUN_API_KEY;

try {
  const { ModelRuntime, createAgentSessionServices, createAgentSessionFromServices, SessionManager } =
    await import('@earendil-works/pi-coding-agent');

  const runtime = await ModelRuntime.create({
    authPath: path.join(dir, 'auth.json'),
    modelsPath: null,
    allowModelNetwork: false,
  });
  registerStepfunProvider(runtime);

  const provider = runtime.getProvider('stepfun');
  assert.equal(provider?.name, 'StepFun');
  assert.equal(provider?.baseUrl, 'https://api.stepfun.com/v1');
  assert.ok(provider?.auth?.apiKey?.login, 'StepFun should support API key login');

  await runtime.login('stepfun', 'api_key', { prompt: async () => 'sk-step-offline-fixture' });

  for (let attempt = 0; attempt < 2; attempt++) {
    const services = await createAgentSessionServices({
      cwd: dir,
      agentDir: dir,
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true },
    });
    registerStepfunProvider(services.modelRuntime);
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(dir),
      noTools: true,
    });
    for (const id of EXPECTED_IDS) {
      await session.setModel(runtime.getModel('stepfun', id));
      assert.equal(session.model.provider, 'stepfun');
      assert.equal(session.model.id, id);
      const resolved = await services.modelRuntime.getAuth(session.model);
      assert.equal(resolved?.auth?.apiKey, 'sk-step-offline-fixture');
    }
    session.dispose();
  }

  // Verify wire payload and SSE parsing (reasoning + reasoning_content dedup, cached_tokens, effort clamping).
  const captured = [];
  const mockFetch = async (url, init) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const payload = JSON.parse(String(init?.body || '{}'));
    captured.push({ url: String(url), headers, payload });
    return sseResponse([
      {
        id: 'step-chat-1',
        object: 'chat.completion.chunk',
        created: 1767196800,
        model: payload.model,
        choices: [{ index: 0, delta: { role: 'assistant', reasoning: '先思考', reasoning_content: '先思考', content: '' }, finish_reason: null }],
      },
      {
        id: 'step-chat-1',
        object: 'chat.completion.chunk',
        created: 1767196800,
        model: payload.model,
        choices: [{ index: 0, delta: { content: '你好！' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 500,
          total_tokens: 1500,
          prompt_tokens_details: { cached_tokens: 400 },
          completion_tokens_details: { reasoning_tokens: 200 },
        },
      },
    ]);
  };

  const context = {
    systemPrompt: '你是助手',
    messages: [{ role: 'user', content: '你好', timestamp: Date.now() }],
  };

  const step5Message = await runtime.completeSimple(runtime.getModel('stepfun', 'step-5'), context, {
    reasoning: 'xhigh',
    fetch: mockFetch,
  });
  assert.equal(step5Message.stopReason, 'stop');
  assert.deepEqual(
    step5Message.content.filter(b => b.type === 'thinking').map(b => b.thinking),
    ['先思考'],
    'Simultaneous reasoning + reasoning_content must not duplicate thinking deltas',
  );
  assert.deepEqual(
    step5Message.content.filter(b => b.type === 'text').map(b => b.text),
    ['你好！'],
  );
  assert.equal(step5Message.usage.input, 600);
  assert.equal(step5Message.usage.cacheRead, 400);
  assert.equal(step5Message.usage.output, 500);
  assert.equal(step5Message.usage.reasoning, 200);
  assert.ok(step5Message.usage.cost.total > 0, 'Step 5 usage cost should be calculated');

  const firstReq = captured[0];
  assert.equal(firstReq.url, 'https://api.stepfun.com/v1/chat/completions');
  assert.equal(firstReq.headers.authorization, 'Bearer sk-step-offline-fixture');
  assert.equal(firstReq.payload.messages[0].role, 'system', 'StepFun must receive system role, not developer');
  assert.equal(firstReq.payload.store, undefined, 'StepFun must not receive OpenAI store flag');
  assert.equal(firstReq.payload.max_completion_tokens, undefined, 'StepFun must use max_tokens');
  assert.ok(firstReq.payload.max_tokens > 0);
  assert.equal(firstReq.payload.reasoning_effort, 'xhigh');

  // Verify reasoning_effort clamping per model specification.
  await runtime.completeSimple(runtime.getModel('stepfun', 'step-3.7-flash'), context, { reasoning: 'xhigh', fetch: mockFetch });
  assert.equal(captured[1].payload.reasoning_effort, 'high');

  await runtime.completeSimple(runtime.getModel('stepfun', 'step-3.5-flash-2603'), context, { reasoning: 'medium', fetch: mockFetch });
  assert.equal(captured[2].payload.reasoning_effort, 'high');

  await runtime.completeSimple(runtime.getModel('stepfun', 'step-3.5-flash-2603'), context, { reasoning: 'low', fetch: mockFetch });
  assert.equal(captured[3].payload.reasoning_effort, 'low');

  await runtime.completeSimple(runtime.getModel('stepfun', 'step-3.5-flash'), context, { reasoning: 'high', fetch: mockFetch });
  assert.equal(captured[4].payload.reasoning_effort, undefined, 'Base step-3.5-flash must not send reasoning_effort');

  // Verify official StepFun account balance quota and 401 expiry classification.
  assert.equal(quotaKindFor('stepfun'), 'balance');
  const balance = await fetchProviderQuota('stepfun', { type: 'api_key', key: 'sk-step-offline-fixture' }, {
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://api.stepfun.com/v1/accounts');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer sk-step-offline-fixture');
      return new Response(JSON.stringify({
        object: 'account',
        type: 'prepaid',
        balance: 18.5,
        total_cash_balance: 50,
        total_voucher_balance: 10,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.deepEqual(balance, { kind: 'balance', label: '余额', value: 18.5, currency: 'CNY', voucher: 10 });

  await assert.rejects(
    () => fetchProviderQuota('stepfun', { type: 'api_key', key: 'sk-bad' }, {
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 }),
    }),
    error => quotaAuthExpired(error) === true,
  );

  // Verify TurnCost treats StepFun as a domestic CNY-converted provider.
  const turn = new TurnCost();
  turn.add({ provider: 'stepfun', model: 'step-5', usage: { cost: { total: 0.1 } } });
  assert.equal(turn.format({ rate: 7, date: '2026-12-01' }).text, '约 ¥0.7000');

  await runtime.logout('stepfun');
  console.log('PASS: StepFun provider sessions, wire compatibility, streaming reasoning, account balance quota, and CNY turn cost');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
