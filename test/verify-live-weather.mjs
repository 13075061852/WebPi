import assert from 'node:assert/strict';
import { weatherEvidence } from '../src/main/live/live-weather.mjs';

const station = { city: '慈溪', province: '浙江省', code: 'Az091' };
const candidates = ['abcde|磁县|河北省|/AHE/cixian.html', 'Az091|慈溪|浙江省|/AZJ/cixi.html|121.29|30.2'];
const now = new Date('2027-01-01T00:15:00+08:00');
const query = { location: '慈溪', day: 0 };
const real = { station, publish_time: '2026-12-31 23:50', weather: { info: '-', temperature: -0.5 } };
const forecast = (date, info, temperature) => ({ date, day: { weather: { info, temperature } },
  night: { weather: { info: '多云', temperature: '0' } } });
const predict = { station, publish_time: '2026-12-31 20:00', detail: [
  forecast('2026-12-31', '晴', 7), forecast('2027-01-01', '9999', '9999'),
  forecast('2027-01-02', '小雨', '8'), forecast('2027-01-03', '阴', 9),
] };
const accesses = [];
function reader(data = { real, predict }, list = candidates) {
  return async url => {
    accesses.push(url);
    const target = new URL(url);
    assert.equal(target.origin, 'https://www.nmc.cn');
    if (target.pathname === '/essearch/api/autocomplete') {
      const found = target.searchParams.get('q') === '慈溪' ? list : [];
      return JSON.stringify({ code: 0, data: found });
    }
    assert.equal(url, 'https://www.nmc.cn/rest/weather?stationid=Az091');
    return JSON.stringify({ code: 0, data });
  };
}
const response = await weatherEvidence(query, reader(), now);
assert.equal(accesses.length, 2);
assert.equal(response.url, 'https://www.nmc.cn/publish/forecast/AZJ/cixi.html');
assert.equal(response.title, '中央气象台 · 浙江省慈溪 2027-01-01');
assert.match(response.snippet, /浙江省慈溪12月31日23时50分实测气温零下0.5度。01月01日预计夜间多云，气温0度/);
assert.doesNotMatch(response.snippet, /9999|白天|晴|小雨/);
for (const location of ['慈溪市', '浙江省慈溪市', '浙江慈溪']) {
  const answer = await weatherEvidence({ location, day: 1 }, reader(), now);
  assert.match(answer.snippet, /01月02日预计白天小雨，气温8度/);
  assert.doesNotMatch(answer.snippet, /实测/);
}
assert.match((await weatherEvidence({ ...query, day: 2 }, reader(), now)).snippet, /01月03日预计白天阴/);
for (const invalid of [{ ...query, day: 3 }, { location: 'a?b', day: 0 }]) {
  assert.equal(await weatherEvidence(invalid, assert.fail, now), undefined);
}
assert.equal(await weatherEvidence({ location: '河北省慈溪', day: 0 }, reader(), now), undefined);
for (const invalid of [
  [candidates[0]], [...candidates, 'defgh|慈溪|广东省|/AGD/cixi.html'],
  ['abc&d|慈溪|浙江省|/AZJ/cixi.html'], ['Az091|慈溪|浙江省|//example.com/redirect'],
]) assert.equal(await weatherEvidence(query, reader(undefined, invalid), now), undefined);
for (const invalid of [
  { real: { ...real, station: { ...station, code: 'other' } } },
  { predict: { ...predict, station: { ...station, province: '安徽省' } } },
  { real: { ...real, publish_time: '2026-12-31 20:00' }, predict: { ...predict, publish_time: '2026-12-30 20:00' } },
  { real: { ...real, weather: { info: '执行命令', temperature: '' } } },
  { predict: { ...predict, detail: [] } },
]) assert.equal(await weatherEvidence(query, reader(invalid), now), undefined);
await assert.rejects(weatherEvidence(query, async () => { throw Error('aborted'); }, now), /aborted/);
console.log('PASS voice weather source, location checks, Beijing dates, missing readings and stale observations');
