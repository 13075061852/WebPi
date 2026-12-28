import { parseSearchResults } from './live-search-results.mjs';
import { weatherQuery } from './live-weather-query.mjs';
import { weatherEvidence } from './live-weather.mjs';

const endpoints = new Set(['https://html.duckduckgo.com/html/', 'https://www.bing.com/search',
  'https://www.nmc.cn/essearch/api/autocomplete', 'https://www.nmc.cn/rest/weather']);
const regions = { zh: 'cn-zh', yue: 'hk-tzh', en: 'us-en', ja: 'jp-jp', ko: 'kr-kr' };
const maxBytes = 512 * 1024;

// Use Halo's global dispatcher. No browser profile, cookies or navigation to
// result URLs. Bound decoded bytes even when there is no Content-Length.
async function readPublic(url, fetchImpl, language, signal) {
  signal.throwIfAborted();
  const target = new URL(url);
  if (!endpoints.has(target.origin + target.pathname) || target.username || target.password) throw Error();
  const response = await fetchImpl(target.href, { signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: { 'Accept-Language': language === 'zh' || language === 'yue' ? 'zh-CN,zh;q=0.9,en;q=0.5' : language } });
  if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw Error();
  }
  let size = 0, body = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > maxBytes) throw Error();
    body += decoder.decode(chunk, { stream: true });
  }
  return body + decoder.decode();
}

export async function searchPublicWeb(query, { signal, language, fetchImpl = globalThis.fetch }) {
  const read = (url, ms = 5000) => readPublic(url, fetchImpl, language,
    AbortSignal.any([signal, AbortSignal.timeout(ms)]));
  // Prefer a dated observation to a potentially cached general web snippet.
  const place = weatherQuery(query);
  if (place) {
    try {
      const station = await weatherEvidence(place, url => read(url, 3000));
      if (station) return [{ ...station, observation: true }];
    } catch { signal.throwIfAborted(); }
  }
  const keywords = encodeURIComponent(query);
  const urls = [
    'https://html.duckduckgo.com/html/?q=' + keywords + '&kl=' + (regions[language] || 'cn-zh'),
    'https://www.bing.com/search?q=' + keywords,
  ];
  for (const url of urls) {
    try {
      const rows = parseSearchResults(await read(url));
      if (rows.length) return rows;
    } catch { signal.throwIfAborted(); }
  }
  return [];
}
