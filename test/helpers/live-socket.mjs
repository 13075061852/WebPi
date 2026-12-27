import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

export class Socket extends EventEmitter {
  readyState = 0;
  bufferedAmount = 0;
  sent = [];
  open() { this.readyState = 1; this.emit('open'); }
  send(data) {
    assert.equal(this.readyState, 1);
    this.sent.push(typeof data === 'string' ? JSON.parse(data) : data);
  }
  event(event, payload = {}, id = this.id) {
    this.emit('message', Buffer.from(JSON.stringify({header: {event, task_id: id}, payload})), false);
  }
  get id() { return this.sent.at(-1)?.header?.task_id || this.sent[0]?.header?.task_id; }
  sentence(sentence) { this.event('result-generated', {output: {sentence}}); }
  pcm(values) { this.emit('message', Buffer.from(values), true); }
  ping() { if (!this.offline) this.emit('pong'); }
  close() { this.readyState = 3; this.emit('close'); }
  terminate() { this.close(); }
}
