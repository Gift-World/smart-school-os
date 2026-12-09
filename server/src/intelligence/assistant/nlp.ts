/**
 * Small, dependency-free language helpers for the built-in assistant: normalisation,
 * typo-tolerant keyword matching, and extraction of names, classes and dates.
 */
import { addDays } from '../../core/lib/time.js';

/** Words the intent rules listen for. Typos within edit distance 1–2 snap to these. */
export const VOCAB = [
  'absent', 'absentees', 'absence', 'absences', 'attendance', 'register', 'registers', 'present', 'missing', 'today', 'yesterday', 'tomorrow',
  'fee', 'fees', 'balance', 'balances', 'arrears', 'owing', 'outstanding', 'collect', 'collected', 'collection', 'collections', 'payments', 'payment', 'paid', 'revenue', 'received',
  'report', 'card', 'cards', 'results', 'performance', 'grades', 'marks', 'progress',
  'calendar', 'schedule', 'events', 'agenda', 'lessons', 'lesson', 'timetable', 'cover', 'uncovered', 'substitute', 'relief',
  'announcement', 'announcements', 'announce', 'notice', 'notices', 'draft', 'write', 'publish',
  'send', 'reminder', 'reminders', 'remind', 'message', 'messages', 'sms', 'text',
  'approve', 'decline', 'reject', 'leave', 'requests', 'request', 'pending',
  'acknowledge', 'insight', 'insights', 'attention', 'urgent', 'priorities', 'issues',
  'summarise', 'summarize', 'summary', 'explain', 'page', 'screen',
  'open', 'navigate', 'learners', 'learner', 'students', 'student', 'pupils', 'teachers', 'teacher', 'staff', 'parents', 'parent', 'guardians', 'classes',
  'week', 'month', 'term', 'friday', 'monday', 'tuesday', 'wednesday', 'thursday', 'saturday', 'sunday', 'settings', 'dashboard', 'overview', 'snapshot', 'finance',
  'children', 'child', 'daughter', 'son', 'kids', 'help', 'hello', 'transport', 'library', 'meals', 'kitchen', 'health', 'billing', 'roles', 'audit',
];
const VOCAB_SET = new Set(VOCAB);

export const STOPWORDS = new Set(
  `a an the is are was were be been am i me my mine we us our you your he she his her him they them their it its this that these those
   what whats which who whom whose how when where why can could would should will shall do does did done please pls kindly just show tell give
   list find get see view check look up for of to in on at by with about from and or but so if then than as any all some every each much many
   there here now today s ll ve re d t let lets want need needs like know whether also more most only very same other into onto out over
   school class grade form stream pp has have had not no yes ok okay hi hey hello thanks thank`.split(/\s+/),
);

export function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/'s\b/g, '')
    .replace(/[^a-z0-9\s\-/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshtein(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Snap a token to the vocabulary when it is a likely typo ("balanse" → "balance"). */
export function correct(token: string): string {
  if (token.length < 4 || VOCAB_SET.has(token) || STOPWORDS.has(token) || /\d/.test(token)) return token;
  const allowed = token.length >= 7 ? 2 : 1;
  let best = token;
  let bestD = allowed + 1;
  for (const w of VOCAB) {
    if (Math.abs(w.length - token.length) > allowed) continue;
    const d = levenshtein(token, w, allowed);
    if (d < bestD) {
      bestD = d;
      best = w;
    }
  }
  return bestD <= allowed ? best : token;
}

export interface Parsed {
  raw: string;
  text: string; // normalised, typo-corrected
  tokens: string[];
  set: Set<string>;
  originalTokens: string[];
}

export function parse(raw: string): Parsed {
  const originalTokens = normalize(raw).split(' ').filter(Boolean);
  const tokens = originalTokens.map(correct);
  // Light stemming so "absentees"/"balances" behave like their stems.
  const set = new Set<string>();
  for (const t of tokens) {
    set.add(t);
    if (t.endsWith('s') && t.length > 3) set.add(t.slice(0, -1));
  }
  return { raw, text: tokens.join(' '), tokens, set, originalTokens };
}

export const has = (p: Parsed, ...words: string[]) => words.some((w) => (w.includes(' ') ? ` ${p.text} `.includes(` ${w} `) : p.set.has(w)));

/** Tokens that may be a person's name: not vocabulary, not stopwords, not numbers. Capitalised words first. */
export function nameCandidates(p: Parsed, extraStop: string[] = []): string[] {
  const extra = new Set(extraStop);
  const capitalised = new Set(
    (p.raw.match(/\b[A-Z][a-z’'-]{2,}/g) ?? []).map((w) => normalize(w)),
  );
  const out: string[] = [];
  p.originalTokens.forEach((orig, i) => {
    const t = p.tokens[i];
    if (orig.length < 3 || /\d/.test(orig) || STOPWORDS.has(orig) || extra.has(orig) || extra.has(t)) return;
    if (VOCAB_SET.has(orig)) return;
    if (/^(grade|form|pp|year|blue|east|west|north|south|red|green|yellow|white)$/.test(orig)) return;
    if (!out.includes(orig)) out.push(orig);
  });
  return out.sort((a, b) => Number(capitalised.has(b)) - Number(capitalised.has(a)));
}

/** "Grade 8 Blue", "grade8", "form 2 east", "pp1" → { level: 'grade 8', stream: 'blue' }. */
export function classRef(raw: string): { level: string; stream?: string } | null {
  const s = normalize(raw);
  const m = s.match(/\b(grade|form|year|level|class|std|standard)\s*-?\s*(\d{1,2})\s*([a-z]+)?/) ?? s.match(/\b(pp)\s*([12])\s*([a-z]+)?/);
  if (!m) return null;
  const kind = m[1] === 'class' || m[1] === 'std' || m[1] === 'standard' ? 'grade' : m[1];
  const stream = m[3] && !STOPWORDS.has(m[3]) && !VOCAB_SET.has(m[3]) && !/^(and|on|for|with|parents|learners)$/.test(m[3]) ? m[3] : undefined;
  return { level: `${kind} ${m[2]}`.replace('pp ', 'pp'), stream };
}

export function matchClasses<T extends { name: string }>(classes: T[], ref: { level: string; stream?: string }): T[] {
  const norm = (n: string) => normalize(n).replace(/\bpp\s+(\d)/, 'pp$1');
  const byLevel = classes.filter((c) => {
    const n = norm(c.name);
    return n === ref.level || n.startsWith(ref.level + ' ');
  });
  if (!ref.stream) return byLevel;
  const exact = byLevel.filter((c) => norm(c.name).endsWith(' ' + ref.stream));
  if (exact.length) return exact;
  return byLevel.filter((c) => levenshtein(norm(c.name).split(' ').at(-1)!, ref.stream!, 1) <= 1);
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Resolve "on Friday", "tomorrow", "next Monday" to a date on or after today. */
export function resolveDay(p: Parsed, today: string): { date: string; word: string } | null {
  if (has(p, 'tomorrow')) return { date: addDays(today, 1), word: 'tomorrow' };
  if (has(p, 'today')) return { date: today, word: 'today' };
  const dow = new Date(today + 'T00:00:00Z').getUTCDay();
  for (const [i, w] of WEEKDAYS.entries()) {
    if (!p.set.has(w)) continue;
    let delta = (i - dow + 7) % 7;
    if (has(p, 'next') && delta === 0) delta = 7;
    return { date: addDays(today, delta), word: w };
  }
  return null;
}

export function longDate(date: string, locale = 'en-KE') {
  return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'));
}

export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Text after the first of the given marker words: "about sports day on Friday" → "sports day on Friday". */
export function after(raw: string, markers: string[]): string | null {
  const re = new RegExp(`\\b(?:${markers.join('|')})\\b[:\\s]+(.+)$`, 'i');
  const m = raw.match(re);
  return m ? m[1].trim().replace(/[.?!]+$/, '') : null;
}
