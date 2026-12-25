// Shape checks at the main process boundary. Workspace permissions, revision
// checks and session ownership still belong to their respective services.
/** @typedef {(value: unknown) => boolean} Check */
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** @type {Check} */
const text = value => typeof value === 'string';
/** @type {Check} */
const name = value => typeof value === 'string' && !!value.trim() && !value.includes('\0');
/** @type {Check} */
const bool = value => typeof value === 'boolean';
/** @type {Check} */
const index = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
/** @param {Check} check @returns {Check} */
const optional = check => value => value === undefined || check(value);
/** @param {Check} check @returns {Check} */
const nullable = check => value => value == null || check(value);
/** @param {Check} check @returns {Check} */
const array = check => value => Array.isArray(value) && value.every(item => check(item));
/** @param {Record<string, Check>} fields @returns {Check} */
function shape(fields) {
  const entries = Object.entries(fields);
  return value => record(value) && entries.every(([field, check]) => check(value[field]));
}
/** @param {string[]} options @returns {Check} */
const oneOf = (...options) => value => typeof value === 'string' && options.includes(value);
/** @type {Check} */
const dimension = value => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1000;
/** @type {Check} */
const terminal = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value);
const image = shape({ type: oneOf('image'), data: name, mimeType: value => typeof value === 'string' && value.startsWith('image/') });
/** @type {Check} */
const imageRef = value => record(value) && index(value.message) && index(value.part) &&
  (value.toolCallId === undefined ? optional(index)(value.inline) : name(value.toolCallId) && value.inline === undefined);
const submission = [text, optional(shape({ images: optional(array(image)), names: optional(array(text)), preview: nullable(record) })), optional(name)];
const queue = { sessionId: name, index, queue: array(text) };
const recording = shape({ enabled: bool });
const file = shape({ path: name, content: text, revision: value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) });
const state = shape({ ready: bool, sessionId: nullable(name), cwd: nullable(name) });

/** @type {Readonly<Record<string, Check[]>>} */
const requests = {
  'halo:install-app-update': [name],
  'halo:skip-app-update': [name],
  'halo:prompt': submission,
  'halo:followUp': submission,
  'halo:steer': submission,
  'halo:abort': [optional(name)],
  'halo:compact': [optional(text), optional(name)],
  'halo:queue-promote': [shape(queue)],
  'halo:queue-remove': [shape({ ...queue, kind: oneOf('steering','followUp'), revision: index, edit: optional(bool) })],
  'halo:get-state': [],
  'halo:snapshot-view': [optional(bool)],
  'halo:history-page': [shape({ sessionId: name, before: index })],
  'halo:history-index': [shape({ sessionId: name, before: index })],
  'halo:history-images': [shape({ sessionId: name, before: index })],
  'halo:history-image': [shape({ sessionId: name, ref: imageRef })],
  'halo:list-sessions': [],
  'halo:open-session': [name],
  'halo:new-session': [nullable(name)],
  'halo:delete-session': [name],
  'halo:rename-session': [name, name],
  'halo:project-switch': [shape({ cwd: name })],
  'halo:project-remove': [shape({ cwd: name })],
  'halo:project-add': [shape({ dir: name })],
  'halo:project-rename': [shape({ cwd: name, name })],
  'halo:project-reorder': [shape({ cwds: array(name) })],
  'halo:read-tree': [optional(shape({ dir: optional(name), offset: optional(index), limit: optional(index), reveal: optional(name), query: optional(text) }))],
  'halo:read-file': [name],
  'halo:read-editable-file': [name],
  'halo:save-editable-file': [file],
  'halo:create-entry': [shape({ parent: nullable(text), name, kind: oneOf('file','dir') })],
  'halo:delete-entry': [shape({ target: name })],
  'halo:import-files': [shape({ root: name, target: nullable(text), sources: array(name) })],
  'halo:copy-file': [name],
  'halo:copy-image': [name],
  'halo:open-path': [name],
  'halo:open-external': [name],
  'halo:set-model': [name, name],
  'halo:auth-logout': [name],
  'halo:auth-account-capture': [name, optional(text)],
  'halo:auth-account-switch': [name, name],
  'halo:auth-account-remove': [name, name],
  'halo:auth-account-rename': [name, name, name],
  'halo:auth-account-quotas': [name],
  'halo:server-remove': [name],
  'halo:server-disconnect': [name],
  'halo:server-reorder': [array(name)],
  'halo:pty-start': [optional(shape({ id: optional(terminal), name: optional(text), cols: optional(dimension), rows: optional(dimension) }))],
  'halo:pty-view': [shape({ project: name, activeId: nullable(terminal), open: bool, tiled: bool })],
  'halo:pty-list': [],
  'halo:pty-command': [shape({ id: terminal, command: text })],
  'halo:pty-write': [shape({ id: terminal, data: text })],
  'halo:pty-resize': [shape({ id: terminal, cols: dimension, rows: dimension })],
  'halo:pty-ack': [shape({ id: terminal, size: index })],
  'halo:pty-kill': [terminal],
  'halo:pty-history-status': [],
  'halo:pty-history-clear': [value => value === true],
  'halo:pty-history-recording': [bool],
};

// Only validate reads here. Rejecting an already committed write as an invalid
// response could trigger a second send, a second deletion or another charge.
/** @type {Readonly<Record<string, Check>>} */
const replies = {
  'halo:read-editable-file': file,
  'halo:read-tree': shape({ root: name, tree: Array.isArray, total: index }),
  'halo:get-state': state,
  'halo:snapshot-view': shape({ state, messages: Array.isArray }),
  'halo:history-page': shape({ before: index, messages: Array.isArray, turnTimings: record }),
  'halo:history-index': array(shape({ offset: index, question: text, answer: text, timestamp: optional(index) })),
  'halo:history-images': Array.isArray,
  'halo:history-image': text,
  'halo:list-sessions': array(shape({ file: name, name: text, running: bool })),
  'halo:pty-history-status': recording,
  'halo:pty-list': shape({ terminals: Array.isArray, history: recording }),
};

/** @param {string} channel @param {unknown[]} args */
export function checkIpcRequest(channel, args) {
  const checks = requests[channel];
  if (checks && (args.length > checks.length || !checks.every((check, i) => check(args[i])))) {
    throw Error('请求参数无效，请确认输入后重试');
  }
}

/** @param {string} channel @param {unknown} data */
export function checkIpcReply(channel, data) {
  const check = replies[channel];
  if (check && !check(data)) throw Error('返回数据格式异常，请刷新后重试');
}

export const checkedRequests = Object.freeze(Object.keys(requests));
export const checkedReplies = Object.freeze(Object.keys(replies));

/**
 * Only forward the four progress signals the environment panel displays.
 * SDK events can also include command arguments, entire tool outputs and history.
 * @param {unknown} event
 * @returns {{type:'agent_start'} | {type:'tool_execution_start',toolName:string}
 *  | {type:'message_update',assistantMessageEvent:{type:'text_delta',delta:string}}
 *  | {type:'message_end',message:{role:'assistant',errorMessage:string}} | null}
 */
export function repairProgress(event) {
  if (!record(event)) return null;
  const { type, toolName, assistantMessageEvent: delta, message } = event;
  if (type === 'agent_start') return { type };
  if (type === 'tool_execution_start' && typeof toolName === 'string') return { type, toolName };
  if (type === 'message_update' && record(delta) && delta.type === 'text_delta' && typeof delta.delta === 'string') {
    return { type, assistantMessageEvent: { type: 'text_delta', delta: delta.delta.slice(-40000) } };
  }
  if (type === 'message_end' && record(message) && message.role === 'assistant' && typeof message.errorMessage === 'string') {
    return { type, message: { role: 'assistant', errorMessage: message.errorMessage } };
  }
  return null;
}
