import { getCountry, normalizePhone } from '../../core/locale/countries.js';
import { findDates } from './dates.js';
import { contrastWithWhite, FIELD_LABEL, mapLink, ORDER, SETUP_FIELDS, socialLink, type Confidence, type FieldKey, type Suggestion, type Values, type WebEvent } from './fields.js';
import { parsePage, squash, type Line, type Page } from './html.js';

/**
 * Turns saved pages into suggestions. Pure: no network, no clock (pass `today`).
 * People are never suggested. Staff names are only counted, so the school can add them properly:
 * they have not agreed to be copied here.
 */
export interface Extraction {
  suggestions: Suggestion[];
  staffNames: number;
  /** Best first. The reader opens them and keeps the first real PNG, JPG or WebP. */
  logos: { url: string; confidence: Confidence; from: string }[];
  /** The only logo is an SVG file, which we do not take. */
  svgLogo: boolean;
}
export interface ExtractOptions { today: string; country?: string }

const SCHOOL_WORD = /\b(school|schools|academy|college|university|institute|polytechnic|primary|secondary|high|shule|kindergarten|seminary|centre|center|junior|boarding)\b/i;
const PERSON = /\b(?:Mr|Mrs|Ms|Miss|Dr|Prof|Rev|Fr|Sr|Bro|Eng|Madam|Mwl|Hon|Pastor|Bishop)\b\.?\s+(?!School|Secondary|High|Primary|Academy|Boys|Girls)(?:[A-Z]\.?\s+){0,2}[A-Z][a-z'’]+(?:\s+[A-Z][\w'’-]+){0,3}/;
const ROLE = /\b(teacher|principal|headteacher|head ?master|head ?mistress|head of|hod|bursar|secretary|matron|lecturer|dean|registrar|director|librarian|chaplain|nurse|accountant|tutor|mwalimu|manager)\b/i;
const FULL_NAME = /^(?:[A-Z][a-z'’]+|[A-Z]\.?)(?: (?:[A-Z][a-z'’]+|[A-Z]\.?)){1,3}$/;
export const mentionsPerson = (s: string) => PERSON.test(s);

export const STAFF_PAGE = /staff|teacher|administrat|management|board-of|faculty|our-team|leadership/i;
const JUNK = /\b(ignore|disregard|forget)\b.{0,40}\binstructions?\b|system prompt|cookie|copyright|©|all rights reserved|click here|javascript|privacy policy|lorem ipsum|powered by|add to cart|leave a reply|your email address/i;

const list = <T,>(x: T | T[] | undefined | null): T[] => (x == null ? [] : Array.isArray(x) ? x : [x]);
const str = (x: unknown) => (typeof x === 'string' ? squash(x) : '');
const sameHost = (a: string, b: string) => a.toLowerCase().replace(/^www\./, '') === b.toLowerCase().replace(/^www\./, '');
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const lastPart = (url: string) => safeDecode(url.split(/[?#]/)[0].split('/').pop() ?? '');
const fileName = (url: string) => lastPart(url).toLowerCase();
const fileTitle = (url: string) => squash(lastPart(url).replace(/\.(pdf|docx?)$/i, '').replace(/[-_+]+/g, ' '));

function organisations(p: Page): any[] {
  const out: any[] = [];
  const walk = (x: any, depth: number) => {
    if (!x || typeof x !== 'object' || depth > 4 || out.length > 20) return;
    if (Array.isArray(x)) return x.slice(0, 50).forEach((y) => walk(y, depth + 1));
    if (list(x['@type']).some((t) => /Organization|School|College|University|LocalBusiness/i.test(String(t)))) out.push(x);
    if (x['@graph']) walk(x['@graph'], depth + 1);
  };
  p.jsonld.forEach((j) => walk(j, 0));
  return out;
}

function cut(s: string, max: number) {
  if (s.length <= max) return s;
  const part = s.slice(0, max - 1);
  const stop = Math.max(part.lastIndexOf('. '), part.lastIndexOf('! '), part.lastIndexOf('? '));
  return stop > max * 0.4 ? part.slice(0, stop + 1) : `${part.slice(0, Math.max(part.lastIndexOf(' '), max * 0.5))}…`;
}
const unquote = (s: string) => s.replace(/^[\s"'“”‘’«»*:–—-]+|[\s"'“”‘’«»*–—-]+$/g, '');

/** "Our Mission" as a heading with the words below it, or "Mission: …" on one line. */
function labelled(lines: Line[], word: string, max: number): string | null {
  const start = `^(?:(?:our|the|school|college|university)\\s+){0,2}${word}(?: statement)?`;
  const alone = new RegExp(`${start}\\s*[:.–—-]?$`, 'i');
  const inline = new RegExp(`${start}\\s*(?:[:–—-]\\s*|\\s+is\\s+)(.{4,})$`, 'i');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.nav || l.text.length > 1500) continue;
    const m = inline.exec(l.text);
    if (m) return cut(unquote(m[1]), max);
    if (!alone.test(l.text)) continue;
    const next = lines.slice(i + 1, i + 4).find((x) => !x.nav);
    if (next && next.text.length >= 6 && !(next.level && next.level <= 3) && !/^(our |the )?(mission|vision|motto|core values|about|history)\b.{0,12}$/i.test(next.text)) return cut(unquote(next.text), max);
  }
  return null;
}

const CLUBS = ['Scouts', 'Girl Guides', 'Drama', 'Debate', 'Journalism', 'Red Cross', 'President’s Award', 'Young Farmers', '4K Club', 'Music', 'Chess', 'Wildlife', 'Environment', 'Christian Union', 'YCS', 'Science', 'Mathematics', 'Law', 'Swimming', 'Robotics', 'Coding', 'St John Ambulance', 'Peer Counselling', 'Rotaract', 'Interact'];
const SUBJECTS = ['Mathematics', 'English', 'Kiswahili', 'Biology', 'Chemistry', 'Physics', 'History', 'Geography', 'Christian Religious Education', 'Islamic Religious Education', 'Hindu Religious Education', 'Business Studies', 'Agriculture', 'Computer Studies', 'Computer Science', 'Home Science', 'Art and Design', 'Music', 'French', 'German', 'Arabic', 'Integrated Science', 'Pre-Technical Studies', 'Social Studies', 'Creative Arts and Sports', 'Environmental Activities', 'Literature in English', 'Physical Education', 'Building Construction', 'Woodwork', 'Electricity', 'Kenyan Sign Language'];
const SUBJECT_ALSO: Record<string, RegExp> = { Mathematics: /\bmath(s|ematics)?\b/i, 'Christian Religious Education': /\bC\.?R\.?E\b|christian religious/i, 'Islamic Religious Education': /\bI\.?R\.?E\b|islamic religious/i, 'Hindu Religious Education': /\bH\.?R\.?E\b|hindu religious/i };
const EVENT_WORD = /\b(term|semester|opening|closing|opens|closes|half[- ]?term|mid[- ]?term|visiting|prize[- ]giving|sports day|parents|open day|academic (day|clinic)|agm|annual general|exams?|examinations?|kcse|kpsea|kjsea|holidays?|graduation|orientation|reporting|intake|clinic|fun day|music festival|thanksgiving|alumni|trip|tour)\b/i;

export function eventKind(t: string): WebEvent['kind'] {
  if (/half[- ]?term|mid[- ]?term break|holiday/i.test(t)) return 'holiday';
  if (/\bparents|academic (day|clinic)|visiting/i.test(t)) return 'parents_day';
  if (/exam|kcse|kpsea|kjsea/i.test(t)) return 'exam';
  if (/sports|games/i.test(t)) return 'sports';
  if (/agm|annual general|meeting/i.test(t)) return 'meeting';
  if (/\btrip|\btour/i.test(t)) return 'trip';
  if (/\bterm|semester|opening|closing|opens|closes|reporting/i.test(t)) return 'term';
  return 'other';
}

/** WordPress, Elementor and Bootstrap put their own palette on every site: those colours say nothing about the school. */
const STOCK = new Set('cf2e2e ff6900 fcb900 7bdcb5 00d084 8ed1fc 0693e3 abb8c3 f78da7 9b51e0 32373c 6ec1e4 54595f 7a7a7a 61ce70 cc3366 0073aa 007cba 1e73be 3b5998 1877f2 25d366 1da1f2 007bff 0d6efd 28a745 dc3545 ffc107 17a2b8 6c757d 2271b1 135e96'.split(' ').map((c) => `#${c}`));
function usable(hex: string | undefined): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((hex ?? '').trim());
  if (!m) return null;
  const h = `#${m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]}`.toLowerCase();
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const vivid = Math.max(r, g, b) - Math.min(r, g, b) >= 40;
  return vivid && !STOCK.has(h) && contrastWithWhite(h) >= 3.5 ? h : null;
}

/** "MWANGAZA HIGH SCHOOL" → "Mwangaza High School" */
const properCase = (s: string) =>
  s === s.toUpperCase()
    ? s.toLowerCase().replace(/(^|[\s'’.-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/ (Of|And|The|For) /g, (w) => w.toLowerCase()).replace(/(['’])S\b/g, '$1s')
    : s;

export function extract(raw: { url: string; html: string }[], o: ExtractOptions): Extraction {
  const pages = raw.map((r) => parsePage(r.url, r.html));
  const home = pages[0];
  if (!home) return { suggestions: [], staffNames: 0, logos: [], svgLogo: false };
  const got = new Map<FieldKey, Suggestion>();
  const put = <K extends FieldKey>(field: K, value: Values[K] | null | undefined | '', from: string, confidence: Confidence) => {
    if (value == null || value === '' || (Array.isArray(value) && !value.length) || got.has(field)) return;
    got.set(field, { field, label: FIELD_LABEL[field], value, from, confidence, ...(SETUP_FIELDS.includes(field) ? { setup: true } : {}) });
  };
  const country = getCountry(o.country);
  const orgs = pages.flatMap((p) => organisations(p).map((org) => ({ org, from: p.url })));
  const path = (p: Page) => new URL(p.url).pathname;
  const first = (re: RegExp) => [...pages].sort((a, b) => Number(re.test(path(b))) - Number(re.test(path(a))));
  const about = pages.find((p) => /about|history|who-we-are/i.test(path(p))) ?? null;
  const aboutFirst = about ? [about, ...pages.filter((p) => p !== about)] : pages;
  const contactFirst = first(/contact/i);

  // ───── Name
  const clean = (s: string) =>
    squash(s.replace(/^(welcome to|home of|karibu)\s+(the\s+)?/i, '').replace(/\b(official website|official site|home ?page|website)\b/gi, '')).replace(/^[\s|–—:·-]+|[\s|–—:·.!-]+$/g, '');
  const names: { v: string; c: Confidence; from: string }[] = [
    ...orgs.map(({ org, from }) => ({ v: clean(str(org.name)), c: 'high' as const, from })),
    { v: clean(home.meta['og:site_name'] ?? ''), c: 'high' as const, from: home.url },
    ...home.title.split(/\s[–—»·:-]\s|\s*\|\s*/).map((v) => ({ v: clean(v), c: 'medium' as const, from: home.url })),
    ...home.lines.filter((l) => l.level === 1).map((l) => ({ v: clean(l.text), c: 'medium' as const, from: home.url })),
  ].filter((n) => n.v.length >= 4 && n.v.length <= 90 && !/^(home|index|about|untitled)\b/i.test(n.v));
  const best = names.find((n) => SCHOOL_WORD.test(n.v)) ?? names.find((n) => n.c === 'high');
  if (best) put('name', properCase(best.v), best.from, SCHOOL_WORD.test(best.v) ? best.c : 'low');
  const name = best?.v ?? '';

  // ───── Motto, mission, vision
  for (const { org, from } of orgs) if (str(org.slogan)) put('motto', cut(str(org.slogan), 160), from, 'high');
  for (const p of aboutFirst) {
    const motto = labelled(p.lines, 'motto', 160);
    if (motto && motto.length >= 3 && !mentionsPerson(motto)) put('motto', motto, p.url, 'high');
    for (const k of ['mission', 'vision'] as const) {
      const v = labelled(p.lines, k, 600);
      if (v && v.length >= 15 && !mentionsPerson(v)) put(k, v, p.url, 'high');
    }
  }

  // ───── About: the first proper paragraphs, never a letter from a named person
  const statements = [got.get('mission')?.value, got.get('vision')?.value];
  for (const p of aboutFirst) {
    const paras = p.lines
      .filter((l) => !l.nav && !l.foot && !l.level && l.text.length >= 90 && /[.!]/.test(l.text) && !JUNK.test(l.text) && !mentionsPerson(l.text) && !/\b(I|my|me|dear)\b/.test(l.text) && !statements.includes(l.text) && !/^(our )?(mission|vision)\b/i.test(l.text))
      .map((l) => l.text);
    const two = paras.slice(0, 2).join('\n\n');
    if (paras.length) put('about', two.length <= 700 ? two : cut(paras[0], 700), p.url, p === about ? 'high' : 'medium');
  }
  const desc = home.meta.description || home.meta['og:description'] || '';
  if (desc.length >= 50 && !mentionsPerson(desc) && !JUNK.test(desc)) put('about', cut(desc, 700), home.url, 'medium');

  // ───── Phones, WhatsApp, email
  const mobiles = new Map<string, { from: string; c: Confidence }>();
  const desks = new Map<string, string>();
  const addPhone = (rawNo: string, from: string, c: Confidence) => {
    const e164 = normalizePhone(rawNo, country.code);
    if (e164) {
      if (!mobiles.has(e164)) mobiles.set(e164, { from, c });
      return;
    }
    const digits = rawNo.replace(/[^\d+]/g, '').replace(/^\+?254(?=\d{7,9}$)/, '0');
    if (country.code === 'KE' && /^0(20|[4-6]\d)\d{5,7}$/.test(digits) && !desks.has(digits)) desks.set(digits, from);
  };
  for (const { org, from } of orgs) for (const t of [...list(org.telephone), ...list(org.contactPoint).map((x: any) => x?.telephone)]) if (str(t)) addPhone(str(t), from, 'high');
  for (const p of contactFirst) for (const l of p.links) if (/^tel:/i.test(l.href)) addPhone(safeDecode(l.href.slice(4)), p.url, 'high');
  for (const p of contactFirst)
    for (const l of p.lines) {
      const t = l.text.slice(0, 800).replace(/p\.?\s*o\.?\s*box[^a-z|/]{0,30}/gi, ' ');
      if (!/\d{3}/.test(t) || /paybill|pay bill|account|till|business no/i.test(t)) continue;
      const sure = /contact/i.test(path(p)) || /\b(tel|telephone|phone|call|cell|mobile)\b/i.test(t);
      for (const m of t.matchAll(/(?:\+|\b)(?:254|0)\(?[\d\s().-]{7,15}\d/g)) addPhone(m[0], p.url, sure ? 'high' : 'medium');
    }
  const [main, ...more] = [...mobiles];
  if (main) put('phone', main[0], main[1].from, main[1].c);
  put('otherPhones', [...more.map(([n]) => n), ...desks.keys()].slice(0, 4), more[0]?.[1].from ?? [...desks.values()][0] ?? home.url, 'medium');

  for (const p of pages)
    for (const l of p.links) {
      const m = /^https?:\/\/(?:wa\.me\/|(?:api|web)\.whatsapp\.com\/send\/?\?(?:[^#]*&)?phone=)(?:\+|%2B)?(\d{9,15})/i.exec(l.href);
      const n = m && (normalizePhone(m[1], country.code) ?? normalizePhone(`+${m[1]}`, country.code));
      if (n) put('whatsapp', n, p.url, 'high');
    }

  const site = new URL(home.url).hostname.replace(/^www\./, '');
  const emails = new Map<string, { from: string; score: number }>();
  const addEmail = (e: string, from: string, base: number) => {
    const v = e.trim().toLowerCase();
    if (!/^[a-z0-9._%+-]{1,40}@[a-z0-9-]+(\.[a-z0-9-]+){1,4}$/.test(v) || /\.(png|jpe?g|gif|webp|svg)$|@example\.|@sentry|wixpress|yourdomain|@domain\.com/.test(v)) return;
    const score = base + (v.endsWith(`@${site}`) ? 3 : 0) + (/^(info|admin|office|school|principal|admission|contact|enquir|inquir|mail|hello|secretary)/.test(v) ? 3 : 0);
    if ((emails.get(v)?.score ?? -1) < score) emails.set(v, { from, score });
  };
  for (const { org, from } of orgs) if (str(org.email)) addEmail(str(org.email).replace(/^mailto:/i, ''), from, 3);
  for (const p of contactFirst) {
    for (const l of p.links) if (/^mailto:/i.test(l.href)) addEmail(safeDecode(l.href.slice(7).split('?')[0]), p.url, 2);
    for (const l of p.lines) if (l.text.includes('@')) for (const m of l.text.slice(0, 1000).matchAll(/[a-z0-9._%+-]{1,40}@[a-z0-9.-]{3,60}/gi)) addEmail(m[0].replace(/\.+$/, ''), p.url, 1);
  }
  const mail = [...emails].sort((a, b) => b[1].score - a[1].score)[0];
  if (mail) put('email', mail[0], mail[1].from, mail[1].score >= 4 ? 'high' : 'medium');

  // ───── Where it is
  for (const p of contactFirst)
    for (const l of p.lines) {
      const m = /\bP\.?\s*O\.?\s*Box\.?:?\s*(\d{1,6})\s*(?:[-–,]\s*)?(\d{5})?\b[\s,.–-]*([a-z][a-z'’]+(?:\s[a-z][a-z'’]+)?)?/i.exec(l.text.slice(0, 800));
      if (!m) continue;
      const town = (m[3] ?? '').replace(/\s*\b(tel|telephone|phone|email|kenya|cell|mobile|call|website)\b.*$/i, '').trim();
      put('postalAddress', `P.O. Box ${m[1]}${m[2] ? `-${m[2]}` : ''}${town ? `, ${properCase(town)}` : ''}`, p.url, 'high');
    }
  if (country.regions) {
    const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
    const find = (text: string, county: boolean) =>
      country.regions!.find((r) => new RegExp(`\\b${r.replace(/['’]/g, "['’]?").replace(/[- ]/g, '[- ]')}${county ? '\\s+county' : ''}\\b`, 'i').test(text));
    const words = (p: Page) => p.lines.filter((l) => !l.nav && l.text.length < 1000).map((l) => l.text).join('\n');
    for (const { org, from } of orgs) for (const a of list(org.address)) if (str(a?.addressRegion)) put('county', country.regions.find((r) => key(r) === key(str(a.addressRegion).replace(/county/i, ''))), from, 'high');
    for (const p of contactFirst) put('county', find(words(p), true), p.url, 'high');
    const box = got.get('postalAddress');
    if (box) put('county', find(String(box.value), false), box.from, 'medium');
    for (const p of contactFirst) if (/contact/i.test(path(p))) put('county', find(words(p), false), p.url, 'low');
  }
  for (const p of contactFirst) for (const l of p.links) if (!/\/embed/.test(l.href)) put('mapUrl', mapLink(l.href), p.url, 'high');

  // ───── What kind of school
  const everything = pages.map((p) => ({ from: p.url, text: `${p.lines.map((l) => l.text).join('\n')}\n${p.title}\n${p.meta.description ?? ''}` }));
  const seen = (re: RegExp) => everything.find((e) => re.test(e.text))?.from;
  const say = <K extends 'dayBoarding' | 'learnerMix' | 'ownership'>(field: K, value: Values[K], re: RegExp, c: Confidence) => {
    const from = seen(re);
    if (from) put(field, value, from, c);
  };
  say('dayBoarding', 'both', /\bday\s*(?:and|&|\/|,)\s*boarding\b|\bboarding\s*(?:and|&|\/)\s*day\b/i, 'high');
  say('dayBoarding', 'boarding', /\bboarding (?:school|secondary|primary|high)\b|\bfully boarding\b|\b(?:boys|girls|mixed) boarding\b/i, 'medium');
  say('dayBoarding', 'day', /\bday (?:school|secondary|primary)\b/i, 'medium');
  const girls = /\bgirls['’]?\b/i.test(name), boys = /\bboys['’]?\b/i.test(name);
  if (girls !== boys) put('learnerMix', girls ? 'girls' : 'boys', home.url, 'high');
  say('learnerMix', 'mixed', /\bmixed (?:day|boarding|school|secondary|primary|gender)\b|\bco-?ed(?:ucational)?\b|\bboth boys and girls\b/i, 'medium');
  say('ownership', 'faith', /\b(?:sponsored|owned|founded|run) by the [^.\n]{0,60}\b(?:church|diocese|archdiocese|mosque|catholic|sisters)\b|\b(?:catholic|christian|adventist|islamic|anglican) (?:school|secondary|primary|high|sponsored)\b/i, 'medium');
  say('ownership', 'private', /\bprivate (?:mixed |day |boarding |primary |secondary |christian |and |& )*(?:school|secondary|primary|university|college|institution|academy)\b/i, 'medium');
  say('ownership', 'public', /\b(?:public|national|extra-county|sub-county|county) (?:mixed |day |boarding |and |& |girls['’]? |boys['’]? )*(?:school|secondary|primary|university|college|institution)\b/i, 'medium');

  const sections: string[] = [];
  const add = (key: string, re: RegExp) => {
    if (seen(re)) sections.push(key);
  };
  if (/\buniversity\b/i.test(name)) sections.push('university');
  else if (/\b(tvet|polytechnic|technical (?:training|institute)|vocational)\b/i.test(name)) sections.push('tvet');
  else if (/\bcollege\b/i.test(name) && !seen(/\bform (?:[1-4]|one|two|three|four)\b|\bgrade \d/i)) sections.push('college');
  else {
    add('pre_primary', /\bPP\s?[12]\b|\bpre-?primary\b|\bkindergarten\b|\bnursery\b|\bplay ?group\b|\bECDE?\b/i);
    add('primary', /\bgrade [1-6]\b|\b(?:lower|upper) primary\b|\bprimary (?:school|section)\b/i);
    add('junior', /\bjunior (?:school|secondary)\b|\bgrade [789]\b/i);
    add('senior', /\bsenior (?:school|secondary)\b|\bgrade 1[0-2]\b/i);
    add('forms', /\bform (?:[1-4]|one|two|three|four)\b|\bKCSE\b|\b8-4-4\b/i);
    add('cambridge_primary', /\bcambridge primary\b/i);
    add('cambridge_lower', /\bcambridge lower secondary\b/i);
    add('cambridge_igcse', /\bIGCSE\b/);
    add('cambridge_alevel', /\bA[- ][Ll]evels?\b/);
  }
  put('sections', sections, home.url, 'medium');

  // ───── Subjects, departments, clubs
  const academicFirst = first(/academ|curricul|subject|department/i);
  for (const p of academicFirst) {
    const text = p.lines.filter((l) => !l.nav && l.text.length < 400).map((l) => l.text).join('\n');
    const hit = SUBJECTS.filter((s) => (SUBJECT_ALSO[s] ?? new RegExp(`\\b${s.replace(/ and /, ' (?:and|&) ')}\\b`, 'i')).test(text));
    if (hit.length >= 4) put('subjects', hit, p.url, 'medium');
  }
  const deps = new Map<string, string>(), clubs = new Map<string, string>();
  let depFrom = '', clubFrom = '';
  const keep = (m: Map<string, string>, v: string) => {
    const t = properCase(squash(v)).replace(/^./, (c) => c.toUpperCase());
    if (m.size < 20 && !m.has(t.toLowerCase())) m.set(t.toLowerCase(), t);
  };
  for (const p of pages)
    for (const l of p.lines) {
      if (l.text.length > 80 || mentionsPerson(l.text)) continue;
      const d = /^(?:the\s+|our\s+)?([a-z][a-z,&' -]{2,40}?)\s+department$/i.exec(l.text)?.[1] ?? /^department of ([a-z][a-z,&' -]{2,40})$/i.exec(l.text)?.[1];
      if (d && !/^(head of|by|academic|all|each|every|contact|this|meet).*$/i.test(d)) {
        keep(deps, d);
        depFrom ||= p.url;
      }
      const c = /^(?:the\s+|our\s+)?([a-z][a-z,&'’ -]{2,30}?)\s+(?:club|society)$/i.exec(l.text)?.[1];
      if (c && !/^(join|the|our|a)\b/i.test(c)) {
        keep(clubs, c);
        clubFrom ||= p.url;
      }
    }
  for (const p of pages) {
    const at = p.lines.findIndex((l) => l.level > 0 && /\bclubs?\b|societies|co-?curricular/i.test(l.text));
    if (at < 0) continue;
    for (const l of p.lines.slice(at + 1, at + 25)) {
      if (l.text.length > 300) continue;
      for (const c of CLUBS)
        if (new RegExp(`\\b${c.replace('’', "['’]")}\\b`, 'i').test(l.text) && ![...clubs.keys()].some((k) => k.includes(c.toLowerCase()))) {
          keep(clubs, c);
          clubFrom ||= p.url;
        }
    }
  }
  put('departments', [...deps.values()], depFrom, 'medium');
  put('clubs', [...clubs.values()], clubFrom, 'medium');

  // ───── Dates still to come
  const events = new Map<string, WebEvent>();
  let eventsFrom = '';
  for (const p of pages)
    p.lines.forEach((l, i) => {
      if (l.text.length > 180 || events.size >= 20 || !/20\d\d/.test(l.text)) return;
      const d = findDates(l.text);
      if (!d || d.endsOn < o.today) return;
      const before = p.lines[i - 1]?.text ?? '';
      const own = d.rest.length >= 3 && EVENT_WORD.test(d.rest);
      const title = squash(own ? d.rest : EVENT_WORD.test(before) && before.length <= 90 && !/20\d\d/.test(before) ? before : '').replace(/[\s:–—-]+$/, '');
      if (title.length < 3 || title.length > 120 || mentionsPerson(title)) return;
      events.set(`${d.startsOn}|${title.toLowerCase()}`, { title, startsOn: d.startsOn, endsOn: d.endsOn, kind: eventKind(title) });
      eventsFrom ||= p.url;
    });
  put('events', [...events.values()].sort((a, b) => a.startsOn.localeCompare(b.startsOn)), eventsFrom, 'medium');

  // ───── Fee files and social pages
  const fees = new Map<string, { title: string; url: string }>();
  const social: Record<string, string> = {};
  let feeFrom = '', socialFrom = '';
  const addSocial = (href: string, from: string) => {
    const s = socialLink(href);
    if (s && !social[s.site]) {
      social[s.site] = s.url;
      socialFrom ||= from;
    }
  };
  for (const { org, from } of orgs) for (const u of list(org.sameAs)) addSocial(str(u), from);
  for (const p of pages)
    for (const l of p.links) {
      addSocial(l.href, p.url);
      if (fees.size < 6 && /^https?:\/\//.test(l.href) && l.href.length <= 500 && /\.(pdf|docx?)(\?|$)/i.test(l.href) && /\bfees?\b/i.test(`${l.text} ${fileTitle(l.href)}`)) {
        fees.set(l.href, { title: (/\bfee/i.test(l.text) ? l.text : fileTitle(l.href)).slice(0, 100), url: l.href });
        feeFrom ||= p.url;
      }
    }
  put('feeLinks', [...fees.values()], feeFrom, 'high');
  if (Object.keys(social).length) put('socials', social, socialFrom, 'high');

  // ───── Colour
  for (const p of pages) for (const k of ['theme-color', 'msapplication-tilecolor']) put('color', usable(p.meta[k]), p.url, 'medium');
  for (const m of home.css.matchAll(/--([a-z0-9-]{2,60}):\s{0,9}(#[0-9a-f]{3,6})\b/gi)) if (/primary|brand|main|accent|theme/i.test(m[1])) put('color', usable(m[2]), home.url, 'medium');
  const freq = new Map<string, number>();
  for (const m of home.css.matchAll(/(?:color|background):\s{0,9}(#[0-9a-f]{3,6})\b/gi)) {
    const h = usable(m[1]);
    if (h) freq.set(h, (freq.get(h) ?? 0) + 1);
  }
  const top = [...freq].sort((a, b) => b[1] - a[1])[0];
  if (top && top[1] >= 3) put('color', top[0], home.url, 'low');

  // ───── Logo
  const logos: Extraction['logos'] = [];
  let svg = false;
  const addLogo = (url: string, confidence: Confidence, from: string) => {
    if (!/^https?:\/\//.test(url) || logos.some((l) => l.url === url)) return;
    if (/\.svgz?(\?|$)/i.test(url)) svg = true;
    else logos.push({ url, confidence, from });
  };
  for (const { org, from } of orgs)
    for (const l of list(org.logo)) {
      try {
        addLogo(new URL(str((l as any)?.url ?? l), from).href, 'high', from);
      } catch {
        /* not a link */
      }
    }
  const others = /partner|sponsor|facebook|kuccps|knec|ministry|whatsapp|powered|client|award/;
  for (const inHeader of [true, false])
    for (const p of pages)
      for (const x of p.pictures) {
        const words = `${x.hint} ${x.alt.toLowerCase()} ${fileName(x.src)}`;
        if (x.header === inHeader && /logo|crest|badge/.test(words) && !others.test(words)) addLogo(x.src, inHeader ? 'high' : 'medium', p.url);
      }
  for (const icon of home.icons) if (/apple-touch/.test(icon.rel)) addLogo(icon.href, 'low', home.url);

  // ───── People: counted, never copied
  const people = new Set<string>();
  for (const p of pages) {
    if (!STAFF_PAGE.test(`${path(p)} ${p.title.replace(/\s/g, '-')}`)) continue;
    p.lines.forEach((l, i) => {
      if (l.nav || l.text.length > 200) return;
      const m = PERSON.exec(l.text);
      const next = p.lines[i + 1]?.text ?? '';
      if (m) people.add(m[0].replace(/\./g, '').toLowerCase());
      else if (FULL_NAME.test(l.text) && !SCHOOL_WORD.test(l.text) && !ROLE.test(l.text) && next.length < 80 && ROLE.test(next)) people.add(l.text.toLowerCase());
    });
  }

  return { suggestions: ORDER.flatMap((k) => got.get(k) ?? []), staffNames: people.size, logos: logos.slice(0, 6), svgLogo: svg && !logos.some((l) => l.confidence !== 'low') };
}

/** Same-site pages worth opening after the home page, most useful first. */
const WORTH: RegExp[] = [/about|history|who-we-are|profile/i, /contact|reach-us|find-us/i, /admission|apply|join-us|enrol/i, /academ|curricul|subject|department|programme|course/i, /\bfees?\b/i, /calendar|event|term-dates|news/i, STAFF_PAGE, /gallery|club|co-?curricular|activities/i];
export function linksToRead(url: string, html: string, max: number): string[] {
  const host = new URL(url).hostname;
  const self = url.replace(/[?#].*$/, '').replace(/\/$/, '');
  const pool = new Map<string, string>();
  for (const l of parsePage(url, html).links) {
    let u: URL;
    try {
      u = new URL(l.href);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || !sameHost(u.hostname, host) || u.port || u.username) continue;
    if (/\.(pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|webp|svg|zip|mp4|mp3|xml|ics|css|js)$/i.test(u.pathname) || /\/(wp-admin|wp-login|login|logout|cart|feed|tag|author)\b/i.test(u.pathname)) continue;
    u.hash = '';
    if (u.href.length > 300 || u.href.replace(/\/$/, '') === self || /[?&](replytocom|add-to-cart|share)=/.test(u.search)) continue;
    if (!pool.has(u.href)) pool.set(u.href, l.text);
  }
  const out: string[] = [];
  for (const re of WORTH) {
    if (out.length >= max) break;
    const hit = [...pool].filter(([h, t]) => !out.includes(h) && re.test(`${new URL(h).pathname}${new URL(h).search} ${t.slice(0, 60)}`)).sort((a, b) => a[0].length - b[0].length)[0];
    if (hit) out.push(hit[0]);
  }
  return out;
}
