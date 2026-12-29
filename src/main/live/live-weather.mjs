const site = 'https://www.nmc.cn';
const hour = 3600000;

// The autocomplete service also returns phonetic neighbours. Only use an
// unambiguous matching station, never the first fuzzy match.
async function stationFor(location, read) {
  if (typeof location !== 'string' || !/^\p{Script=Han}{2,14}$/u.test(location)) return;
  const name = location.replace(/^(.{2,})[市区县]$/u, '$1');
  const search = async city => {
    const result = JSON.parse(await read(site + '/essearch/api/autocomplete?q=' + encodeURIComponent(city) + '&limit=10'));
    if (result?.code !== 0 || !Array.isArray(result.data)) return [];
    return result.data.filter(row => typeof row === 'string').map(row => row.split('|')).filter(([code, town, province]) => {
      if (!/^[A-Za-z0-9]{3,12}$/.test(code) || !/^\p{Script=Han}{2,12}$/u.test(province || '')) return false;
      const region = province.replace(/(?:省|市|(?:壮族|回族|维吾尔)?自治区|特别行政区)$/u, '');
      return town === city && (name === town || name === province + town || name === region + town);
    });
  };
  let matches = await search(name.split(/[省市]/u).at(-1));
  if (!matches.length && name.length >= 4 && !/[省市]/u.test(name)) matches = await search(name.slice(2));
  if (matches.length === 1) return matches[0];
}

function fresh(stamp, now, age) {
  if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(stamp)) return false;
  const elapsed = now.getTime() - Date.parse(stamp.replace(' ', 'T') + ':00+08:00');
  return elapsed >= -5 * 60000 && elapsed <= age;
}

// Missing daytime values are common after sunset. A numeric 0 is valid.
function describe(weather) {
  const info = weather?.info, degrees = weather?.temperature;
  const parts = [];
  if (typeof info === 'string' && /^[晴少多云阴小中大特暴雷阵雨夹雪冻冰雹伴有雾霾沙尘浮扬强浓轻转到风]{1,12}$/u.test(info)) parts.push(info);
  const value = typeof degrees === 'string' && /^-?\d{1,2}(?:\.\d)?$/.test(degrees) ? Number(degrees) : degrees;
  if (typeof value === 'number' && value >= -90 && value <= 65) parts.push('气温' + (value < 0 ? '零下' : '') + Math.abs(value) + '度');
  return parts.join('，');
}

export async function weatherEvidence({ location, day }, read, now = new Date()) {
  if (![0, 1, 2].includes(day)) return;
  const station = await stationFor(location, read);
  if (!station) return;
  const [code, city, province, path] = station;
  if (!/^\/[A-Z]{3}\/[a-z0-9_-]+\.html$/i.test(path)) return;
  const result = JSON.parse(await read(site + '/rest/weather?stationid=' + code));
  if (result?.code !== 0 || !result.data) return;
  const { real, predict } = result.data;
  const match = row => row?.station?.code === code && row.station.province === province && row.station.city === city;
  // Chinese forecasts use Beijing calendar days regardless of desktop time zone.
  const date = new Date(now.getTime() + (8 + 24 * day) * hour).toISOString().slice(0, 10);
  const parts = [];
  if (!day && match(real) && fresh(real.publish_time, now, 3 * hour)) {
    const current = describe(real.weather);
    if (current) parts.push(real.publish_time.slice(5).replace('-', '月').replace(' ', '日').replace(':', '时') + '分实测' + current);
  }
  if (match(predict) && fresh(predict.publish_time, now, 24 * hour) && Array.isArray(predict.detail)) {
    const forecast = predict.detail.find(row => row?.date === date);
    const daytime = describe(forecast?.day?.weather), night = describe(forecast?.night?.weather);
    if (daytime || night) parts.push(date.slice(5).replace('-', '月') + '日预计' +
      [daytime && '白天' + daytime, night && '夜间' + night].filter(Boolean).join('，'));
  }
  if (!parts.length) return;
  const place = province === city + '市' ? province : province + city;
  return { title: '中央气象台 · ' + place + ' ' + date, url: site + '/publish/forecast' + path,
    snippet: '据中央气象台，' + place + parts.join('。') + '。' };
}
