// Public task summaries only. Never derive the label from a transcript,
// window title, selector, file name, entered value or model reasoning.
/** @type {Record<string,string>} */
const labels = {
  open: '打开应用', list: '查找可用窗口', authorize: '确认目标窗口', inspect: '查看窗口控件',
  focus: '切换到目标窗口', window: '调整窗口布局', screenshot: '查看当前画面',
  click: '点击目标位置', double_click: '双击目标位置', right_click: '打开右键菜单',
  hover: '悬停查看提示', long_press: '按住目标位置', scroll: '滚动查看内容', drag: '拖动到目标位置',
  draw: '绘制图形', batch: '连续操作', key: '使用键盘操作', type: '输入文字', fill: '填写输入框',
  invoke: '操作窗口控件', revoke: '结束桌面操作',
};
/** @type {Record<string,string>} */
const apps = { paint: '画图', notepad: '记事本', calculator: '计算器' };

/**
 * @typedef {{ action?:string, app?:string, activity?:string, text?:string, verifyText?:string, selector?:string, waitFor?:string }} Action
 * @param {Action & { steps?:Action[] }} args
 * @param {Action} [step]
 */
export function desktopActivity(args, step) {
  const action = step?.action ?? args.action ?? '';
  const app = args.app ?? '';
  const activity = step?.activity || args.activity;
  const label = typeof activity === 'string' && activity.length <= 64 ? activity.trim() : '';
  const steps = Array.isArray(args.steps) ? args.steps.slice(0, 12) : [];
  const containsValue = [args, ...steps].some(item =>
    [item?.text, item?.selector, item?.verifyText, item?.waitFor].some(value =>
      typeof value === 'string' && value.trim() && label.toLowerCase().includes(value.trim().toLowerCase())));
  if (label && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029<>@\\/]|[a-z0-9_=-]{20,}|\d{5,}/iu.test(label) &&
      !containsValue &&
      !/口令|验证码|密码|密钥|password|token|secret|api[-_ ]?key/i.test(label)) {
    return Array.from(label).slice(0, 32).join('');
  }
  if (action === 'open' && Object.hasOwn(apps, app)) return '打开' + apps[app];
  return Object.hasOwn(labels, action) ? labels[action] : '操作当前窗口';
}
