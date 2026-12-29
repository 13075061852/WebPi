// A provider response may describe several windows. Only the requested window
// can provide evidence or controls, including during fallback.
function windowRoot(tree, win) {
  const item = tree?.windows?.find(row => row?.hwnd === win.hwnd);
  if (!visible(item) || (item.processId != null && item.processId !== win.processId) ||
      (item.className != null && item.className !== win.className)) return;
  return item;
}

function visible(node) {
  return node && !node.isOffscreen && node.isVisible !== false && !node.isPassword && !node.isProtected &&
    !node.isSensitive && !node.isSecret && node.type !== 'Password' && node.className?.toLowerCase() !== 'passwordbox' &&
    node.inputType !== 'password' && !((node.type === 'Edit' || node.isEditable || node.value != null) &&
      [node.name, node.automationId].some(field =>
      typeof field === 'string' && /password|passcode|apikey|secret|验证码|口令|密码|密钥/i.test(field.replace(/[-_ ]/g, ''))));
}

// Apply the same visibility rules to the full UIA response. Never expose other windows or descendants of a private container.
export function inspectFull(tree, win) {
  const root = windowRoot(tree, win);
  if (!Array.isArray(root?.elements)) throw Error('目标窗口观察结果无效，请重新观察');
  let count = 0;
  const project = (nodes, depth) => {
    if (depth > 31 || !Array.isArray(nodes)) throw Error('控件层级无效，请降低观察层级');
    return nodes.filter(visible).map(node => {
      if (++count > 4096) throw Error('可见控件过多，请降低观察层级');
      return node.children ? { ...node, children: project(node.children, depth + 1) } : node;
    });
  };
  const elements = project(root.elements, 0);
  return { ...tree, windows: [{ ...root, elements, elementCount: count }] };
}

function containsText(elements, expected, exact = false) {
  return elements?.some(el => visible(el) && ([el.name, el.value].some(text =>
    typeof text === 'string' && (exact ? text.trim() === expected : text.includes(expected))) ||
    containsText(el.children, expected, exact))) ?? false;
}

export function matchesWindowText(tree, win, expected) {
  const root = windowRoot(tree, win);
  // A handoff may only use a real negative observation as its baseline.
  if (!Array.isArray(root?.elements)) throw Error('目标窗口观察结果无效，请重新观察');
  return containsText(root.elements, expected, true);
}

// Filter full results to the same public fields as the read-only UIA
// helper. In particular, no value, selector, raw provider ID or stale ref
// may escape a fallback. Never turn a truncated tree into click targets.
function projectBasic(nodes, depth, budget) {
  if (!Array.isArray(nodes) || !depth) return [];
  const result = [];
  for (const node of nodes) {
    if (--budget.nodes < 0) throw Error('可见控件过多，请降低观察层级');
    if (!visible(node)) continue;
    const { type, name, x, y, width, height } = node;
    result.push({
      type: typeof type === 'string' ? type : 'Custom', name: typeof name === 'string' ? name : '',
      x, y, width, height, isEnabled: !node.isDisabled && node.isEnabled !== false,
      children: projectBasic(node.children, depth - 1, budget),
    });
  }
  return result;
}

export async function inspectBasic(win, depth, engine, signal, fallback) {
  let elements = await engine?.inspect?.(win, depth, signal);
  signal.throwIfAborted();
  let disabled = false;
  if (elements === undefined) {
    const root = windowRoot(await fallback(), win);
    if (!Array.isArray(root?.elements)) throw Error('目标窗口观察结果无效，请重新观察');
    disabled = root.isDisabled || root.isEnabled === false;
    elements = projectBasic(root.elements, depth, { nodes: 4096 });
  }
  const { hwnd, processId, className } = win;
  return { windows: [{ hwnd, processId, className, ...(disabled && { isEnabled: false }), elements }] };
}

// Use one provider on both sides of a drag. A mismatch between the compact and
// full control views is not evidence that a drop succeeded.
export function createDropProbe({ win, text, depth, engine, signal, guard, inspect }) {
  let provider;
  return async () => {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
    guard();
    if (provider !== 'full') {
      const found = await engine?.verifyText?.(win, text, depth, timeout);
      guard();
      timeout.throwIfAborted();
      if (typeof found === 'boolean') {
        provider = 'compact';
        return found;
      }
      if (provider === 'compact') return null;
    }
    provider = 'full';
    try {
      const nodes = windowRoot(await inspect(timeout), win)?.elements;
      return nodes?.length ? containsText(nodes, text) : null;
    } catch {
      return null;
    } finally {
      guard();
    }
  };
}
