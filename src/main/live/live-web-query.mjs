import { redactDiagnostics } from '../../shared/environment-diagnostics.mjs';
import { weatherQuery } from './live-weather-query.mjs';

// The model chooses *whether* to look up a public fact. It cannot supply a
// URL or forward its private project context to a search engine.
const privateData = /密码|口令|验证码|密钥|私钥|令牌|身份证|银行卡|手机号|家庭住址|我的|我家|我公司|我们公司|客户|通讯录|内部资料|内网|本机|本地|这台|设备配置|系统版本|当前项目|这个项目|项目里|项目中|仓库里|文件夹|聊天记录|屏幕上|剪贴板|预览|终端里|桌面上|localhost|\b(?:password|secret|api[ _-]?key|token|bearer|cookie|private|my|our|local|this project)\b/iu;
const notSearch = /(?:不要|不用|不需|无需|别|禁止|不许|不准|取消|停止|不再).{0,10}(?:网|網|查|搜|核实)|^(?:离线|取消|停止)|\b(?:offline|do not|don't|without searching)\b|検索しない|검색하지|唔好.{0,5}(?:查|網)/iu;
const otherTask = /^(?:打开|启动|下载|安装|升级|更新到|执行|运行|处理|发送|删除|停止|写入|修改|编写|生成|制作|开发|翻译|朗读|调节|切换|设置|把|将|给.+(?:发|写))|(?:然后|并且|并帮我|接着|同时|顺便|再帮我|再把|再将).+|(?:并|再|,)(?:打开|发送|生成|制作|创建|执行|运行|修改|翻译|写|做)|(?:写|保存|导出|整理|做)成(?:文件|表格|报告|文档)|\b(?:send|translate|write|delete|run)\b/iu;
const localSubject = /^(?:你|我|他|她|它|这[里个家件条款]|那个|当前(?:对话|任务|版本|目录)|上一个|刚才|进度|任务|项目|设备|电脑|系统|处理器|版本号|屏幕|字幕|文件|内存|代码|仓库|配置|一下|今天几号|现在几点|谢谢|早上好|再见)/u;
const polite = /^(?:星环,?|请问|请你?|麻烦你?|你?能不能|你?能否|你?能帮我|你?给我|你?帮我|帮忙|我想问(?:一下|下)?|我想知道|我想了解|你知道|你了解|你听说过|你(?=查|搜|上网|联网)|告诉我|please\s+|[ ,])+/iu;
const search = /^(?:(?:在网上|去网上|网上|联网|上网|全网)(?:帮我|给我|去)?(?:搜索|搜搜|搜|查询|查查|查|找找|找|核实|核对|检索|看看|看下|了解)?|搜一下|搜索|搜搜|搜一搜|查一查|查一下|查下|查查|查询|核实一下|查证一下|检索|(?:search(?: the web)?(?: for)?|look up|google)\s+)(?:一下|下)?[ ,]*/iu;
const currentFact = /最新(?:的?(?:版|消息|新闻|进展|价格|数据|发布|动态|政策|情况|稳定版))|(?:现在|目前|当前|今天|今日|最近|实时|刚刚|本周|今年).{0,32}(?:多少钱|汇率|油价|金价|股价|价格|市值|票价|航班|新闻|头条|比分|赛程|赛果|排名|政策|发布|上映|开幕|闭馆|开放时间|是哪一版|稳定版|最新)|(?:现任|新任).{1,24}(?:是谁|叫什么)|\b(?:latest (?:release|version|news)|current (?:price|exchange rate)|today's news)\b/iu;
const shortFollowUp = /^(?:那|那么)?(?:再查查|联网查一下|上网查一下|查一下|搜一下|帮我查一下|核实一下|你查查|你再确认一下|现在呢|最新的呢|明天呢|后天呢|有来源吗|出处呢|来源呢)$/u;

function topic(text) {
  if (!text || text.length > 160 || /[\p{Cc}\p{Cf}@\\/]|(?:https?|file):|(?:\d[\s-]?){7,}|(?:\d{1,3}\.){3}\d|[a-z0-9_-]{28,}/iu.test(text) ||
      privateData.test(text) || notSearch.test(text) || redactDiagnostics(text) !== text) return;
  const request = text.replace(polite, '');
  const query = request.replace(search, '').trim();
  if (query.length < 2 || otherTask.test(query) || localSubject.test(query)) return;
  if (/^(?:今天|明天|后天|现在|当前|当地|附近)?的?(?:天气(?:预报)?|气温|下雨|几度)(?:怎么样|如何|多少度|多少|好吗|吗|呢)?$/u.test(query)) return;
  return { query, direct: query !== request || currentFact.test(query) || !!weatherQuery(query) };
}

const clean = text => text?.normalize('NFKC').trim().replace(/[。!?,.]+$/u, '').trim();
export function webRequest(text, history = []) {
  const value = clean(text);
  if (!value) return;
  if (!shortFollowUp.test(value)) return topic(value);
  // Only an explicit follow-up may reuse the last user's public question.
  // Never include assistant replies, file contents or the project transcript.
  const previous = clean(history.findLast(row => row.role === 'user')?.text);
  const prior = previous && !shortFollowUp.test(previous) && topic(previous);
  if (!prior) return;
  const day = value.match(/(明天|后天)呢$/u)?.[1];
  if (day) {
    const weather = weatherQuery(prior.query);
    if (!weather) return;
    return { query: weather.location + day + '天气', direct: true };
  }
  return { query: prior.query, direct: true };
}

// Backstop for providers that sometimes answer in prose instead of calling
// voice_action. A refusal about a local action must never become a search.
export function needsVerification(reply) {
  const lead = reply.slice(0, 140);
  if (/具体指|你指的|请提供|哪个城市|哪个地区|能补充|请问你是|你想问/u.test(lead)) return false;
  return /(?:没有|无法|不能|没法|不具备|未能|不支持|查不到).{0,12}(?:联网|上网|网络|查询|搜索|访问|核实|确定|确认|获取|掌握|实时|最新|资料|数据|信息|答案)/u.test(lead)
    || /(?:我|对此|^|[，,。 ])(?:目前|暂时|也|还|并|确实|暂|真|现在){0,3}(?:不(?:太|是很|大)?(?:知道|确定|清楚|了解|熟悉|敢肯定)|没(?:有)?把握|知之甚少)|知识截止|知识库里没有|超出.{0,5}知识范围/u.test(lead)
    || /我.{0,6}(?:唔知|唔清楚|唔肯定)|(?:分かりません|わかりません|確認できません|検索できません)|(?:모르겠습니다|잘 모르겠|확인할 수 없|검색할 수 없)/u.test(lead)
    || /\b(?:I (?:do not|don't) know|I(?:'m| am) (?:not sure|unsure)|(?:cannot|can't|unable to|no (?:live|real.time)) (?:access|browse|verify|search|check))\b/iu.test(lead);
}
