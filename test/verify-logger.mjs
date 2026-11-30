import assert from 'node:assert/strict';
import { createLogger, redactText, getRecentLogs, clearRecentLogs } from '../src/main/logger.mjs';

clearRecentLogs();
const prevLevel = process.env.HALO_LOG_LEVEL;
process.env.HALO_LOG_LEVEL = 'silent';
try {
  assert.equal(redactText('Authorization: Bearer secret-jwt-token-123'), 'Authorization: Bearer ***');
  assert.equal(redactText('key sk-proj1234567890abcdef leaked'), 'key sk-*** leaked');
  assert.equal(redactText('https://api.example.com/v1?key=abc123&ok=1'), 'https://api.example.com/v1?key=***&ok=1');
  assert.equal(redactText('{"password":"mypassword","ok":true}'), '{"password":"***","ok":true}');

  const log = createLogger('test-scope');
  log.info('auth header Bearer super-secret-value');
  log.error('request failed', { apiKey: 'sk-123456789012', status: 500 });

  const entries = getRecentLogs(10);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].scope, 'test-scope');
  assert.ok(!entries[0].message.includes('super-secret-value'));
  assert.ok(!entries[1].detail.includes('sk-123456789012'));
} finally {
  if (prevLevel === undefined) delete process.env.HALO_LOG_LEVEL;
  else process.env.HALO_LOG_LEVEL = prevLevel;
  clearRecentLogs();
}

console.log('PASS structured logger redaction and bounded ring buffer');
