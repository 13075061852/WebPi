const LIMIT = 6000;
/** @type {Record<string, string>} */
const entities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…',
  ndash: '–', mdash: '—', bull: '•', middot: '·', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
};

/** @param {string} text */
function decode(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity) => {
    if (!entity.startsWith('#')) return Object.hasOwn(entities, entity.toLowerCase()) ? entities[entity.toLowerCase()] : whole;
    const value = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : whole;
  });
}

// GitHub Atom supplies rendered HTML, while latest.yml and the releases API
// can supply plain text or Markdown. Return text only, for a textContent sink.
/** @param {unknown} source */
function plainText(source) {
  if (typeof source !== 'string') return '';
  const input = source.slice(0, 96 * 1024).replace(/\r\n?/g, '\n');
  const html = !input.includes('<') && /&lt;(?:p|ul|ol|li|h[1-6]|script|style|div|br)\b/i.test(input) ? decode(input) : input;
  const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
  let cursor = 0, hidden = '', text = '';
  for (const match of html.matchAll(tags)) {
    if (!hidden) text += html.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    const tag = match[2]?.toLowerCase(), closing = match[1] === '/';
    if (hidden) {
      if (closing && tag === hidden) hidden = '';
    } else if (!closing && /^(script|style|template|svg|iframe|noscript)$/.test(tag)) {
      if (!match[0].endsWith('/>')) hidden = tag;
    } else if (tag === 'li' && !closing) text += '\n- ';
    else if (tag === 'br' || tag === 'tr' || (closing && /^(?:ul|ol)$/.test(tag))) text += '\n';
    else if (tag === 'td' || tag === 'th') text += ' ';
    else if (/^(p|div|h[1-6]|hr|pre|blockquote)$/.test(tag)) text += '\n\n';
  }
  if (!hidden) text += html.slice(cursor);
  return decode(text)
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/!?\[([^[\]\n]+)\]\([^) \n]+\)/g, '$1')
    .replace(/(\*\*|__|~~|`)([^\n]*?)\1/g, '$2')
    .replace(/^[ \t]*[*+][ \t]+/gm, '- ')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n')
    .replace(/^-\n+/gm, '- ').replace(/^(- [^\n]+)\n+(?=- )/gm, '$1\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** @param {unknown} value */
const versionOf = value => typeof value === 'string' ? value.trim().replace(/^v(?=\d)/i, '') : '';
const heading = /^(?:(?:pi[ -]?halo|星环|version|release|版本)[ :：-]*)?v?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)(?=$|[\s:：·|—–])/i;

/** @param {string} text */
function withoutHeading(text) {
  const prefix = heading.exec(text);
  const content = prefix ? text.slice(prefix[0].length).replace(/^[ \t]*[-:：·|—–]?[ \t]*/, '').trim() : text;
  return /^(?:No content\.|Pi Halo|星环)$/i.test(content) ? '' : content;
}

/**
 * @param {{version?: string, tag?: string, releaseNotes?: string | readonly {version: string, note: string | null}[] | null, releaseName?: string | null}} [info]
 * @returns {string}
 */
export function updateNotes(info) {
  if (!info) return '';
  const version = versionOf(info.version);
  if (!version || (info.tag && versionOf(info.tag) !== version)) return '';
  const notes = info.releaseNotes;
  const title = plainText(info.releaseName);
  const titleVersion = heading.exec(title)?.[1];
  const multiple = Array.isArray(notes);
  const entry = multiple ? notes.find(item => versionOf(item?.version) === version) : null;
  // If the latest tag is newer than the Atom feed, GitHubProvider may hand us
  // the first entry's title and content. Never substitute a neighbouring version.
  if (!multiple && titleVersion && titleVersion !== version) return '';
  const body = plainText(multiple ? entry?.note : notes);
  const bodyVersion = heading.exec(body)?.[1];
  if (bodyVersion && bodyVersion !== version) return '';
  let text = withoutHeading(body);
  if (!text) {
    if ((multiple && !entry && titleVersion !== version) || (titleVersion && titleVersion !== version)) return '';
    text = withoutHeading(title);
  }
  return text.length <= LIMIT ? text : text.slice(0, LIMIT - 1).replace(/[\ud800-\udbff]$/, '').trimEnd() + '…';
}
