import { WebsiteError } from './errors.js';
import { extract, linksToRead } from './extract.js';
import type { Suggestion } from './fields.js';
import { sniffImage } from './images.js';
import { parseRobots, type Allowed } from './robots.js';
import { checkUrl, parseWebsite, safeGetter, type Getter, type RawResponse } from './safe-fetch.js';
import { tidyWithAi, type SiteTidier } from './tidy.js';

/**
 * Opens a school's website and returns suggestions. Saves nothing.
 * `get` is the only way out to the network: tests pass their own.
 */
export interface ReadOptions {
  today: string;
  country?: string;
  get?: Getter;
  /** Pages including the home page. */
  maxPages?: number;
  /** Time for the website itself, and for everything including the AI. */
  siteMs?: number;
  totalMs?: number;
  /** Only when the school turned its AI on. */
  tidier?: SiteTidier | null;
}
export interface WebsiteReading {
  url: string;
  pages: string[];
  suggestions: Suggestion[];
  staffNames: number;
  svgLogo: boolean;
  ai: boolean;
}

const PAGE_BYTES = 2_000_000;
const LOGO_BYTES = 1_500_000;
const PAGE_MS = 6000;
const HOPS = 3;

const charsetOf = (r: RawResponse) =>
  /charset\s*=\s*["']?([\w-]+)/i.exec(r.headers['content-type'] ?? '')?.[1] ?? /<meta[^>]{0,200}charset\s*=\s*["']?([\w-]+)/i.exec(r.body.toString('latin1', 0, 3000))?.[1] ?? 'utf-8';
function textOf(r: RawResponse) {
  try {
    return new TextDecoder(charsetOf(r)).decode(r.body);
  } catch {
    return r.body.toString('utf8');
  }
}

export async function readWebsite(input: string, o: ReadOptions): Promise<WebsiteReading> {
  const started = Date.now();
  const siteMs = o.siteMs ?? 12_000;
  const left = (max: number) => {
    const ms = Math.min(max, started + siteMs - Date.now());
    if (ms < 300) throw new WebsiteError('slow');
    return ms;
  };
  const get = o.get ?? safeGetter();

  /** Every hop is a new request through `get`, so every redirect is checked like the first link. */
  async function follow(start: URL, accept: string, maxBytes: number, gate?: (u: URL) => Promise<void>) {
    let url = start;
    for (let hop = 0; ; hop++) {
      checkUrl(url);
      await gate?.(url);
      const res = await get(url, { accept, maxBytes, timeoutMs: left(PAGE_MS) });
      if (![301, 302, 303, 307, 308].includes(res.status) || !res.headers.location) return { url, res };
      if (hop >= HOPS) throw new WebsiteError('redirects');
      try {
        url = new URL(res.headers.location, url);
      } catch {
        throw new WebsiteError('redirects');
      }
      url.hash = '';
    }
  }

  const robots = new Map<string, Promise<Allowed>>();
  const gate = async (url: URL) => {
    let rules = robots.get(url.origin);
    if (!rules) {
      rules = follow(new URL('/robots.txt', url), 'text/plain', 200_000).then(({ res }) => {
        if (res.status >= 500) throw new WebsiteError('down');
        return res.status === 200 && !/^\s*</.test(res.body.toString('utf8', 0, 200)) ? parseRobots(textOf(res)) : () => true;
      });
      robots.set(url.origin, rules);
    }
    let ok: Allowed;
    try {
      ok = await rules;
    } catch (e) {
      // A robots.txt that loops or is blocked by the host is treated as missing; a dead site is a dead site.
      if (e instanceof WebsiteError && e.code !== 'redirects') throw e;
      ok = () => true;
    }
    if (!ok(url.pathname + url.search)) throw new WebsiteError('robots');
  };

  async function page(start: URL) {
    const { url, res } = await follow(start, 'text/html,application/xhtml+xml', PAGE_BYTES, gate);
    if (res.status === 404 || res.status === 410) throw new WebsiteError('not_found');
    if ([401, 403, 405, 406, 429, 451].includes(res.status)) throw new WebsiteError('refused');
    if (res.status < 200 || res.status >= 300) throw new WebsiteError('down');
    const type = (res.headers['content-type'] ?? '').toLowerCase();
    const html = textOf(res);
    if (type ? !/^(text\/html|application\/xhtml\+xml)/.test(type) : !/^\s*</.test(html)) throw new WebsiteError('not_a_page');
    return { url: url.href, html };
  }

  // ───── The home page. People leave out https:// and www., so try the likely spellings.
  const { url, guessed } = parseWebsite(input);
  const tries = [url];
  if (guessed) {
    if (!/^www\./.test(url.hostname) && url.hostname.split('.').length <= 4) tries.push(new URL(url.href.replace('://', '://www.')));
    tries.push(...tries.map((u) => new URL(u.href.replace(/^https:/, 'http:'))));
  }
  let home: { url: string; html: string } | null = null;
  let problem: WebsiteError | null = null;
  let noHttps = false;
  for (const u of tries) {
    if (noHttps && u.protocol === 'https:') continue;
    try {
      home = await page(u);
      break;
    } catch (e) {
      if (!(e instanceof WebsiteError)) throw e;
      problem ??= e;
      // "Not there" or "would not connect" is worth another spelling. A clear no is a no.
      if (!['not_found', 'down', 'certificate', 'slow'].includes(e.code)) throw e;
      noHttps ||= e.code === 'slow'; // many older school sites never answer on https
    }
  }
  if (!home) throw problem!;
  const text = home.html.slice(0, 200_000);
  if (/account (has been )?suspended|domain (name )?(is |has )?(for sale|expired|parked)|buy this domain|default web ?site page|index of \/|this domain is parked/i.test(text) && text.length < 60_000) throw new WebsiteError('parked');

  // ───── A few more pages, three at a time. One that fails is simply left out.
  const pages = [home];
  const wanted = linksToRead(home.url, home.html, (o.maxPages ?? 6) - 1);
  for (let i = 0; i < wanted.length; i += 3) {
    const got = await Promise.all(wanted.slice(i, i + 3).map((u) => page(new URL(u)).catch(() => null)));
    for (const p of got) if (p && !pages.some((x) => x.url === p.url)) pages.push(p);
  }

  const found = extract(pages, { today: o.today, country: o.country });
  let suggestions = found.suggestions;

  // ───── The logo: opened here and shown as a copy, so the school's page never depends on the old site.
  for (const l of found.logos.slice(0, 4)) {
    try {
      const { res } = await follow(new URL(l.url), 'image/png,image/jpeg,image/webp', LOGO_BYTES, gate);
      const mime = res.status === 200 && !res.truncated ? sniffImage(res.body) : null;
      if (!mime || res.body.length < 300) continue;
      const at = suggestions.findIndex((s) => s.field !== 'name' && s.field !== 'motto');
      suggestions.splice(at < 0 ? suggestions.length : at, 0, { field: 'logo', label: 'Logo', value: { url: l.url, image: `data:${mime};base64,${res.body.toString('base64')}` }, from: l.from, confidence: l.confidence });
      break;
    } catch {
      /* try the next one */
    }
  }

  let ai = false;
  if (o.tidier) {
    const tidy = await tidyWithAi(o.tidier, pages, suggestions, Math.max(4000, started + (o.totalMs ?? 20_000) - Date.now()));
    if (tidy) ({ suggestions, ai } = { suggestions: tidy, ai: true });
  }
  if (!suggestions.length && !found.staffNames) throw new WebsiteError('empty');
  return { url: home.url, pages: pages.map((p) => p.url), suggestions, staffNames: found.staffNames, svgLogo: found.svgLogo, ai };
}
