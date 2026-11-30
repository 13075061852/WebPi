import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { IPC_SEND_CHANNELS, IPC_EVENT_CHANNELS } from '../src/shared/ipc-channels.mjs';

const preload = fs.readFileSync('src/preload/preload.cjs', 'utf8');
const mainFiles = [
  'src/main/main.mjs',
  ...fs.readdirSync('src/main/ipc').filter(f => f.endsWith('.mjs')).map(f => path.join('src/main/ipc', f)),
];
const mainBlob = mainFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');

const handled = new Set([...mainBlob.matchAll(/\bhandle\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]));
// protocol.handle registers custom URL schemes, not IPC channels.
for (const scheme of ['halo-theme', 'halo-preview']) handled.delete(scheme);

const invoked = new Set([...preload.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]));
const sent = new Set([...preload.matchAll(/ipcRenderer\.send\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]));
const mainOn = new Set([...mainBlob.matchAll(/ipcMain\.on\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]));
const listened = new Set([...preload.matchAll(/listen\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]));

const missingHandlers = [...invoked].filter(ch => !handled.has(ch));
const orphanHandlers = [...handled].filter(ch => !invoked.has(ch));
assert.deepEqual(missingHandlers, [], `Preload invokes missing main handlers: ${missingHandlers.join(', ')}`);
assert.deepEqual(orphanHandlers, [], `Main registers unused handlers not exposed in preload: ${orphanHandlers.join(', ')}`);

assert.deepEqual([...sent].sort(), [...IPC_SEND_CHANNELS].sort(), 'IPC send channels must match canonical registry');
assert.deepEqual([...mainOn].sort(), [...IPC_SEND_CHANNELS].sort(), 'ipcMain.on listeners must match canonical registry');
assert.deepEqual([...listened].sort(), [...IPC_EVENT_CHANNELS].sort(), 'Preload event listeners must match canonical registry');

console.log(`PASS IPC parity: ${handled.size} invoke channels, ${sent.size} send channels, ${listened.size} event channels 1:1 aligned`);
