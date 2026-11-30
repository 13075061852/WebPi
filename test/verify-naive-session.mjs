import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerNaiveProvider } from '../src/main/naive-provider.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-naive-session-'));
process.env.PI_CODING_AGENT_DIR = dir;
process.env.PI_OFFLINE = '1';
delete process.env.NAIVE_API_KEY;
const { ModelRuntime, createAgentSessionServices, createAgentSessionFromServices, SessionManager } =
  await import('@earendil-works/pi-coding-agent');
const runtime = await ModelRuntime.create({ authPath: path.join(dir, 'auth.json'), modelsPath: null, allowModelNetwork: false });
registerNaiveProvider(runtime);
await runtime.login('naive', 'api_key', { prompt: async () => 'sk-nv-offline-fixture' });
for (let attempt = 0; attempt < 2; attempt++) {
  const services = await createAgentSessionServices({ cwd: dir, agentDir: dir,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true } });
  registerNaiveProvider(services.modelRuntime);
  const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(dir), noTools: true });
  for (const id of ['naive-n0.5-flash', 'naive-n0.5-lite']) {
    await session.setModel(runtime.getModel('naive', id));
    assert.equal(session.model.id, id);
    assert.equal((await services.modelRuntime.getAuth(session.model)).auth.headers.Authorization, 'Bearer sk-nv-offline-fixture');
  }
  session.dispose();
}
await runtime.logout('naive');
console.log('PASS: independent session runtimes select both Naive models and resolve saved Bearer credentials');
