/** @typedef {import('../halo-store.mjs').HaloStore} Store */
/** @param {string} file */
const keyOf = file => String(file || '').replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();

// The SDK may use the entire first prompt as the display name. Cap the
// preview before IPC without splitting a UTF-16 surrogate pair.
/** @param {unknown} value */
export function conversationTitle(value) {
  return String(value || '').slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
}

/**
 * @template {{file:string, name:string}} Row
 * @param {Store} store
 * @param {Row[]} rows
 */
export function presentConversations(store, rows) {
  const order = store.data.conversationOrder || [];
  const known = new Set(order);
  const added = rows.map(row => keyOf(row.file)).filter(key => key && !known.has(key) && known.add(key));
  const next = [...added, ...order];
  if (added.length) { store.data.conversationOrder = next; store.save(); }
  const ranks = new Map(next.map((key, index) => [key, index]));
  return rows.map(row => ({...row, name: store.data.conversationNames?.[keyOf(row.file)] || row.name}))
    .sort((a, b) => (ranks.get(keyOf(a.file)) ?? next.length) - (ranks.get(keyOf(b.file)) ?? next.length));
}

/** @param {Store} store @param {string} file @param {string} name */
export function renameConversation(store, file, name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) throw Error('请输入 1–120 个字符的对话名称');
  store.set('conversationNames', {...store.data.conversationNames, [keyOf(file)]: name.trim()});
  return name.trim();
}

// The caller persists the changed metadata together with the session pointers.
/** @param {Store} store @param {string} file */
export function forgetConversation(store, file) {
  const key = keyOf(file);
  delete store.data.conversationNames?.[key];
  if (store.data.conversationOrder) {
    store.data.conversationOrder = store.data.conversationOrder.filter(item => item !== key);
  }
}
