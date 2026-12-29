// Fast path for one explicit place and day. Leave follow-ups, compound
// questions and tasks that mention weather to the regular voice model.
const weather = /(?:实时)?天气(?:预报|情况)?(?:怎么样|如何|怎样|是什么样的)?$/u;
const temperature = /(?:(?:最高|最低)?(?:气温|温度)(?:(?:是|有)?(?:多少度?|几度)|如何|怎么样)?|(?:天气)?(?:是|有)?(?:多少度|几度))$/u;
const rain = /(?:(?:会不会|会|要|有没有|是否会?|正在|(?<!现)在)?下(?:不下)?[雨雪]|(?:有没有|有)[雨雪])(?:了|没)?$/u;
const dates = /今天|今日|现在|当前|明天|明日|后天/gu;
const place = /^(?:\p{Script=Han}{2,3}省)?(?:\p{Script=Han}{2,4}市)?\p{Script=Han}{2,4}[市区县镇州旗]?$/u;

export function weatherQuery(text) {
  if (typeof text !== 'string' || !text || text.length > 64) return;
  const body = text.normalize('NFKC').trim().replaceAll(' ', '')
    .replace(/^(?:星环,?)?(?:请问|请你?|麻烦你?|能不能|能|可以|你帮我|帮我|给我|帮忙|我想知道|我想|联网|上网|再)*/u, '')
    .replace(/^(?:(?:查询|查看|查一查|查查|查|搜索|搜搜|搜|看看|看|告诉我|播报)(?:一下|下)?)?,?/u, '')
    .replace(/[。!?.]+$/u, '').replace(/(?:好不好|好吗|可以吗|吗|呢|呀|啊|吧|呗)$/u, '');
  const topic = weather.exec(body) || temperature.exec(body) || rain.exec(body);
  if (!topic) return;
  let location = body.slice(0, topic.index).replace(/的?,?$/u, '');
  if (/大后天/u.test(location)) return;
  const when = location.match(dates) || [];
  if (when.length > 1) return;
  if (when.length) {
    if (location.startsWith(when[0])) location = location.slice(when[0].length).replace(/^[的,]/u, '');
    else if (location.endsWith(when[0])) location = location.slice(0, -when[0].length).replace(/,$/u, '');
    else return;
  }
  // Never use the entire transcript as a geocoding fallback.
  if (!place.test(location) || /[的我你他她它这那哪问查帮想要把吗别不]|.{2}(?:和|跟|与|或|及).{2}/u.test(location) ||
      /打开|关闭|取消|制作|开发|修改|搜索|下载|显示|生成|添加|设置|播放|发送|删除|介绍|什么|怎么/u.test(location) ||
      /当地|本地|附近|所在|城市|天气|气温|时间|昨|前天|今晚|早上|下午|晚上|[本上下这]周|周[一二三四五六日天]|星期|最近|未来|几天|[一二三四五六七八九十]月|明年|去年/u.test(location) ||
      /项目|代码|写|文件|软件|应用|接口|翻译|视频|剧本|电影|字幕|密码|密钥|账号|地址|电话|公司|客户|姓名|隐私/u.test(location)) return;
  const day = when[0] === '后天' ? 2 : when[0] === '明天' || when[0] === '明日' ? 1 : 0;
  return { location, day };
}
