// Unsent text, local paths and image bytes stay in this window's memory only.
/**
 * @typedef {{name:string, path:string, size?:number}} FileAttachment
 * @typedef {{name:string, mediaType:string, data:string}} ImageAttachment
 * @typedef {{files:FileAttachment[], images:ImageAttachment[]}} Attachments
 * @typedef {Attachments & {text:string, revision:number, pending:number, preparing:number,
 *   start:number|null, end:number|null, scope:string|null, key:string|null,
 *   id:string[]|null, file:string, discarded:boolean}} Draft
 * @typedef {{ready:boolean, cwd?:string, serverId?:string|null, sessionId?:string,
 *   sessionFile?:string, messageCount?:number, resumeDraftId?:string}} DraftTarget
 */
/** @param {unknown} value */
const pathKey = value => String(value || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
/** @returns {Draft} */
const empty = () => ({ text: '', files: [], images: [], revision: 0, pending: 0, preparing: 0,
  start: null, end: null, scope: null, key: null, id: null, file: '', discarded: false });
/** @param {Draft} draft */
const hasContent = draft => !!(draft.text || draft.files.length || draft.images.length);

/**
 * @param {{input:HTMLTextAreaElement, state:Attachments & {composerRevision:number}, render:()=>void}} options
 */
export function createComposerDrafts({ input, state, render }) {
  /** @type {Map<string|null,Draft>} */
  const cached = new Map();
  let active = empty();

  function current() {
    active.text = input.value;
    active.start = input.selectionStart;
    active.end = input.selectionEnd;
    active.files = state.files;
    active.images = state.images;
    active.revision = state.composerRevision;
    return active;
  }

  function show() {
    if (input.value !== active.text) input.value = active.text;
    if (active.start != null) input.setSelectionRange(active.start, active.end);
    state.images = active.images;
    state.files = active.files;
    render();
    // Painting the same draft again does not count as a new edit.
    state.composerRevision = active.revision;
  }

  /** @param {Draft} draft */
  function release(draft) {
    if (!draft.pending && !draft.preparing && !hasContent(draft) && cached.get(draft.key) === draft) {
      cached.delete(draft.key);
    }
  }

  /** @param {DraftTarget|null} st */
  function activate(st) {
    if (!st?.ready) return;
    // Remote state reports the most recent local cwd, which can change
    // independently of the selected remote workspace.
    const scope = JSON.stringify(st.serverId ? ['server', st.serverId] : ['local', pathKey(st.cwd)]);
    const file = pathKey(st.sessionFile);
    const id = st.sessionId ? ['id', st.sessionId] : file ? ['file', file] : null;
    const key = JSON.stringify([scope, id]);
    if (active.key === key) {
      if (file) active.file = file;
      return;
    }
    // Pi reuses one idle session per workspace. The ID survives its first
    // message. A startup draft without an ID can acquire one in place.
    if (!active.key || (active.scope === scope && !active.id && st.messageCount === 0 && !cached.has(key))) {
      Object.assign(active, { key, scope, id, file });
      return;
    }
    const previous = current();
    if (hasContent(previous) || previous.pending || previous.preparing) cached.set(previous.key, previous);
    const resumeKey = st.resumeDraftId && st.messageCount === 0
      ? JSON.stringify([scope, ['id', st.resumeDraftId]]) : key;
    const restored = cached.get(key) || cached.get(resumeKey);
    if (restored) cached.delete(restored.key);
    active = Object.assign(restored || empty(), { scope, key, id });
    if (file) active.file = file;
    show();
  }

  /** @param {string} sessionFile */
  function forgetSession(sessionFile) {
    const file = pathKey(sessionFile);
    if (!file) return;
    for (const draft of [active, ...cached.values()]) {
      if (draft.file !== file) continue;
      cached.delete(draft.key);
      Object.assign(draft, { discarded: true, text: '', files: [], images: [] });
      if (draft === active) { active = empty(); show(); }
    }
  }

  // Every async action retains the original draft object, even across A → B → A.
  /** @param {Draft} owner @param {(draft:Draft)=>unknown} change */
  function edit(owner, change) {
    if (owner.discarded) return false;
    if (owner === active) current();
    if (change(owner) === false) return false;
    owner.revision++;
    if (owner === active) show();
    return true;
  }

  /** @template T @param {(owner:Draft)=>Promise<T>} action */
  async function prepare(action) {
    const owner = current();
    owner.preparing++;
    try { return await action(owner); }
    finally { owner.preparing--; release(owner); }
  }

  function take() {
    const owner = current();
    const { text, images, files, start, end } = owner;
    owner.pending++;
    edit(owner, draft => Object.assign(draft, { text: '', images: [], files: [], start: 0, end: 0 }));
    const revision = owner.revision;
    return {
      images, files,
      /** @param {boolean} allowVisible */
      rollback(allowVisible) {
        if (owner === active && !allowVisible) return;
        edit(owner, draft => {
          if (draft.revision !== revision || hasContent(draft)) return false;
          Object.assign(draft, { text, images, files, start, end });
        });
      },
      finish() { owner.pending--; release(owner); },
    };
  }

  /** @param {Draft} owner */
  const visible = owner => owner === active;
  return { activate, current, edit, prepare, take, forgetSession, visible };
}
