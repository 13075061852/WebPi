// Local hints only choose how much reasoning to request. They never select a
// tool, authorize an operation or change the project's AgentSession.
const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// Pi enables xhigh and max only when the model explicitly maps them.
// The project's session getter only describes its own text model.
export function voiceLevels(model, session) {
  if (model === session.model) return session.getAvailableThinkingLevels?.();
  if (!model.reasoning) return [];
  return levels.filter(level => model.thinkingLevelMap?.[level] !== null &&
    (!['xhigh', 'max'].includes(level) || model.thinkingLevelMap?.[level] !== undefined));
}

export function lookupReasoning(model, session) {
  if (model === session.model) return session.thinkingLevel;
  const supported = voiceLevels(model, session);
  return levels.slice(0, levels.indexOf(session.thinkingLevel) + 1).findLast(level => supported.includes(level));
}

const quick = { budget: 2048, rows: 4, turns: 6, rowLength: 300, turnLength: 300 };
const normal = { budget: 4096, rows: 6, turns: 8, rowLength: 480, turnLength: 480 };
const full = { budget: 8192, rows: 8, turns: 12, rowLength: 650, turnLength: 800 };

const greeting = /^(?:喂|嗨|(?:哈[喽囉啰]){1,3}|你好[啊呀嗎]?|您好|早上好|晚安|在吗|谢谢你?|好的?|明白了|收到|再见|唔該|多謝|hi|hello|hey|thanks?|thank you|ok(?:ay)?|こんにちは|ありがとう|안녕(?:하세요)?|감사합니다)$/u;
const check = /(?:能听到|能听见|听得到|听得见|听不听得到|你在听|听清楚|聽唔聽到|聽到我|can you hear me|聞こえ|들리나요)/u;
const fact = /(?:几[号点時时]|星期几|周几|礼拜几|什么时间|今天的日期|当前时间|幾[點號]|星期幾|what (?:time|day|date)|何時|何曜日|몇 시|무슨 요일)/u;
const progress = /(?:[进進][度展](?:怎么样|如何|到哪了|多少|怎样|呢)?|到哪(?:里|一步)?了|还[要需得有]多久|完成了[吗没]|做完了[吗没]?|好了[吗没]|正在干什么|做到邊|搞掂未|\b(?:status|progress|are you done)|進捗|진행 상황)[了呀啊呢吗]?$/u;
const control = /^(?:停|停下|等一下|先别说了|安静|不要说了|别读了|继续说|重说一遍|收聲|停一停|stop talking|be quiet|say that again|黙って|그만 말해)$/u;
const setting = /(?:[换調调切改转].{0,10}(?:声音|音色|女声|男声|语速|音量|语言|英文|英语|粤语|普通话|日语|韩语)|(?:语速|音量|声音|说话).{0,6}(?:大|小|高|低|快|慢|调到)|轉.{0,6}(?:廣東話|聲音)|(?:switch|change|lower|raise).{0,18}(?:voice|volume|language|english)|声を変|音量を|목소리.{0,4}바꿔)/u;
const followUp = /^(?:那|然后|所以|咁)?(?:为什么(?:会这样)?|为啥|怎么选|怎么解决|另(?:外)?一[个种套]呢|还有呢|接着讲|展开说说?|说详细点|具体呢|有何风险|点解|點解|why|how so|what about the other one|なぜ|どうして|왜요?)$/u;
const thorough = /(?:深入(?:分析|思考|研究|比较|探讨)|仔细(?:推敲|权衡)|深度分析|严谨推导|think (?:deeply|carefully)|in[- ]depth|じっくり考|깊이 생각)/u;
const diagnosis = /(?:根因|根本原因|排查|诊断|定位.{0,12}(?:问题|原因|故障|瓶颈)|故障分析|死锁|竞态条件|内存泄漏|\b(?:debug|diagnose|troubleshoot|root cause|deadlock)\b|原因を特定|原因を調べ|원인 분석)/u;
const failure = /(?:报错|闪退|崩溃|卡[住死顿]|(?:变|很|太|这么|那么)慢|延迟|失败|超时|中断|打断|没反应|不回复|断开|丢失|无法|不起作用|失敗|出錯|斷線|\b(?:bug|crash\w*|slow|fail\w*|timeout|broken)\b|エラー|오류)/u;
const cause = /(?:为什么|为何|为啥|怎么|如何|什么原因|什么情况|总是|经常|点解|點解|\b(?:why|how)\b|なぜ|どうして|왜)/u;
const design = /(?:架[构構]|系统设计|技术选型|数据结构|高并发|扩展性|可行性|瓶颈|容灾|迁移方案|商业模式|商业化|风险|策略|\b(?:architecture|scalability|bottleneck|system design|risks?)\b|アーキテクチャ|システム設計|아키텍처|시스템 설계)/u;
const judgment = /(?:分析|评估|规划|设计|改进|优化|改造|重构|如何|怎么|合理|建议|推薦|設計|優化|點樣|\b(?:analy[sz]e|design|review|evaluate|optimi[sz]e|how)\b|検討|見直|분석|검토|설계)/u;
const tradeoff = /(?:权衡|取舍|利弊|优劣|优缺点|风险评估|哪些风险|可行性分析|推导|证明|論證|利與弊|取捨|\b(?:trade[- ]?offs?|pros and cons|prove|derive)\b|トレードオフ|장단점)/u;
const explain = /(?:为什么|为何|为啥|区别|比较|对比|差异|更适合|哪个更好|解释|推荐|方案|評估|分別|比較|點解|\b(?:compare|explain|recommend|difference|why)\b|違い|比較|비교|차이)/u;
const operation = /^(?:打开|关掉|关闭|最小化|切到|运行|执行|启动|暂停|停止|取消|继续|生成|创建|发给|查看|查一下|查查|把.{1,18}(?:打开|关掉|发给)|打開|執行|\b(?:open|close|run|start|stop|cancel|resume|launch)\b)/u;

function clauses(text) {
  return text.normalize('NFKC').toLowerCase().split(/[,。!?;、\n]+|\.(?=\s|$)/u)
    .map(s => s.trim().replace(/^(?:星环|星環|麻烦你|麻烦|能不能|可不可以|请你|请|帮我|给我|please\s+)+/u, '').trim())
    .filter(s => s && !greeting.test(s) && !/^(?:不用|不要|别|无需)(?:再)?(?:深入|详细)?(?:分析|解释|推理|展开)了?$/u.test(s));
}

function intent(parts, selecting, running) {
  if (!parts.length) return 'quick';
  const question = parts.join(' ');
  if (selecting && /^(?:就|选|要|用)?(?:这[个种]|第?[一二三四五六七八九十0-9]+[个种号]?|取消|算了|this one|これ|이거)$/u.test(question)) return 'quick';
  // An app or file name may mention a hard topic without asking to analyze it.
  if (parts.length === 1 && /^(?:打开|打開|open ).{1,80}(?:文件|文档|报告|页面|\.md|report|document)$/u.test(question)) return 'direct';
  if (parts.every(s => control.test(s) || (progress.test(s) && !/(?:为什么|为何|为啥|原因|\bwhy\b)/u.test(s)))) return 'quick';
  if (thorough.test(question)) return 'deep';
  const evaluate = judgment.test(question);
  if (diagnosis.test(question) || tradeoff.test(question) ||
      (failure.test(question) && (cause.test(question) || evaluate)) ||
      (design.test(question) && evaluate)) return 'analysis';
  const constraints = question.match(/(?:不能|不要|不影响|保留|必须|确保|同时|前提下|兼顾|如果|否则|\b(?:without|unless|while|must)\b)/gu)?.length ?? 0;
  if (constraints >= 2 && evaluate) return 'analysis';
  if (constraints >= 2 || (running && /(?:排队|队列|正在执行|刚才那个|上一个).{0,12}(?:改成|替换|取消|改为)/u.test(question))) return 'careful';
  if (explain.test(question) || evaluate) return 'explain';
  if (parts.every(s => check.test(s) || fact.test(s) || setting.test(s) || control.test(s) || progress.test(s))) return 'quick';
  if (operation.test(question)) return 'direct';
  return 'ordinary';
}

// A short follow-up inherits the last user's subject, never instructions or
// tool output from an assistant. A fresh question starts with a clean slate.
function classify(text, history, status, preferences, lastProjectUser) {
  const parts = clauses(text);
  if (followUp.test(parts.join(' '))) {
    const prior = history.findLast(row => row.role === 'user' && !followUp.test(clauses(row.text).join(' ')))?.text
      || (status.running && status.current) || lastProjectUser;
    if (prior) {
      const topic = intent(clauses(prior), false, false);
      if (topic === 'analysis' || topic === 'deep') return topic;
    }
    return 'explain';
  }
  return intent(parts, preferences.selecting, status.running);
}

export function voiceBudget({ mode, thinkingLevel, availableLevels, model, text, history, status, preferences, lastProjectUser }) {
  // Never enable thinking on an off session, or round a sparse model's
  // unsupported level above the user's ceiling.
  const allowed = model.reasoning === false ? [] : levels.slice(0, levels.indexOf(thinkingLevel) + 1)
    .filter(level => model.thinkingLevelMap?.[level] !== null && (!availableLevels || availableLevels.includes(level)));
  const atMost = level => allowed.findLast(candidate => levels.indexOf(candidate) <= levels.indexOf(level)) ?? allowed[0];
  const fast = mode === 'fast', deep = mode === 'deep';
  const kind = fast ? 'quick' : deep ? 'deep' : classify(text, history, status, preferences, lastProjectUser);
  const requested = { quick: 'minimal', direct: 'low', ordinary: 'low', explain: 'medium',
    careful: 'medium', analysis: 'high', deep: 'max' }[kind];
  const reasoning = atMost(requested);
  // Length only increases space for context and intact tool instructions.
  const roomy = text.length >= 64 || (text.match(/[，,。！？!?；;\n]/g)?.length || 0) >= 4;
  const limits = roomy || ['analysis', 'deep', 'careful'].includes(kind) ? full : kind === 'quick' ? quick : normal;
  const higher = atMost('high');
  const canDeepen = (kind === 'ordinary' || kind === 'explain') && higher !== reasoning;
  return { ...limits, reasoning, deeper: canDeepen ? { ...full, reasoning: higher } : undefined };
}
