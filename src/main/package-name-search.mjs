// Use the same server-rendered search endpoint as pi.dev/packages.
const decode = value => String(value || '').replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (raw, code) => {
  if (code[0] === '#') { const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1)); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : raw; }
  return ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[code.toLowerCase()] || raw;
});
const text = html => decode(String(html || '').replace(/<[^>]*>/g, '')).trim();
export function parsePackagePage(html) {
  if (!/class="packages-count"/.test(html)) throw Error('官网目录格式发生变化，请稍后重试');
  const countText = text(html.match(/class="packages-count"[^>]*>([\s\S]*?)<\/span>/)?.[1]);
  // Empty filters use "0 / <catalog size>"; populated pages use
  // "1-50 / <matching total> (of <catalog size>)".
  const count = countText.match(/^(0|\d+\s*-\s*\d+)\s*\/\s*(\d+)(?:\s*\(of\s+\d+\))?$/);
  if (!count) throw Error('官网目录格式发生变化，请稍后重试');
  const total = count[1] === '0' ? 0 : Number(count[2]);
  const objects = [];
  for (const [, attrs, body] of html.matchAll(/<article\b([^>]*data-package-card="true"[^>]*)>([\s\S]*?)<\/article>/g)) {
    const attr = key => decode(attrs.match(new RegExp(key + '="([^"]*)"'))?.[1]);
    const name = attr('data-package-name');
    if (!name) continue;
    const links = [...body.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(m => ({ url: decode(m[1]), label: text(m[2]) }));
    const report = links.find(l => l.label === 'report');
    let version = ''; try { version = new URL(report?.url).searchParams.get('package-version') || ''; } catch {}
    const date = Number(attr('data-package-date'));
    objects.push({ package: { name, description: text(body.match(/class="packages-desc"[^>]*>([\s\S]*?)<\/p>/)?.[1]),
      version, date: Number.isFinite(date) && date > 0 ? new Date(date).toISOString() : '',
      publisher: { username: text(body.match(/class="packages-meta"[^>]*>\s*<span>([\s\S]*?)<\/span>/)?.[1]) },
      types: attr('data-package-types').split(/[,\s]+/).filter(Boolean),
      links: { repository: links.find(l => l.label === 'repo')?.url || '', homepage: 'https://pi.dev/packages/' + name } } });
  }
  if (total > 0 && !objects.length) throw Error('官网目录解析失败，请稍后重试');
  return { total, objects };
}

// Pi serves 50 cards per page while the window shows 20. Cache by upstream
// URL so adjacent pages, prefetches and concurrent clicks share the same read.
const catalogs = new WeakMap();
const cacheMs = 5 * 60_000;
function catalogFor(request) {
  if (!catalogs.has(request)) catalogs.set(request, { pages: new Map(), retryPiAt: 0, reason: '' });
  return catalogs.get(request);
}

async function readPage(catalog, request, url, npm = false) {
  const key = url.href;
  const hit = catalog.pages.get(key);
  if (hit && Date.now() - hit.at < cacheMs) return hit.promise;
  const promise = (async () => {
    const response = await request(key, {
      signal: AbortSignal.timeout(npm ? 8500 : 6500),
      headers: { Accept: npm ? 'application/json' : 'text/html' },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Object.assign(Error('HTTP ' + response.status), { status: response.status });
    }
    if (!npm) return parsePackagePage(await response.text());
    const data = await response.json();
    if (!Array.isArray(data?.objects) || !Number.isSafeInteger(data.total) || data.total < 0) {
      throw Error('npm 目录格式异常');
    }
    return data;
  })();
  catalog.pages.set(key, { at: Date.now(), promise });
  if (catalog.pages.size > 50) catalog.pages.delete(catalog.pages.keys().next().value);
  try { return await promise; }
  catch (error) {
    if (catalog.pages.get(key)?.promise === promise) catalog.pages.delete(key);
    throw error;
  }
}

async function searchPi(catalog, request, type, needle, from, size) {
  const pageStart = needle ? 1 : Math.floor(from / 50) + 1;
  const objects = [];
  let total = 0;
  for (let page = pageStart; ; page++) {
    const url = new URL('https://pi.dev/packages');
    if (needle) url.searchParams.set('name', needle);
    if (type) url.searchParams.set('type', type);
    url.searchParams.set('page', String(page));
    const result = await readPage(catalog, request, url);
    total = result.total;
    objects.push(...result.objects);
    if (page * 50 >= total || !result.objects.length || (!needle && objects.length >= from % 50 + size)) break;
    if (page - pageStart >= 199) throw Error('匹配结果过多，请输入更完整的扩展名称');
  }
  const unique = [...new Map(objects.map(o => [o.package.name, o])).values()];
  const matches = needle ? unique.filter(o => o.package.name.toLowerCase().includes(needle)) : unique;
  const offset = needle ? from : from % 50;
  return { total: needle ? matches.length : total, objects: matches.slice(offset, offset + size) };
}

const packageName = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;
async function searchNpm(catalog, request, type, needle, from, size) {
  const url = new URL('https://registry.npmjs.org/-/v1/search');
  const keywords = 'keywords:pi-package' + (type ? ',' + type : '');
  // Registry text search ranks non-matches too. Filter its best candidates
  // locally by name instead of treating the entire registry as matches.
  url.searchParams.set('text', needle ? keywords + ' ' + needle.replaceAll(':', ' ') : keywords);
  url.searchParams.set('from', String(needle ? 0 : from));
  url.searchParams.set('size', String(needle ? 250 : size));
  const page = await readPage(catalog, request, url, true);
  const matches = new Map();
  for (const entry of page.objects) {
    const p = entry?.package;
    if (typeof p?.name !== 'string' || !packageName.test(p.name) || p.name.length > 214 ||
        !Array.isArray(p.keywords) || !p.keywords.includes('pi-package')) continue;
    if (type && !p.keywords.includes(type)) continue;
    if (needle && !p.name.toLowerCase().includes(needle)) continue;
    // Use the registry package page, never a third-party URL for fallback results.
    matches.set(p.name, { package: {
      name: p.name, keywords: p.keywords, description: String(p.description || ''),
      date: String(p.date || ''), version: String(p.version || ''),
      publisher: { username: String(p.publisher?.username || '') },
      types: type ? [type] : [], links: { homepage: 'https://www.npmjs.com/package/' + p.name },
    } });
  }
  const objects = [...matches.values()];
  return { source: 'npm', total: needle ? objects.length : page.total,
    objects: needle ? objects.slice(from, from + size) : objects };
}

function failureReason(error) {
  if (error?.status) return 'HTTP ' + error.status;
  return error?.name === 'TimeoutError' ? '超时' : '暂不可用';
}

export async function searchPackageNames(category, query, from, size, request = fetch) {
  const type = String(category).split(',')[1] || '';
  const needle = String(query).trim().toLowerCase();
  const catalog = catalogFor(request);
  if (Date.now() >= catalog.retryPiAt) {
    try { return await searchPi(catalog, request, type, needle, from, size); }
    catch (error) {
      // Do not retry a browser challenge on every tab change or prefetch.
      catalog.reason = failureReason(error);
      catalog.retryPiAt = Date.now() + ([403, 429].includes(error?.status) ? cacheMs : 30_000);
    }
  }
  try { return await searchNpm(catalog, request, type, needle, from, size); }
  catch (error) {
    // Allow a foreground retry to try both sources after connectivity recovers.
    catalog.retryPiAt = 0;
    throw Error('Pi 官网' + catalog.reason + '，npm 目录' + failureReason(error) + '。请检查网络或代理后重试。');
  }
}
