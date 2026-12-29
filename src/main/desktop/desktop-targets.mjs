import { randomInt } from 'node:crypto';

const MAX_TARGETS = 512;
const MAX_AGE_MS = 30_000;
const clickable = new Set([
  'Button', 'SplitButton', 'CheckBox', 'RadioButton', 'Edit', 'ComboBox', 'Hyperlink',
  'ListItem', 'MenuItem', 'TabItem', 'TreeItem', 'DataItem',
]);

function validWindow(win, rect) {
  return Number.isSafeInteger(win?.hwnd) && win.hwnd > 0 &&
    Number.isSafeInteger(win.processId) && win.processId > 0 &&
    typeof win.className === 'string' && win.className.length > 0 && win.className.length <= 256 &&
    rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
    rect.width > 0 && rect.height > 0 && rect.x >= -2147483648 && rect.y >= -2147483648 &&
    rect.x + rect.width <= 2147483648 && rect.y + rect.height <= 2147483648;
}

// UI Automation reports physical screen coordinates, including negative monitor origins.
// Never clamp an inaccessible control to a different pixel at the window edge.
function center(node, rect) {
  if (!clickable.has(node.type) && node.isInvokable !== true && node.isSelectable !== true) return;
  const { x, y, width, height } = node;
  if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1 ||
      x < -2147483648 || y < -2147483648 || x + width > 2147483648 || y + height > 2147483648) return;
  const cx = Math.floor(x + width / 2), cy = Math.floor(y + height / 2);
  if (cx < x || cy < y || cx < rect.x || cy < rect.y ||
      cx >= rect.x + rect.width || cy >= rect.y + rect.height) return;
  return { x: cx, y: cy };
}

function excluded(node) {
  return node.isOffscreen || node.isVisible === false || node.isEnabled === false || node.isDisabled ||
    node.isPassword || node.isProtected || node.isSensitive || node.isSecret || node.inputType === 'password' ||
    node.type === 'Password' || node.className === 'PasswordBox' ||
    (node.type === 'Edit' && [node.name, node.automationId].some(hint =>
      typeof hint === 'string' && /password|passcode|api[-_ ]?key|secret|验证码|口令|密码|密钥/i.test(hint)));
}

// Keep only the latest inspection. References are not selectors and are never
// rebound by ordinal when the list changes. Seed once to avoid reusing short
// references from conversation history after an application restart.
export function createTargetCache({ now = () => performance.now() } = {}) {
  let serial = randomInt(36 ** 5, 36 ** 6);
  let snapshot;
  const points = new Map();

  function clear() {
    snapshot = undefined;
    points.clear();
  }

  function store(win, rect, tree) {
    clear();
    if (!Array.isArray(tree?.windows)) return { ...tree };
    const time = now();
    const target = validWindow(win, rect) && Number.isFinite(time)
      ? tree.windows.find(entry => entry?.hwnd === win.hwnd) : undefined;
    const matches = target && (target.processId == null || target.processId === win.processId) &&
      (target.className == null || target.className === win.className);

    // Copy the tree without mutating the provider response. Iterate instead of
    // recursing through arbitrary nested controls. Strip stale refs on replay.
    const windows = tree.windows.map(entry => {
      if (!Array.isArray(entry?.elements)) return entry;
      const elements = [];
      const active = matches && entry === target && !excluded(entry);
      const pending = [{ input: entry.elements, output: elements, active, index: 0 }];
      const ancestors = new Set([entry.elements]);
      while (pending.length) {
        const branch = pending.at(-1);
        if (branch.index === branch.input.length) {
          ancestors.delete(branch.input);
          pending.pop();
          continue;
        }
        const node = branch.input[branch.index++];
        if (!node || typeof node !== 'object' || Array.isArray(node)) { branch.output.push(node); continue; }
        const copy = { ...node };
        delete copy.ref;
        branch.output.push(copy);
        const enabled = branch.active && !excluded(node);
        if (enabled && points.size < MAX_TARGETS) {
          const point = center(node, rect);
          if (point) {
            copy.ref = 't' + (++serial).toString(36);
            points.set(copy.ref, point);
          }
        }
        if (Array.isArray(node.children)) {
          copy.children = [];
          if (node.children.length && !ancestors.has(node.children)) {
            ancestors.add(node.children);
            pending.push({ input: node.children, output: copy.children, active: enabled, index: 0 });
          }
        }
      }
      return { ...entry, elements };
    });
    // Whitelist primitive identity and geometry fields. Never retain the
    // inspection tree, window title, selectors, field values or labels.
    if (points.size) snapshot = {
      time, hwnd: win.hwnd, processId: win.processId, className: win.className,
      x: rect.x, y: rect.y, width: rect.width, height: rect.height,
    };
    return { ...tree, windows };
  }

  function resolve(win, rect, ref) {
    const age = snapshot && now() - snapshot.time;
    if (!snapshot || !Number.isFinite(age) || age < 0 || age >= MAX_AGE_MS ||
        win?.hwnd !== snapshot.hwnd || win.processId !== snapshot.processId || win.className !== snapshot.className ||
        rect?.x !== snapshot.x || rect.y !== snapshot.y || rect.width !== snapshot.width || rect.height !== snapshot.height) {
      clear();
    }
    const point = typeof ref === 'string' && ref.length <= 16 && points.get(ref);
    if (!point) throw Error('控件引用已失效，请重新 inspect');
    return { ...point };
  }

  return { store, resolve, clear };
}
