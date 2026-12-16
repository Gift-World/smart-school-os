import type { MiddlewareHandler } from 'hono';
import type { PublicEvent, PublicNews } from './store.js';

/**
 * The news box a school puts on its own website. It is the only thing here that other sites may
 * frame: a plain page with no scripts, no cookies, no forms, and only what was marked public.
 */
export const EMBED_PATH = '/api/public/embed/*';

/** Register before secureHeaders(), so it runs after it and can lift the framing ban for these pages alone. */
export const embedHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  if (c.res.status !== 200 || !c.res.headers.get('content-type')?.startsWith('text/html')) return;
  c.res.headers.delete('X-Frame-Options');
  c.res.headers.delete('Set-Cookie');
  c.res.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  c.res.headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors *");
};

export const escapeHtml = (s: string) => s.replace(/[&<>"'`]/g, (ch) => `&#${ch.charCodeAt(0)};`);

const WORDS = {
  en: { news: 'School news', events: 'Coming up', none: 'No news right now. Please check again soon.', more: 'More about us', day: 'en-KE' },
  sw: { news: 'Habari za shule', events: 'Yanayokuja', none: 'Hakuna habari kwa sasa. Tafadhali angalia tena baadaye.', more: 'Zaidi kutuhusu', day: 'sw-KE' },
};

const CSS = (color: string) => `
*{box-sizing:border-box}body{margin:0;padding:16px;font:15px/1.55 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#101b2d;background:#fff}
h2{font-size:17px;margin:0 0 10px;padding-left:10px;border-left:4px solid ${color}}h3{font-size:15px;margin:0}p{margin:4px 0 0;white-space:pre-line;overflow-wrap:anywhere;color:#475569}
time,small{display:block;font-size:13px;color:#64748b}article{padding:12px 0;border-top:1px solid #e4e9f1}article:first-of-type{border-top:0;padding-top:0}
ul{list-style:none;margin:0 0 18px;padding:0}li{display:flex;gap:12px;padding:8px 0;border-top:1px solid #e4e9f1}li:first-child{border-top:0}.d{flex:0 0 104px;color:${color}}a{color:${color};font-weight:600}`;

export function newsHtml(o: { school: string; color: string; timezone: string; news: PublicNews[]; events: PublicEvent[]; lang: 'en' | 'sw'; pageUrl: string | null }): string {
  const w = WORDS[o.lang];
  const e = escapeHtml;
  const color = /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : '#101b2d';
  const day = (d: string | Date, withYear = false) => {
    const dateOnly = typeof d === 'string' && d.length === 10;
    return new Intl.DateTimeFormat(w.day, { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: dateOnly ? 'UTC' : o.timezone }).format(new Date(dateOnly ? `${d}T12:00:00Z` : d));
  };
  const short = (s: string) => (s.length > 280 ? `${s.slice(0, 280).replace(/\s+\S*$/, '')}…` : s);
  const events = o.events
    .map((x) => {
      const when = e(day(x.startsOn)) + (x.endsOn !== x.startsOn ? ` – ${e(day(x.endsOn))}` : '');
      const where = x.location ? `<small>${e(x.location)}</small>` : '';
      return `<li><b class="d">${when}</b><span>${e(x.title)}${x.startsAt ? `, ${e(x.startsAt)}` : ''}${where}</span></li>`;
    })
    .join('');
  const news = o.news.map((n) => `<article><h3>${e(n.title)}</h3><time>${e(day(n.publishedAt, true))}</time><p>${e(short(n.body))}</p></article>`).join('');
  const parts = [
    events && `<h2>${w.events}</h2><ul>${events}</ul>`,
    news && `<h2>${w.news}</h2>${news}`,
    !events && !news && `<p>${w.none}</p>`,
    o.pageUrl && `<p><a href="${e(o.pageUrl)}" target="_blank" rel="noopener">${w.more}</a></p>`,
  ].filter(Boolean);
  return `<!doctype html><html lang="${o.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${e(o.school)}</title><style>${CSS(color)}</style></head><body>${parts.join('')}</body></html>`;
}
