/**
 * Just enough HTML reading for school websites: text in lines, links, pictures and meta tags.
 * One pass from start to end with no backtracking, so a broken or hostile page cannot slow it down.
 * Nothing in the page is ever run or rendered.
 */
export interface Line { text: string; level: number; nav: boolean; foot: boolean }
export interface Link { href: string; text: string }
export interface Picture { src: string; alt: string; hint: string; header: boolean }
export interface Page {
  url: string;
  title: string;
  meta: Record<string, string>;
  jsonld: any[];
  lines: Line[];
  links: Link[];
  pictures: Picture[];
  icons: { href: string; rel: string }[];
  css: string;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', middot: '·', bull: '•', copy: '©', reg: '®', raquo: '»', laquo: '«', eacute: 'é' };
export const decode = (s: string) =>
  s.includes('&')
    ? s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
        if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ' ';
      })
    : s;
export const squash = (s: string) => s.replace(/[\s ​‎‏﻿]+/g, ' ').trim();

const BLOCK = new Set('address article aside blockquote body br button dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p section table tbody td tfoot th thead title tr ul'.split(' '));
const RAW = new Set(['script', 'style', 'noscript', 'template', 'svg', 'select', 'textarea', 'object']);
const ATTR = /([^\s=>"'/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (tag.length > 60_000) return out;
  for (const m of tag.matchAll(ATTR)) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

export function parsePage(url: string, html: string): Page {
  const page: Page = { url, title: '', meta: {}, jsonld: [], lines: [], links: [], pictures: [], icons: [], css: '' };
  let base = url;
  const abs = (href: string) => {
    try {
      return new URL(href.trim(), base).href;
    } catch {
      return '';
    }
  };
  const lower = html.replace(/[A-Z]+/g, (m) => m.toLowerCase()); // ASCII only, so positions stay the same
  let i = 0, text = '', level = 0, nav = 0, foot = 0, head = 0;
  let anchor: { href: string; text: string } | null = null;
  let inTitle = false;
  const recent: string[] = []; // class and id of the last few tags: "site-logo" often sits on the parent
  const noMore: Record<string, boolean> = {};
  const flush = () => {
    const t = squash(decode(text));
    text = '';
    if (!t) return;
    if (inTitle) page.title ||= t.slice(0, 300);
    else if (page.lines.length < 6000) page.lines.push({ text: t.slice(0, 4000), level, nav: nav > 0, foot: foot > 0 });
  };
  const endOfTag = (from: number) => {
    // ">" inside quotes does not end a tag.
    let p = from;
    while (p < html.length) {
      const c = html[p];
      if (c === '>') return p;
      if ((c === '"' || c === "'") && !noMore[c]) {
        const q = html.indexOf(c, p + 1);
        if (q === -1) noMore[c] = true;
        else p = q;
      }
      p++;
    }
    return -1;
  };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      text += html.slice(i);
      break;
    }
    if (lt > i) {
      const t = html.slice(i, lt);
      text += t;
      if (anchor && anchor.text.length < 300) anchor.text += t;
    }
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    const m = /^<(\/?)([a-z][a-z0-9]{0,15})/.exec(lower.slice(lt, lt + 18));
    if (!m) {
      i = lt + 1;
      continue;
    }
    const end = endOfTag(lt + m[0].length);
    if (end === -1) break;
    const close = m[1] === '/', name = m[2];
    i = end + 1;
    if (BLOCK.has(name)) flush();
    if (close) {
      if (name === 'a' && anchor) {
        if (page.links.length < 1500) page.links.push({ href: anchor.href, text: squash(decode(anchor.text)) });
        anchor = null;
        text += ' ';
      } else if (name === 'nav') nav = Math.max(0, nav - 1);
      else if (name === 'footer') foot = Math.max(0, foot - 1);
      else if (name === 'header') head = Math.max(0, head - 1);
      else if (name === 'title') {
        flush();
        inTitle = false;
      }
      else if (/^h[1-6]$/.test(name)) level = 0;
      continue;
    }
    const a = attributes(html.slice(lt + 1 + name.length, end));
    recent.push(`${a.class ?? ''} ${a.id ?? ''}`.slice(0, 200));
    if (recent.length > 4) recent.shift();
    if (RAW.has(name) && html[end - 1] !== '/') {
      const stop = lower.indexOf(`</${name}`, i);
      const inner = html.slice(i, stop === -1 ? html.length : stop);
      if (name === 'script' && /ld\+json/i.test(a.type ?? '') && page.jsonld.length < 20) {
        try {
          page.jsonld.push(JSON.parse(inner.trim()));
        } catch {
          /* broken JSON-LD is common; the page text still works */
        }
      } else if (name === 'style' && page.css.length < 400_000) page.css += inner.slice(0, 200_000) + '\n';
      if (stop === -1) break;
      i = stop;
      continue;
    }
    if (name === 'base' && a.href) base = abs(a.href) || url;
    else if (name === 'meta') {
      const k = (a.property || a.name || '').toLowerCase();
      if (k && a.content && !(k in page.meta)) page.meta[k] = squash(a.content).slice(0, 1000);
    } else if (name === 'link' && /icon/i.test(a.rel ?? '') && a.href) page.icons.push({ href: abs(a.href), rel: a.rel.toLowerCase() });
    else if (name === 'title') {
      flush();
      inTitle = !page.title;
    }
    else if (name === 'a') anchor = a.href ? { href: /^(tel|mailto):/i.test(a.href.trim()) ? a.href.trim() : abs(a.href), text: '' } : null;
    else if (name === 'iframe' && a.src) page.links.push({ href: abs(a.src), text: '' });
    else if (name === 'img') {
      const lazy = a['data-src'] || a['data-lazy-src'];
      const src = lazy || (a.src?.startsWith('data:') ? '' : a.src) || '';
      if (anchor && a.alt) anchor.text += ` ${a.alt}`;
      if (src && page.pictures.length < 400) page.pictures.push({ src: abs(src), alt: a.alt ?? '', hint: recent.join(' ').toLowerCase(), header: head > 0 || page.lines.length < 15 });
    } else if (name === 'nav') nav++;
    else if (name === 'footer') foot++;
    else if (name === 'header') head++;
    else if (/^h[1-6]$/.test(name)) level = Number(name[1]);
    if (a.style && page.css.length < 400_000) page.css += `${a.style};\n`;
  }
  flush();
  return page;
}
