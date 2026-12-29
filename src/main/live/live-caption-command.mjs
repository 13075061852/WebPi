// Only match complete requests about the call's own caption window. In
// particular, "把浏览器放到任务栏" and "给视频的字幕加大一点" stay with Pi.
const subject = /(?:把|将|让|给)?(?:这|那|当前的?)?(?:个|条|块)?(?:星环的?)?(?:桌面|后台|实时|语音|通话|悬浮|浮动)?(?:字幕(?:悬浮窗|窗口|窗|条|框|栏)?|对话(?:窗口|框|窗|条)?|聊天框|悬浮窗(?:口)?|浮窗)的?/u;
const pronoun = /(?:把|将|让|给)?(?:它|他|她|这个|這個)/u;
const places = {
  左上: 'top-left', 左下: 'bottom-left', 右上: 'top-right', 右下: 'bottom-right',
  顶: 'top', 上: 'top', 顶端: 'top', 上端: 'top', 顶上: 'top',
  底: 'bottom', 下: 'bottom', 底端: 'bottom', 下端: 'bottom', 底下: 'bottom',
  左: 'left', 右: 'right', 中: 'center', 中央: 'center', 中间: 'center', 居中: 'center',
};

function number(text) {
  const digits = '零一二三四五六七八九';
  let value = 0, digit = 0;
  for (const char of text.replaceAll('两', '二').replaceAll('〇', '零')) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[char];
    if (unit) {
      value += (digit || 1) * unit;
      digit = 0;
    } else digit = digit * 10 + digits.indexOf(char);
  }
  return value + digit;
}

// Pinning keeps the conversation visible in a free taskbar slot. Only
// explicit hide/minimize requests should collapse it to a taskbar icon.
function placement(body, direct) {
  if (/^(?:取消(?:在?任务栏上?的?)?固定|取消固定(?:在|到|至)任务栏|移出任务栏|退出任务栏模式)$/u.test(body)) {
    return { action: 'restore' };
  }
  if (/^(?:最小化|隐藏|收起(?:来)?)(?:(?:到|至|进|在)任务栏(?:里|中|上|里面|上面)?)?$/u.test(body) ||
      /^(?:收|缩小?)(?:到|至|进|入)任务栏(?:里|中|上|里面|上面)?$/u.test(body)) return { action: 'minimize' };
  const target = body.replace(/^(?:移动|挪动|放置|调整|定位|放|挪|移|调|拖|摆|靠|贴|停靠|停|固定(?:显示)?|钉|切换|换|显示)(?:回|到|至|进|在|去|入|于)?/u, '');
  const slot = /^(?:系统|底部|Windows)?任务栏(?:里|中|上|里面|上面)?(?:的?(?:靠|最)?([左右])(?:边|侧|面|端)?)?(?:的?空白(?:区域|区|处|位置)?)?(?:显示)?$/iu.exec(target);
  if (slot?.[1]) return { action: 'taskbar', side: slot[1] === '左' ? 'left' : 'right' };
  if (!direct && target === body) return;
  if (slot) return { action: 'taskbar' };
  const where = target.replace(/^(?:屏幕|桌面|显示器)?的?(?:最|正)?/u, '');
  const key = where.replace(/(?:角|边|部|方|面|侧)?(?:中间|居中|中央)?$/u, '');
  const position = places[key || where];
  if (typeof position === 'string') return { action: 'place', position };
}

function parse(text, visible, recent) {
  let body = text.replace(/^(?:麻烦你?|请你?|能不能|可以|帮我|给我|你帮我|帮忙|再)+/u, '')
    .replace(/(?:好不好|可以吗|好吗|吧|嘛|呀|啊|呗|谢谢|吗)$/u, '');
  const named = subject.test(body);
  if (!named && !visible && !recent) return;
  const direct = named || recent;
  body = body.replace(named ? subject : pronoun, '').replace(/^(?:给我|帮我|再|稍微|稍稍)+/u, '');
  if (direct && /^(?:恢复|还原|重置|回到|调回|改回)(?:到|成|为)?(?:默认|初始|原始|原来)?的?(?:设置|布局|位置和大小|大小和位置|大小|位置|尺寸|状态)?$/u.test(body)) {
    return { action: /^(?:恢复|还原)$/.test(body) ? 'restore' : 'reset' };
  }
  const restore = body.replace(/^从任务栏(?:里面|上面|里|中|上)?/u, '');
  if (restore !== body && restore === '移除') return { action: 'restore' };
  if ((direct || restore !== body) && /^(?:还原|恢复|显示|展开|打开|取消固定|移回桌面|放回桌面|(?:调|拿|拉|移|放|叫|弹)出)(?:来|一下)?$/u.test(restore)) {
    return { action: 'restore' };
  }

  if (direct) body = body.replace(/^位置/u, '');
  const place = placement(body, direct);
  if (place) return place;
  body = body.replace(/(?:个?像素|px)/giu, '').replace('百分之', '%');
  body = body.replace(/[零〇一二两三四五六七八九十百千]{1,8}/gu,
    (word, offset) => word === '一' && /[下点些]/u.test(body[offset + 1]) ? word : String(number(word)));
  const nudge = /^(?:往|向|朝)?([上下左右])(?:边|面|方)?(?:移动|挪动|挪|移|调|走)?(一点[点儿]?|点儿?|一些|一下|\d{1,4})?$/u.exec(body);
  if (nudge && (direct || /挪|移|往|向|朝/u.test(body))) {
    const amount = Number(nudge[2]) || 48;
    const direction = nudge[1];
    return { action: 'move', x: direction === '右' ? amount : direction === '左' ? -amount : 0,
      y: direction === '下' ? amount : direction === '上' ? -amount : 0 };
  }
  if (direct) {
    const dimensions = body.replace(/^(?:尺寸|大小)?(?:调整|设置|改|变|调|设)?(?:到|成|为)?/u, '');
    const both = /^宽?(\d{2,4})(?:乘以?|[x×*]|高)高?(\d{2,4})$/iu.exec(dimensions);
    if (both) return { action: 'size', width: Number(both[1]), height: Number(both[2]) };
    const one = /^(宽|高)度?(?:调整|设置|改|调|设)?(?:到|成|为)?(\d{2,4})$/u.exec(dimensions);
    if (one) return { action: 'size', [one[1] === '宽' ? 'width' : 'height']: Number(one[2]) };
    body = body.replace(/(?:字体|字号|文字|大小)再?/u, '');
  }
  const percent = /^(?:放|缩|调|加|增)?([大小])(?:%(\d{1,3})|(\d{1,3})%)$/u.exec(body);
  if (percent) {
    const change = Number(percent[2] || percent[3]) / 100;
    const factor = percent[1] === '大' ? 1 + change : 1 - change;
    if (change && factor > 0 && factor <= 3) return { action: 'scale', factor };
  }
  const change = /^(?:放|缩|调|变|加|拉|增|改|弄|调整)?([大小宽窄高矮低])(?:一点[点儿]?|点儿?|一些|一下|些|\d{1,4})?$/u.exec(body);
  if (!change || (!direct && !/^(?:放大|缩小|调[大小宽窄]|拉[宽窄])/u.test(body))) return;
  const kind = change[1];
  if (kind === '大' || kind === '小') return { action: 'scale', factor: kind === '大' ? 1.2 : 1 / 1.2 };
  const amount = Number(/\d+$/.exec(body)?.[0]);
  return { action: 'resize', width: kind === '宽' ? amount || 80 : kind === '窄' ? -(amount || 80) : 0,
    height: kind === '高' ? amount || 28 : /矮|低/u.test(kind) ? -(amount || 28) : 0 };
}

export function captionCommand(raw, visible = false, recent = false) {
  if (!raw || raw.length > 100) return;
  const text = raw.normalize('NFKC').replace(/[\s，。！？,.!?、]/gu, '').replace(/^星环/u, '');
  // A correction made during the ASR merge window supersedes the first
  // request. A correction to another type of task is never ours to consume.
  const correction = /^(.+?)(?:不对|改成|改为|还是|(?=算了|先别动|不用了|不要动))(.+)$/u.exec(text);
  const initial = correction && parse(correction[1], visible, recent);
  if (initial) {
    if (/^(?:算了|先别动|别动|不用了|不要动|别动了)$/u.test(correction[2])) return { action: 'cancel' };
    if (initial.action === 'taskbar' && /^[左右](?:边|侧|面|端)?$/u.test(correction[2])) {
      return placement('任务栏' + correction[2], true);
    }
    return parse(correction[2], visible, true);
  }
  return parse(text, visible, recent);
}

const replies = {
  zh: {
    adjust: '字幕已调整。', taskbar: '字幕已固定到任务栏。', minimize: '字幕已最小化。', restore: '字幕已恢复。', reset: '字幕已重置。',
    unavailable: '无法调整，请先打开字幕。', noSlot: '任务栏没有足够的空位。',
  },
  yue: {
    adjust: '字幕調好喇。', taskbar: '字幕已固定喺工作列。', minimize: '字幕已最小化。', restore: '字幕已恢復。', reset: '字幕已重設。',
    unavailable: '調整唔到，請先開啟字幕。', noSlot: '工作列冇足夠空位。',
  },
  en: {
    adjust: 'Captions adjusted.', taskbar: 'Captions pinned to the taskbar.', minimize: 'Captions minimized.',
    restore: 'Captions restored.', reset: 'Captions reset.',
    unavailable: 'Please enable captions first.', noSlot: 'There’s not enough space on the taskbar.',
  },
  ja: {
    adjust: '字幕を調整しました。', taskbar: '字幕をタスクバーに固定しました。', minimize: '字幕を最小化しました。',
    restore: '字幕を戻しました。', reset: '字幕をリセットしました。',
    unavailable: '字幕をオンにしてください。', noSlot: 'タスクバーに空きがありません。',
  },
  ko: {
    adjust: '자막을 조정했어요.', taskbar: '자막을 작업 표시줄에 고정했어요.', minimize: '자막을 최소화했어요.',
    restore: '자막을 복원했어요.', reset: '자막을 초기화했어요.',
    unavailable: '먼저 자막을 켜 주세요.', noSlot: '작업 표시줄에 공간이 부족해요.',
  },
};

export function captionReply(action, ok, language) {
  const words = replies[language] ?? replies.zh;
  if (!ok) return action === 'taskbar' ? words.noSlot : words.unavailable;
  return words[action] ?? words.adjust;
}
