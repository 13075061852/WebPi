/**
 * @typedef {(path: string) => void} OpenToolFile
 * @typedef {{ toolName?: string, onOpenFile?: OpenToolFile }} ToolOptions
 * @typedef {{ diff?: string, patch?: string, firstChangedLine?: number, fileSnapshot?: {
 *   path: string, existed: boolean, before: string | null, after: string | null, beforeLines: number,
 *   afterLines: number, beforeSize: number, afterSize: number, truncated: boolean, binary: boolean
 * } } & Record<string, unknown>} ToolDetails
 * @typedef {{ input: HTMLElement, body: HTMLElement, out: HTMLElement, toolName: string,
 *   args: Record<string, unknown>, onOpenFile: OpenToolFile | null, settled: boolean,
 *   scrollToFirstChange: (() => void) | null }} ToolView
 */
const motions = new WeakMap();
/** @type {WeakMap<HTMLElement, ToolView>} */
const stateMap = new WeakMap();

export const MAX_TOOL_OUTPUT = 16000;

const FIELD_LABELS = {
  path: '路径',
  file: '文件',
  command: '命令',
  cmd: '命令',
  cwd: '目录',
  timeout: '超时',
  offset: '起始行',
  limit: '上限',
  pattern: '匹配模式',
  glob: '文件过滤',
  ignoreCase: '忽略大小写',
  literal: '字面匹配',
  context: '上下文行',
  prompt: '提示词',
  query: '查询',
  queries: '查询',
  names: '名称',
  action: '操作',
  url: '网址',
  model: '模型',
  provider: '平台',
  resolution: '分辨率',
  duration: '时长',
  ratio: '画幅',
  size: '尺寸',
  references: '参考图',
  first_frame: '首帧图',
  serverId: '服务器',
  sourceServerId: '源服务器',
  targetServerId: '目标服务器',
  title: '标题',
  output: '输出路径',
  screenshot: '截图',
  selector: '选择器',
  text: '文本',
  task_id: '任务 ID',
};

const SHELL_TOOLS = new Set(['bash', 'powershell', 'ssh_exec']);
const SEARCH_TOOLS = new Set(['grep', 'glob', 'find', 'ls']);

function truncText(text, max = MAX_TOOL_OUTPUT) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n…（已截断，共 ${s.length} 字符）`;
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function splitLines(text) {
  if (text == null || text === '') return [];
  return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

/** @param {Record<string, unknown>} [args] @returns {{oldText: string, newText: string}[]} */
function normalizeEdits(args = {}) {
  if (!args || typeof args !== 'object') return [];
  const list = [];
  if (Array.isArray(args.edits)) {
    for (const item of args.edits) {
      if (item && typeof item === 'object' && (typeof item.oldText === 'string' || typeof item.newText === 'string')) {
        list.push({ oldText: String(item.oldText ?? ''), newText: String(item.newText ?? '') });
      }
    }
  } else if (typeof args.edits === 'string') {
    try {
      const parsed = JSON.parse(args.edits);
      if (Array.isArray(parsed)) return normalizeEdits({ edits: parsed });
      if (parsed && typeof parsed === 'object') return normalizeEdits({ edits: [parsed] });
    } catch { /* ignore malformed partial string */ }
  }
  if (typeof args.oldText === 'string' || typeof args.newText === 'string') {
    list.push({ oldText: String(args.oldText ?? ''), newText: String(args.newText ?? '') });
  }
  return list;
}

/**
 * Parse either Pi's line-numbered diff (`- 12 foo`, `+ 12 bar`, `  13 baz`, `   ...`)
 * or standard unified diff with hunk headers (`-foo`, `+bar`, ` baz`).
 * @param {string} diffText
 */
export function parseDiffLines(diffText) {
  const rows = [];
  const deletedLines = new Set();
  const addedLines = new Set();
  if (!diffText) return { rows, deletedLines, addedLines, addCount: 0, delCount: 0 };

  let oldCursor = null;
  let newCursor = null;
  let addCount = 0;
  let delCount = 0;

  for (const rawLine of splitLines(diffText)) {
    if (rawLine.startsWith('--- ') || rawLine.startsWith('+++ ')) continue;
    const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(rawLine);
    if (hunkMatch) {
      oldCursor = Number(hunkMatch[1]);
      newCursor = Number(hunkMatch[2]);
      rows.push({ type: 'skip', lineNo: '', sign: '@@', text: rawLine });
      continue;
    }
    if (/^\s+\.\.\.$/.test(rawLine)) {
      rows.push({ type: 'skip', lineNo: '', sign: '···', text: '' });
      continue;
    }
    // Pi edit-diff format: `+<padded lineNo> <code>`, `-<padded lineNo> <code>`, ` <padded lineNo> <code>`
    const piMatch = /^([+\- ])(\s*\d+) (.*)$/.exec(rawLine);
    if (piMatch && oldCursor === null) {
      const sign = piMatch[1];
      const num = Number(piMatch[2].trim());
      const text = piMatch[3];
      if (sign === '+') {
        addCount++;
        addedLines.add(num);
        rows.push({ type: 'add', lineNo: String(num), sign: '+', text });
      } else if (sign === '-') {
        delCount++;
        deletedLines.add(num);
        rows.push({ type: 'del', lineNo: String(num), sign: '-', text });
      } else {
        rows.push({ type: 'ctx', lineNo: String(num), sign: ' ', text });
      }
      continue;
    }
    if (rawLine.startsWith('+')) {
      addCount++;
      const num = newCursor !== null ? newCursor++ : null;
      if (num !== null) addedLines.add(num);
      rows.push({ type: 'add', lineNo: num !== null ? String(num) : '', sign: '+', text: rawLine.slice(1) });
    } else if (rawLine.startsWith('-')) {
      delCount++;
      const num = oldCursor !== null ? oldCursor++ : null;
      if (num !== null) deletedLines.add(num);
      rows.push({ type: 'del', lineNo: num !== null ? String(num) : '', sign: '-', text: rawLine.slice(1) });
    } else if (rawLine.startsWith(' ')) {
      const num = newCursor !== null ? newCursor : oldCursor;
      if (oldCursor !== null) oldCursor++;
      if (newCursor !== null) newCursor++;
      rows.push({ type: 'ctx', lineNo: num !== null ? String(num) : '', sign: ' ', text: rawLine.slice(1) });
    } else {
      rows.push({ type: 'ctx', lineNo: '', sign: ' ', text: rawLine });
    }
  }
  return { rows, deletedLines, addedLines, addCount, delCount };
}

function buildRowsFromEdits(edits) {
  const rows = [];
  let addCount = 0;
  let delCount = 0;
  edits.forEach((edit, index) => {
    if (edits.length > 1) {
      rows.push({ type: 'skip', lineNo: '', sign: `#${index + 1}`, text: `第 ${index + 1} 处修改` });
    }
    for (const line of splitLines(edit.oldText)) {
      delCount++;
      rows.push({ type: 'del', lineNo: '', sign: '-', text: line });
    }
    for (const line of splitLines(edit.newText)) {
      addCount++;
      rows.push({ type: 'add', lineNo: '', sign: '+', text: line });
    }
  });
  return { rows, deletedLines: new Set(), addedLines: new Set(), addCount, delCount };
}

function renderCodeRows(doc, rows, { emptyText = '（空文件）' } = {}) {
  const wrap = el(doc, 'div', 'td-code-view');
  if (!rows.length) {
    wrap.append(el(doc, 'div', 'td-empty', emptyText));
    return wrap;
  }
  const frag = doc.createDocumentFragment();
  for (const row of rows) {
    const lineEl = el(doc, 'div', `td-row is-${row.type}`);
    if (row.highlight) lineEl.classList.add('is-changed');
    lineEl.append(
      el(doc, 'span', 'td-ln', row.lineNo),
      el(doc, 'span', 'td-sign', row.sign),
      el(doc, 'span', 'td-code', row.text),
    );
    frag.append(lineEl);
  }
  wrap.append(frag);
  return wrap;
}

/**
 * @param {Document} doc
 * @param {string} text
 * @param {{ highlightLines?: ReadonlySet<number>, highlightKind?: 'add' | 'del', emptyText?: string, notice?: string }} [options]
 */
function renderFullFileView(doc, text, { highlightLines, highlightKind, emptyText = '（空文件）', notice = '' } = {}) {
  const container = el(doc, 'div', 'td-file-panel');
  if (notice) container.append(el(doc, 'div', 'td-notice', notice));
  const lines = splitLines(text);
  const rows = lines.map((line, i) => {
    const num = i + 1;
    const isHit = highlightLines?.has(num);
    return {
      type: isHit ? highlightKind : 'ctx',
      lineNo: String(num),
      sign: isHit ? (highlightKind === 'del' ? '-' : '+') : ' ',
      text: line,
      highlight: Boolean(isHit),
    };
  });
  container.append(renderCodeRows(doc, rows, { emptyText }));
  return container;
}

function renderEditBlocksFallback(doc, edits, side, notice) {
  const container = el(doc, 'div', 'td-file-panel');
  if (notice) container.append(el(doc, 'div', 'td-notice', notice));
  const rows = [];
  const kind = side === 'before' ? 'del' : 'add';
  const sign = side === 'before' ? '-' : '+';
  edits.forEach((edit, idx) => {
    if (edits.length > 1) {
      rows.push({ type: 'skip', lineNo: '', sign: `#${idx + 1}`, text: `第 ${idx + 1} 处${side === 'before' ? '改动前' : '改动后'}` });
    }
    const content = side === 'before' ? edit.oldText : edit.newText;
    const lines = splitLines(content);
    if (!lines.length) {
      rows.push({ type: 'skip', lineNo: '', sign: '·', text: side === 'before' ? '（空）' : '（已删除）' });
    } else {
      lines.forEach((line, i) => rows.push({ type: kind, lineNo: String(i + 1), sign, text: line }));
    }
  });
  container.append(renderCodeRows(doc, rows, { emptyText: '（无内容）' }));
  return container;
}

function wireCopyButton(btn, getText) {
  let resetTimer = null;
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    const content = getText();
    if (!content) return;
    navigator.clipboard?.writeText(content).then(() => {
      btn.textContent = '已复制';
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => { btn.textContent = '复制'; }, 1400);
    }).catch(() => {});
  });
}

function makeActionBtn(doc, label, title) {
  const btn = el(doc, 'button', 'td-btn', label);
  btn.type = 'button';
  if (title) btn.title = title;
  return btn;
}

function formatByteSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatPrettyJsonIfPossible(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
  if (trimmed.includes('\n')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return null;
  }
}

function renderKeyValueArgs(doc, args, { omitKeys = [] } = {}) {
  const skip = new Set(omitKeys);
  const entries = Object.entries(args || {}).filter(([k, v]) => !skip.has(k) && v !== undefined && v !== null && v !== '');
  if (!entries.length) return null;
  const grid = el(doc, 'div', 'td-kv');
  for (const [key, value] of entries) {
    const row = el(doc, 'div', 'td-kv-row');
    row.append(el(doc, 'span', 'td-kv-key', FIELD_LABELS[key] || key));
    const valEl = el(doc, 'div', 'td-kv-val');
    if (Array.isArray(value) && value.every(item => typeof item === 'string' && item.length <= 64 && !item.includes('\n'))) {
      const chips = el(doc, 'div', 'td-chips');
      for (const item of value) chips.append(el(doc, 'span', 'td-chip', item));
      valEl.append(chips);
    } else if (typeof value === 'boolean') {
      valEl.append(el(doc, 'span', 'td-chip', value ? '是' : '否'));
    } else if (typeof value === 'number') {
      valEl.append(el(doc, 'span', 'td-mono', String(value)));
    } else if (typeof value === 'string') {
      if (value.includes('\n') || value.length > 100) {
        valEl.append(el(doc, 'pre', 'td-pre', truncText(value, 8000)));
      } else {
        valEl.append(el(doc, 'span', 'td-text', value));
      }
    } else {
      valEl.append(el(doc, 'pre', 'td-pre', truncText(JSON.stringify(value, null, 2), 8000)));
    }
    row.append(valEl);
    grid.append(row);
  }
  return grid;
}

function renderShellInput(doc, input, toolName, args = {}) {
  input.replaceChildren();
  const command = String(args.command || args.cmd || '');
  const head = el(doc, 'div', 'td-head');
  const left = el(doc, 'div', 'td-head-left');
  const badge = toolName === 'powershell' ? 'PowerShell' : toolName === 'ssh_exec' ? 'SSH' : 'Shell';
  left.append(el(doc, 'span', 'td-badge', badge));
  if (args.serverId) left.append(el(doc, 'span', 'td-meta-pill', `服务器 ${args.serverId}`));
  if (args.cwd) left.append(el(doc, 'span', 'td-meta-pill', args.cwd));
  if (args.timeout != null) left.append(el(doc, 'span', 'td-meta-pill', `超时 ${args.timeout}s`));
  const right = el(doc, 'div', 'td-head-right');
  if (command) {
    const copyBtn = makeActionBtn(doc, '复制', '复制完整命令');
    wireCopyButton(copyBtn, () => command);
    right.append(copyBtn);
  }
  head.append(left, right);
  input.append(head);
  if (command) {
    input.append(el(doc, 'pre', 'td-cmd', command));
  } else {
    const rest = renderKeyValueArgs(doc, args);
    if (rest) input.append(rest);
  }
}

function renderReadInput(doc, input, args = {}, onOpenFile) {
  input.replaceChildren();
  const filePath = String(args.path || args.file || '');
  const head = el(doc, 'div', 'td-head');
  const left = el(doc, 'div', 'td-head-left');
  left.append(el(doc, 'span', 'td-path', filePath || '读取文件'));
  if (args.offset != null || args.limit != null) {
    const start = Number(args.offset) || 1;
    const range = args.limit != null ? `第 ${start}–${start + Number(args.limit) - 1} 行` : `从第 ${start} 行起`;
    left.append(el(doc, 'span', 'td-meta-pill', range));
  }
  const right = el(doc, 'div', 'td-head-right');
  if (filePath && typeof onOpenFile === 'function') {
    const openBtn = makeActionBtn(doc, '打开', '在预览区打开文件');
    openBtn.addEventListener('click', (e) => { e.stopPropagation(); onOpenFile(filePath); });
    right.append(openBtn);
  }
  head.append(left, right);
  input.append(head);
}

// Restoring a long conversation should not request or decode every photo.
// Observe the actual card, including when it is inside a collapsed group.
const pendingImages = new WeakMap();
let imageObserver;
function renderReadImage(card, st, image) {
  const doc = card.ownerDocument;
  const { input, out, args } = st;
  const path = String(args.path || args.file || '图片');
  const name = path.split(/[\\/]/).pop();
  const button = makeActionBtn(doc, '', '点击放大');
  button.className = 'td-read-image';
  const picture = doc.createElement('img');
  picture.alt = name;
  picture.decoding = 'async';
  const open = () => image.open(picture.src, name);
  button.addEventListener('click', open);
  out.textContent = '正在加载图片…';
  card.classList.add('has-read-image');
  pendingImages.set(card, async () => {
    try {
      const src = await image.load();
      if (!src || !card.isConnected) throw Error('Missing image');
      picture.src = src;
      await picture.decode();
      if (!card.isConnected) return;
      const thumb = picture.cloneNode();
      thumb.className = 'tool-image-thumb';
      thumb.alt = '';
      card.querySelector('.tool-file-target > .f-ic')?.replaceWith(thumb);
      button.append(picture);
      out.replaceChildren(button);
      const head = el(doc, 'div', 'td-head');
      const info = el(doc, 'span', 'td-path', `${picture.naturalWidth} × ${picture.naturalHeight} 像素`);
      info.title = path;
      const openBtn = makeActionBtn(doc, '打开', '放大查看图片');
      openBtn.addEventListener('click', open);
      head.append(info, openBtn);
      input.replaceChildren(head);
    } catch {
      out.textContent = '图片暂时无法预览，可尝试打开原文件。';
    }
  });
  imageObserver ||= new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      imageObserver.unobserve(target);
      const load = pendingImages.get(target);
      pendingImages.delete(target);
      void load?.();
    }
  });
  imageObserver.observe(card);
}

function renderSearchInput(doc, input, toolName, args = {}) {
  input.replaceChildren();
  const kv = renderKeyValueArgs(doc, args);
  if (kv) {
    input.append(kv);
  } else {
    const head = el(doc, 'div', 'td-head');
    head.append(el(doc, 'span', 'td-meta-pill', toolName === 'ls' ? '当前目录' : toolName));
    input.append(head);
  }
}

function renderGenericInput(doc, input, args = {}) {
  input.replaceChildren();
  const kv = renderKeyValueArgs(doc, args);
  if (kv) {
    input.append(kv);
  } else {
    input.append(el(doc, 'div', 'td-empty-inline', '无附加参数'));
  }
}

/**
 * @param {Document} doc
 * @param {HTMLElement} input
 * @param {{ filePath: string, modeLabel: string, statsText?: string, extraPills?: string[],
 *   tabs?: {id: string, label: string}[], activeTab?: string, onTab?: (tabId: string) => void,
 *   getCopyText?: () => string, onOpenFile?: OpenToolFile }} options
 */
function renderFileHeader(doc, input, { filePath, modeLabel, statsText, extraPills = [], tabs = [], activeTab, onTab, getCopyText, onOpenFile }) {
  input.replaceChildren();
  const head = el(doc, 'div', 'td-head is-file-head');
  const left = el(doc, 'div', 'td-head-left');
  if (filePath) left.append(el(doc, 'span', 'td-path', filePath));
  if (modeLabel) left.append(el(doc, 'span', 'td-badge', modeLabel));
  if (statsText) left.append(el(doc, 'span', 'td-meta-pill', statsText));
  for (const pill of extraPills) {
    if (pill) left.append(el(doc, 'span', 'td-meta-pill', pill));
  }

  const right = el(doc, 'div', 'td-head-right');
  if (tabs.length > 1) {
    const seg = el(doc, 'div', 'td-tabs');
    seg.setAttribute('role', 'tablist');
    for (const tab of tabs) {
      const btn = el(doc, 'button', 'td-tab' + (tab.id === activeTab ? ' active' : ''), tab.label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(tab.id === activeTab));
      btn.dataset.tab = tab.id;
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        onTab(tab.id);
      });
      seg.append(btn);
    }
    right.append(seg);
  }
  if (typeof getCopyText === 'function') {
    const copyBtn = makeActionBtn(doc, '复制', '复制当前视图内容');
    wireCopyButton(copyBtn, getCopyText);
    right.append(copyBtn);
  }
  if (filePath && typeof onOpenFile === 'function') {
    const openBtn = makeActionBtn(doc, '打开', '在预览区打开此文件');
    openBtn.addEventListener('click', (event) => { event.stopPropagation(); onOpenFile(filePath); });
    right.append(openBtn);
  }
  head.append(left, right);
  input.append(head);
}

function renderInputSection(card) {
  const st = stateMap.get(card);
  if (!st) return;
  const doc = card.ownerDocument;
  const { input, toolName, args, onOpenFile } = st;
  if (toolName === 'edit') {
    const edits = normalizeEdits(args);
    const filePath = String(args?.path || '');
    const extraPills = edits.length > 1 ? [`${edits.length} 处修改`] : [];
    renderFileHeader(doc, input, {
      filePath,
      modeLabel: '编辑',
      extraPills,
      onOpenFile,
    });
    if (!st.settled && edits.length) {
      const preview = buildRowsFromEdits(edits);
      input.append(renderCodeRows(doc, preview.rows));
    }
    return;
  }
  if (toolName === 'write') {
    const filePath = String(args?.path || '');
    const content = typeof args?.content === 'string' ? args.content : '';
    const lineCount = content ? splitLines(content).length : 0;
    renderFileHeader(doc, input, {
      filePath,
      modeLabel: '写入',
      statsText: lineCount ? `${lineCount} 行` : '',
      getCopyText: content ? () => content : null,
      onOpenFile,
    });
    if (!st.settled && content) {
      input.append(renderFullFileView(doc, content));
    }
    return;
  }
  if (SHELL_TOOLS.has(toolName)) {
    renderShellInput(doc, input, toolName, args);
    return;
  }
  if (toolName === 'read') {
    renderReadInput(doc, input, args, onOpenFile);
    return;
  }
  if (SEARCH_TOOLS.has(toolName)) {
    renderSearchInput(doc, input, toolName, args);
    return;
  }
  renderGenericInput(doc, input, args);
}

export function setToolDetailsOpen(card, open) {
  const out = card.querySelector('.tool-out');
  const line = card.querySelector('.tool-line');
  const body = card.querySelector('.tool-details');
  const previous = motions.get(card);
  if (line.getAttribute('aria-expanded') === String(open)) return;
  const height = body?.hidden ? 0 : body?.getBoundingClientRect().height || 0;
  const opacity = body?.hidden ? 0 : body ? Number(getComputedStyle(body).opacity) : 1;
  previous?.cancel();
  line.setAttribute('aria-expanded', String(open));
  const settle = () => {
    out.hidden = !open;
    if (body) body.hidden = !open;
    if (open) {
      const st = stateMap.get(card);
      st?.scrollToFirstChange?.();
    }
  };
  if (!body || !card.isConnected || card.ownerDocument.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    motions.delete(card); settle(); return;
  }
  body.hidden = false;
  out.hidden = false;
  const expandedHeight = body.getBoundingClientRect().height;
  const motion = body.animate([
    { height: `${height}px`, opacity },
    { height: `${open ? expandedHeight : 0}px`, opacity: open ? 1 : 0 },
  ], { duration: 200, easing: 'cubic-bezier(.22,.68,0,1)', fill: 'both' });
  motions.set(card, motion);
  motion.finished.catch(() => {}).finally(() => {
    if (motions.get(card) !== motion) return;
    settle(); motion.cancel(); motions.delete(card);
  });
}

/** @param {HTMLElement} card @param {Record<string, unknown>} args @param {ToolOptions} [options] */
export function wireToolDetails(card, args, options = {}) {
  /** @type {HTMLElement} */
  const line = card.querySelector('.tool-line');
  /** @type {HTMLElement} */
  const out = card.querySelector('.tool-out');
  const toolName = options.toolName || line?.getAttribute('title') || '';
  const input = card.ownerDocument.createElement('div');
  input.className = 'tool-input';
  const body = card.ownerDocument.createElement('div');
  body.className = 'tool-details'; body.hidden = true;
  out.before(body); body.append(input, out);
  out.textContent = '正在执行，等待工具返回结果…';
  stateMap.set(card, {
    input,
    out,
    body,
    toolName,
    args: args ?? {},
    onOpenFile: options.onOpenFile || null,
    settled: false,
    scrollToFirstChange: null,
  });
  renderInputSection(card);
  line.setAttribute('role', 'button');
  line.tabIndex = 0;
  line.setAttribute('aria-expanded', 'false');
  const toggle = () => setToolDetailsOpen(card, line.getAttribute('aria-expanded') !== 'true');
  line.addEventListener('click', toggle);
  line.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
  });
}

/** @param {HTMLElement} card @param {Record<string, unknown>} args @param {ToolOptions} [options] */
export function updateToolDetailsArgs(card, args, options = {}) {
  const st = stateMap.get(card);
  if (!st) return;
  st.args = args ?? {};
  if (options.toolName) st.toolName = options.toolName;
  if (options.onOpenFile) st.onOpenFile = options.onOpenFile;
  if (!st.settled) renderInputSection(card);
}

/**
 * @param {HTMLElement} card
 * @param {ToolView} st
 * @param {{ text: string, details: ToolDetails | null, isError: boolean }} result
 */
function renderRichFileToolResult(card, st, { text, details, isError }) {
  const doc = card.ownerDocument;
  const { input, out, toolName, args, onOpenFile } = st;
  const filePath = String(args?.path || details?.fileSnapshot?.path || '');
  const edits = toolName === 'edit' ? normalizeEdits(args) : [];
  const snap = details?.fileSnapshot && typeof details.fileSnapshot === 'object' ? details.fileSnapshot : null;
  const rawDiff = details?.diff || details?.patch || '';
  const isWriteOverwrite = toolName === 'write' && snap?.existed === true;
  const isNewWrite = toolName === 'write' && !isWriteOverwrite;

  if (isError) {
    renderFileHeader(doc, input, {
      filePath,
      modeLabel: toolName === 'edit' ? '编辑失败' : '写入失败',
      extraPills: edits.length > 1 ? [`${edits.length} 处修改`] : [],
      onOpenFile,
    });
    if (toolName === 'edit' && edits.length) {
      input.append(renderCodeRows(doc, buildRowsFromEdits(edits).rows));
    } else if (toolName === 'write' && typeof args?.content === 'string' && args.content) {
      input.append(renderFullFileView(doc, args.content));
    }
    out.classList.remove('is-rich-code');
    out.textContent = text ? truncText(text) : '（无输出）';
    return;
  }

  const parsedDiff = rawDiff ? parseDiffLines(rawDiff) : (edits.length ? buildRowsFromEdits(edits) : null);
  const beforeContent = typeof snap?.before === 'string' ? snap.before : null;
  const afterContent = typeof snap?.after === 'string'
    ? snap.after
    : (toolName === 'write' && typeof args?.content === 'string' ? args.content : null);

  const tabs = [];
  if (toolName === 'edit' || isWriteOverwrite) {
    tabs.push({ id: 'diff', label: '差异' });
    tabs.push({ id: 'before', label: '原文件' });
    tabs.push({ id: 'after', label: '改动后' });
  } else {
    tabs.push({ id: 'after', label: '写入内容' });
  }

  let activeTab = tabs[0].id;

  const extraPills = [];
  if (toolName === 'edit' && edits.length > 1) extraPills.push(`${edits.length} 处修改`);
  if (details?.firstChangedLine) extraPills.push(`第 ${details.firstChangedLine} 行起`);
  if (isNewWrite && afterContent != null) extraPills.push(`新建 · 共 ${splitLines(afterContent).length} 行`);
  if (isWriteOverwrite && beforeContent === afterContent) extraPills.push('内容无变化');
  if (snap?.truncated) extraPills.push(`完整文件超过 ${formatByteSize(128 * 1024)}`);

  const statsText = '';

  const getCopyText = () => {
    if (activeTab === 'diff') return rawDiff || edits.map(e => `- ${e.oldText}\n+ ${e.newText}`).join('\n\n');
    if (activeTab === 'before') return beforeContent ?? edits.map(e => e.oldText).join('\n\n');
    return afterContent ?? edits.map(e => e.newText).join('\n\n');
  };

  const scrollToFirstChange = () => {
    /** @type {HTMLElement | null} */
    const hit = out.querySelector('.td-row.is-changed, .td-row.is-add, .td-row.is-del');
    if (!hit) return;
    const top = hit.offsetTop - 48;
    if (top > 0) out.scrollTop = top;
  };
  st.scrollToFirstChange = scrollToFirstChange;

  const paintActiveTab = () => {
    /** @type {NodeListOf<HTMLButtonElement>} */
    const buttons = input.querySelectorAll('.td-tab');
    for (const btn of buttons) {
      const on = btn.dataset.tab === activeTab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    out.classList.add('is-rich-code');
    out.replaceChildren();
    if (activeTab === 'diff') {
      if (parsedDiff?.rows.length) {
        out.append(renderCodeRows(doc, parsedDiff.rows));
      } else {
        out.append(el(doc, 'div', 'td-empty', text || '文件内容无变化'));
      }
      out.scrollTop = 0;
    } else if (activeTab === 'before') {
      if (beforeContent !== null) {
        const notice = snap?.beforeLines != null
          ? `原文件 · 共 ${snap.beforeLines} 行${parsedDiff?.deletedLines.size ? `（已高亮 ${parsedDiff.deletedLines.size} 行变动）` : ''}`
          : '';
        out.append(renderFullFileView(doc, beforeContent, {
          highlightLines: parsedDiff?.deletedLines,
          highlightKind: 'del',
          notice,
        }));
        requestAnimationFrame(scrollToFirstChange);
      } else if (edits.length) {
        const reason = snap?.truncated
          ? `原文件体积较大（${formatByteSize(snap.beforeSize)}），仅展示改动前片段`
          : '早期会话未保存完整快照，仅展示本次替换前的原文片段';
        out.append(renderEditBlocksFallback(doc, edits, 'before', reason));
      } else {
        out.append(el(doc, 'div', 'td-empty', '无原文件快照'));
      }
    } else {
      if (afterContent !== null) {
        const total = splitLines(afterContent).length;
        const notice = isNewWrite
          ? ''
          : `改动后文件 · 共 ${total} 行${parsedDiff?.addedLines.size ? `（已高亮 ${parsedDiff.addedLines.size} 行变动）` : ''}`;
        out.append(renderFullFileView(doc, afterContent, {
          highlightLines: isNewWrite ? null : parsedDiff?.addedLines,
          highlightKind: 'add',
          notice,
        }));
        if (!isNewWrite) requestAnimationFrame(scrollToFirstChange);
        else out.scrollTop = 0;
      } else if (edits.length) {
        const reason = snap?.truncated
          ? `改动后文件体积较大（${formatByteSize(snap.afterSize)}），仅展示改动后片段；可点击右上角「打开」查看完整文件`
          : '早期会话未保存完整快照，仅展示本次替换后的片段；可点击右上角「打开」查看当前文件';
        out.append(renderEditBlocksFallback(doc, edits, 'after', reason));
      } else {
        out.append(el(doc, 'div', 'td-empty', text || '（无输出）'));
      }
    }
  };

  renderFileHeader(doc, input, {
    filePath,
    modeLabel: isWriteOverwrite ? '覆写' : '',
    statsText,
    extraPills,
    tabs,
    activeTab,
    onTab: (tabId) => {
      if (activeTab === tabId) return;
      activeTab = tabId;
      paintActiveTab();
    },
    getCopyText,
    onOpenFile,
  });

  paintActiveTab();
}

/**
 * @param {HTMLElement} card
 * @param {ToolOptions & { args?: Record<string, unknown>, text?: string, details?: ToolDetails | null, isError?: boolean,
 *   readImage?: {load: () => Promise<string>, open: (src: string, name: string) => void} }} [options]
 */
export function renderToolResult(card, { toolName, args, text = '', details = null, isError = false, onOpenFile, readImage } = {}) {
  const st = stateMap.get(card);
  const out = st?.out || card.querySelector('.tool-out');
  if (!out) return;
  if (st) {
    st.settled = true;
    if (toolName) st.toolName = toolName;
    if (args) st.args = args;
    if (onOpenFile) st.onOpenFile = onOpenFile;
  }
  const effectiveTool = st?.toolName || toolName || '';
  if (st && effectiveTool === 'read' && !isError && readImage) {
    renderReadImage(card, st, readImage);
    return;
  }
  if (st && (effectiveTool === 'edit' || effectiveTool === 'write')) {
    renderRichFileToolResult(card, st, { text, details, isError });
    return;
  }

  out.classList.remove('is-rich-code');
  const diff = details?.diff || details?.patch;
  if (diff) {
    const parsed = parseDiffLines(diff);
    out.classList.add('is-rich-code');
    out.replaceChildren(renderCodeRows(card.ownerDocument, parsed.rows));
    return;
  }
  const pretty = !SHELL_TOOLS.has(effectiveTool) && effectiveTool !== 'read' && !SEARCH_TOOLS.has(effectiveTool)
    ? formatPrettyJsonIfPossible(text)
    : null;
  const displayText = pretty || text;
  out.textContent = displayText ? truncText(displayText) : (isError ? '（无输出）' : '（完成）');
}
