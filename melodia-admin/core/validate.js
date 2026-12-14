// Framework-free validators, shared by the server, the panel and (optionally) the bot.
const TAGS = new Set(['b','strong','i','em','u','ins','s','strike','del','a','code','pre','tg-spoiler','blockquote','tg-emoji','span']);
const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"' };
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const decode = (s) => s.replace(/&(?:(lt|gt|amp|quot)|#(\d+)|#x([0-9a-f]+));/gi, (m, n, d, x) => {
  if (n) return NAMED[n.toLowerCase()];
  const cp = d ? Number(d) : parseInt(x, 16);
  return cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
});

/** Parse Telegram HTML into tokens and collect errors. */
export function parseTelegramHtml(input) {
  const tokens = [], errors = [], stack = [];
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*>/g;
  let last = 0, m;
  const text = (raw) => {
    if (!raw) return;
    if (raw.includes('<')) errors.push('A "<" that is not part of a tag must be written as &lt;');
    if (/&(?!(lt|gt|amp|quot|#\d+|#x[0-9a-fA-F]+);)/.test(raw)) errors.push('A lone "&" must be written as &amp;');
    tokens.push({ type: 'text', value: decode(raw) });
  };
  while ((m = re.exec(input))) {
    text(input.slice(last, m.index));
    last = re.lastIndex;
    const close = m[1] === '/', tag = m[2].toLowerCase(), attrs = {};
    for (const a of m[3].matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? '');
    if (!TAGS.has(tag)) { errors.push(`<${tag}> is not supported by Telegram`); continue; }
    if (close) {
      if (stack.at(-1) !== tag) { errors.push(`</${tag}> does not match the open tag`); continue; }
      stack.pop(); tokens.push({ type: 'close', tag }); continue;
    }
    const names = Object.keys(attrs);
    const only = (...ok) => names.every((n) => ok.includes(n));
    if (tag === 'a' && !(only('href') && /^(https?:\/\/|tg:\/\/)/i.test(attrs.href || ''))) errors.push('<a> needs an http(s) or tg:// href');
    else if (tag === 'tg-emoji' && !(only('emoji-id') && /^\d+$/.test(attrs['emoji-id'] || ''))) errors.push('<tg-emoji> needs a numeric emoji-id');
    else if (tag === 'span' && !(only('class') && attrs.class === 'tg-spoiler')) errors.push('<span> is only allowed with class="tg-spoiler"');
    else if (tag === 'blockquote' && !only('expandable')) errors.push('<blockquote> only accepts "expandable"');
    else if (tag === 'code' && names.length && !(only('class') && /^language-[\w+-]+$/.test(attrs.class) && stack.at(-1) === 'pre')) errors.push('<code class> is only allowed inside <pre>');
    else if (!['a', 'tg-emoji', 'span', 'blockquote', 'code'].includes(tag) && names.length) errors.push(`<${tag}> takes no attributes`);
    if (stack.includes('code') || (stack.includes('pre') && tag !== 'code')) errors.push('Formatting cannot be nested inside code or pre');
    if (tag === 'blockquote' && stack.includes('blockquote')) errors.push('<blockquote> cannot be nested');
    stack.push(tag); tokens.push({ type: 'open', tag, attrs });
  }
  text(input.slice(last));
  for (const t of stack) errors.push(`<${t}> is never closed`);
  const length = tokens.reduce((n, t) => n + (t.type === 'text' ? t.value.length : 0), 0);
  if (length > 4096) errors.push(`Message is ${length} characters; Telegram allows 4096`);
  if (!input.trim()) errors.push('Message is empty');
  return { tokens, errors: [...new Set(errors)], length };
}

export const VARIABLES = ['name', 'brand', 'tagline'];
export const unknownVariables = (s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((v) => !VARIABLES.includes(v)))];
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m));
/** For the bot: variable values are escaped, so a user name containing "<" cannot break the message. */
export const renderTemplate = (template, vars) => template.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? esc(vars[k]) : m));

/** Safe preview HTML, rebuilt from tokens. Raw input never reaches innerHTML. */
export function previewHtml(input, vars = {}) {
  const map = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', s: 's', strike: 's', del: 's', code: 'code', pre: 'pre', blockquote: 'blockquote' };
  const stack = [];
  let out = '';
  for (const t of parseTelegramHtml(input).tokens) {
    if (t.type === 'text') out += esc(fill(t.value, vars));
    else if (t.type === 'open') {
      const el = map[t.tag] || 'span';
      stack.push(el);
      out += t.tag === 'a' ? '<span class="tg-link">' : t.tag === 'tg-spoiler' || t.tag === 'span' && t.attrs.class ? '<span class="tg-spoiler">' : `<${el}>`;
    } else out += `</${stack.pop()}>`;
  }
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}

const CONTENT_DIRS = ['content', 'config', 'assets'];
const CONTENT_EXT = ['json', 'txt', 'md', 'png', 'jpg', 'jpeg', 'webp'];
/** Release path rule: "content" may be published directly, "code" may only go through a GitHub PR. */
export function classifyPath(p) {
  const bad = (error) => ({ ok: false, error });
  if (typeof p !== 'string' || !p || p.length > 200) return bad('Invalid file name');
  if (/[\x00-\x1f\\]/.test(p) || p.startsWith('/') || /^[a-z]:/i.test(p)) return bad('Absolute paths, backslashes and control characters are not allowed');
  const parts = p.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) return bad('Traversal, empty and hidden segments are not allowed');
  const ext = p.split('.').pop().toLowerCase();
  const content = CONTENT_EXT.includes(ext) && (parts.length === 1 || CONTENT_DIRS.includes(parts[0])) && !/^(package(-lock)?|tsconfig|railway)\.json$/i.test(parts.at(-1));
  return { ok: true, cls: content ? 'content' : 'code' };
}

export function checkBytes(name, bytes) {
  const ext = name.split('.').pop().toLowerCase();
  const starts = (sig, at = 0) => sig.every((b, i) => bytes[at + i] === b);
  if (bytes.length > 10 * 1024 * 1024) return 'File is larger than 10 MB';
  if (ext === 'png' && !starts([0x89, 0x50, 0x4e, 0x47])) return 'Not a real PNG';
  if ((ext === 'jpg' || ext === 'jpeg') && !starts([0xff, 0xd8, 0xff])) return 'Not a real JPEG';
  if (ext === 'webp' && !(starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8))) return 'Not a real WebP';
  if (ext === 'zip' && !starts([0x50, 0x4b, 0x03, 0x04])) return 'Not a real ZIP';
  if (ext === 'json') { try { JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return 'Invalid JSON'; } }
  return null;
}

/** List ZIP entries from the central directory. Throws on unsafe names (zip-slip) and oversized archives. */
export function zipEntries(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('Not a ZIP archive');
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true), total = 0;
  if (count > 500 || at === 0xffffffff) throw new Error('Archive has too many entries');
  const out = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || v.getUint32(at, true) !== 0x02014b50) throw new Error('Damaged ZIP directory');
    const size = v.getUint32(at + 24, true), n = v.getUint16(at + 28, true);
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + n));
    at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    if (path.endsWith('/')) continue;
    const c = classifyPath(path);
    if (!c.ok) throw new Error(`Unsafe entry "${path}": ${c.error}`);
    total += size;
    if (total > 50 * 1024 * 1024) throw new Error('Archive expands to more than 50 MB');
    out.push({ path, size });
  }
  return out;
}

export const CONFIG_TYPES = ['boolean', 'number', 'string', 'json'];
export function validValue(type, v) {
  if (type === 'boolean') return typeof v === 'boolean';
  if (type === 'number') return Number.isFinite(v);
  if (type === 'string') return typeof v === 'string' && v.length <= 4096;
  if (type === 'json') return v !== null && typeof v === 'object' && JSON.stringify(v).length <= 20000;
  return false;
}
export const resolveConfig = (rows, scope) => Object.fromEntries(
  rows.filter((r) => scope === 'all' || r.scope === scope || r.scope === 'both').map((r) => [r.key, r.value ?? r.default]));
