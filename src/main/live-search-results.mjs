import { isIP } from 'node:net';

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
  hellip: '…', middot: '·', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
function decode(value) {
  return value.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (raw, key) => {
    if (key[0] !== '#') return entities[key.toLowerCase()] ?? raw;
    const n = Number(key.slice(1).replace(/^x/i, '0x'));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}
function text(markup, limit) {
  return decode(markup.replace(/<[^<>]*>/g, '')).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, limit);
}
function attributes(markup) {
  const attrs = { class: '', href: '' };
  for (const [, key, double, single, bare] of markup.matchAll(/\s(class|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    attrs[key.toLowerCase()] = double ?? single ?? bare;
  }
  return attrs;
}

// Decode the destination locally. Nothing in the response can trigger a
// second request, run a script or supply markup to the caption window.
function destination(href) {
  if (!href || href.length > 4096) return;
  try {
    let url = new URL(decode(href), 'https://duckduckgo.com/');
    if (/(^|\.)duckduckgo\.com$/.test(url.hostname) && url.pathname === '/l/') {
      url = new URL(url.searchParams.get('uddg'));
    } else if (/(^|\.)bing\.com$/.test(url.hostname) && url.pathname === '/ck/a') {
      const encoded = url.searchParams.get('u');
      if (!encoded?.startsWith('a1')) return;
      url = new URL(Buffer.from(encoded.slice(2), 'base64url').toString());
    }
    const host = url.hostname.replace(/\.$/, '');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        !host.includes('.') || isIP(host) || /(^|\.)(localhost|local|internal|lan|home|duckduckgo\.com|bing\.com)$/.test(host)) return;
    url.hash = '';
    if (url.href.length <= 1024) return url.href;
  } catch { /* A malformed redirect does not invalidate the other results. */ }
}

// DuckDuckGo pairs result__a with result__snippet. Bing scopes each headline
// and paragraph to one b_algo list item. Drop incomplete pairs at boundaries.
export function parseSearchResults(html) {
  if (typeof html !== 'string' || /id=["'](?:challenge-form|b_captcha)|anomaly-modal__title/i.test(html)) return [];
  const body = html.replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?<\/\1>/gi, '');
  const rows = [], seen = new Set();
  let bing = false, heading = false, ad = false, pending, capture;
  for (const match of body.matchAll(/<(\/?)(div|li|h2|a|p)\b([^<>]*)>/gi)) {
    const [, end, tag, attrs] = match;
    const name = tag.toLowerCase();
    if (name === 'h2') { heading = !end; continue; }
    if (end && name !== 'li') {
      if (capture?.name !== name) continue;
      if (capture.title) {
        const url = destination(capture.href);
        const title = text(body.slice(capture.start, match.index), 140);
        pending = url && title ? { url, title } : undefined;
      } else if (pending) {
        const snippet = text(body.slice(capture.start, match.index), 480);
        if (snippet && !seen.has(pending.url)) {
          rows.push({ ...pending, snippet });
          if (rows.length === 5) break;
          seen.add(pending.url);
        }
        pending = undefined;
      }
      capture = undefined;
      continue;
    }
    const props = attributes(attrs);
    const classes = props.class.split(/\s+/);
    if (name === 'li' || (name === 'div' && classes.includes('result'))) {
      pending = capture = undefined;
      heading = false;
      bing = name === 'li' && classes.includes('b_algo');
      ad = classes.some(c => ['result--ad', 'result--sponsored', 'b_ad'].includes(c));
      continue;
    }
    if (ad || capture) continue;
    const title = name === 'a' && (bing ? heading : classes.includes('result__a'));
    if (title || (pending && (bing ? name === 'p' : classes.includes('result__snippet')))) {
      capture = { name, title, href: props.href, start: match.index + match[0].length };
    }
  }
  return rows;
}
