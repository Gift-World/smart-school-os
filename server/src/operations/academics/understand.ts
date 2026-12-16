import { isSection, structureFor, tidySections, SECTIONS, type Section } from './sections.js';
import { KENYA_COUNTIES } from '../../core/locale/countries.js';

/**
 * Turns what a person types or says ("We are a mixed day school, Grade 1 to 9, two streams East and
 * West, and we also teach French") into a short list of changes they can read and approve. Pure
 * functions: nothing is saved here, and no outside service is used.
 */
export type Change =
  | { op: 'name'; value: string }
  | { op: 'county'; value: string }
  | { op: 'sections'; value: Section[] }
  | { op: 'levels'; value: string[] }
  | { op: 'streams'; levels: string[] | 'all'; value: string[] }
  | { op: 'dayBoarding'; value: 'day' | 'boarding' | 'both' }
  | { op: 'ownership'; value: 'public' | 'private' | 'faith' | 'community' }
  | { op: 'learnerMix'; value: 'mixed' | 'boys' | 'girls' }
  | { op: 'subject.add'; name: string; department?: string | null; levels?: string[] }
  | { op: 'subject.remove'; name: string }
  | { op: 'department.add'; name: string; subjects?: string[] }
  | { op: 'department.remove'; name: string };
export interface Known { subjects: string[]; departments: string[]; levels: string[]; sections: string[] }

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, mbili: 2, tatu: 3, nne: 4 };
const tidyName = (s: string) =>
  s.trim().replace(/^(the|a|an|also|called|named|with|of|to)\s+/i, '').replace(/[.;:!?]+$/, '').replace(/\s+/g, ' ').trim();
const titled = (s: string) => (/[A-Z]/.test(s) ? s : s.replace(/(^|\s|&\s*)([a-z])(?=[a-z]{2})/g, (_m, a, b) => a + b.toUpperCase()));
const listOf = (s: string) =>
  s.split(/\s*(?:,|;|\/|\band\b|\bor\b|\bna\b|\bplus\b|\bthen\b|\+)\s*/i).map(tidyName).filter((x) => x.length > 0);
const plain = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

const ALIAS: Record<string, string[]> = {
  Mathematics: ['math', 'maths', 'hisabati'], 'Religious Education': ['cre', 'ire', 'religion'], 'Christian Religious Education': ['cre'], 'Islamic Religious Education': ['ire'],
  'Computer Science': ['computer', 'computers', 'computer studies'], 'Computer Studies': ['computer', 'computers', 'computer science'], 'Business Studies': ['business'], 'History & Citizenship': ['history'],
  'History & Government': ['history'], 'Social Studies': ['sst'], 'Science & Technology': ['science'], 'Integrated Science': ['science'], 'Physical Education': ['pe'], 'Kenyan Sign Language': ['ksl', 'sign language'],
  'Mandarin Chinese': ['chinese', 'mandarin'], 'Literature in English': ['literature'], 'Fine Arts': ['art', 'fine art'], 'Pre-Technical Studies': ['pretechnical', 'pre technical'],
};
/** The subject this school already has or can tick, or a tidy new name. */
export function matchName(raw: string, known: string[]): { name: string; known: boolean } {
  const w = plain(raw).replace(/\b(subject|learning area|unit|department|dept|lessons?)s?\b/g, '').trim();
  const hit = known.find((k) => plain(k) === w) ?? known.find((k) => ALIAS[k]?.includes(w)) ?? known.find((k) => w.length > 4 && (plain(k).startsWith(w) || plain(k) === `${w}s`));
  return hit ? { name: hit, known: true } : { name: titled(tidyName(raw.replace(/\b(subject|learning area|department|dept)s?\b/gi, ''))).slice(0, 60), known: false };
}

const ROMAN = (s: string) => WORDS[s] ?? Number(s);
const NUM = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';

function ranges(text: string) {
  const picked: string[] = [];
  const re = new RegExp(`\\b(pp|pre-?primary|grade|gredi|form|kidato|year|class|darasa)s?\\s*${NUM}\\s*(?:to|-|–|—|up to|until|through|hadi|mpaka)\\s*(pp|grade|gredi|form|kidato|year|class|darasa)?\\s*${NUM}`, 'gi');
  const word = (w: string) => (/^(pp|pre)/i.test(w) ? 'PP' : /^(form|kidato)/i.test(w) ? 'Form ' : /^year/i.test(w) ? 'Year ' : 'Grade ');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const a = word(m[1]), b = m[3] ? word(m[3]) : a, from = ROMAN(m[2].toLowerCase()), to = ROMAN(m[4].toLowerCase());
    if (a === 'PP' && b !== 'PP') {
      for (let i = from; i <= 2; i++) picked.push(`PP${i}`);
      for (let i = 1; i <= to; i++) picked.push(`${b}${i}`);
    } else for (let i = from; i <= to && i - from < 13; i++) picked.push(`${b}${i}`);
  }
  return picked;
}
function singles(text: string) {
  const out: string[] = [];
  for (const m of text.matchAll(new RegExp(`\\b(pp|grade|gredi|form|kidato|year)\\s*((?:${NUM}\\s*(?:,|and|&|na)?\\s*)+)`, 'gi')))
    for (const n of m[2].toLowerCase().match(new RegExp(NUM, 'gi')) ?? []) out.push(`${/^pp/i.test(m[1]) ? 'PP' : /^(form|kidato)/i.test(m[1]) ? 'Form ' : /^year/i.test(m[1]) ? 'Year ' : 'Grade '}${ROMAN(n)}`);
  return out;
}
const sectionOfLevel = (l: string): Section | null => {
  const n = Number(l.match(/\d+/)?.[0]);
  if (l.startsWith('PP')) return n <= 2 ? 'pre_primary' : null;
  if (l.startsWith('Grade')) return n < 1 || n > 12 ? null : n <= 6 ? 'primary' : n <= 9 ? 'junior' : 'senior';
  if (l.startsWith('Form')) return n >= 1 && n <= 4 ? 'forms' : null;
  return n < 1 || n > 13 ? null : n <= 6 ? 'cambridge_primary' : n <= 9 ? 'cambridge_lower' : n <= 11 ? 'cambridge_igcse' : 'cambridge_alevel';
};

function sectionsFrom(t: string, year: number): Section[] {
  const s = new Set<Section>();
  if (/\b(university|chuo kikuu)\b/.test(t)) return ['university'];
  if (/\b(tvet|polytechnic|vocational|technical (training )?institute|vtc)\b/.test(t)) return ['tvet'];
  if (/\b(teachers?'? college|medical college|training college)\b/.test(t) || (/\bcollege\b/.test(t) && !/\b(grade|primary|junior|senior|high school|form)\b/.test(t))) return ['college'];
  if (/\b(pre-?primary|pp1|pp2|ecde?|nursery|kindergarten|baby class)\b/.test(t)) s.add('pre_primary');
  if (/\bcomprehensive\b/.test(t)) ['pre_primary', 'primary', 'junior'].forEach((x) => s.add(x as Section));
  if (/(?<!pre[- ]?)\bprimary\b|\bshule ya msingi\b/.test(t)) s.add('primary');
  if (/\b(junior|jss)\b/.test(t)) s.add('junior');
  if (/\bsenior\b/.test(t)) s.add('senior');
  // "High school" or "secondary" today means Grade 10 and up, beside the last 8-4-4 class.
  if (/\b(high school|secondary|sekondari)\b/.test(t) && !/\b(junior|lower) secondary\b/.test(t)) {
    s.add('senior');
    if (year <= 2027) s.add('forms');
  }
  if (/\b8[- ]?4[- ]?4\b|\bkcse\b/.test(t) && year <= 2027) s.add('forms');
  if (/\b(cambridge|british|igcse|a[- ]levels?)\b/.test(t)) {
    const only = /\bonly (cambridge|british)\b|\b(international|british) school\b/.test(t) && !/\b(cbe|cbc)\b/.test(t);
    const prim = s.has('primary') || !(/\b(igcse|a[- ]levels?)\b/.test(t));
    if (only) s.clear();
    if (prim) ['cambridge_primary', 'cambridge_lower'].forEach((x) => s.add(x as Section));
    if (/\bigcse\b/.test(t) || only) s.add('cambridge_igcse');
    if (/\ba[- ]levels?\b/.test(t)) s.add('cambridge_alevel');
  }
  return SECTIONS.filter((x) => s.has(x));
}

const STOP = /\b(?:in|for|under|on|at|from|to|with|of)\b.*$/i;

export function understand(input: string, known: Known, year: number): Change[] {
  const text = input.replace(/\s+/g, ' ').trim().slice(0, 1500);
  const low = text.toLowerCase();
  const out: Change[] = [];
  const push = (c: Change) => { if (!out.some((x) => JSON.stringify(x) === JSON.stringify(c))) out.push(c); };

  // ── About the school
  const named = text.match(/(?:^|\b(?:[Ww]e are|[Ww]e're|[Tt]his is|called|named|[Nn]ame is|I run|I am from|[Ss]isi ni)\s+)((?:[A-Z][\w'’.-]*\s+){1,6}(?:School|Academy|College|University|Institute|Centre|Center|Schools))\b/);
  if (named && !/^((We|Add|Our|My|I)\b|(A|An|The)?\s*(Primary|Junior|Senior|High|Day|Boarding|Mixed|Private|Public|Girls|Boys|Catholic)\b)/.test(named[1])) push({ op: 'name', value: named[1].trim() });
  const county = KENYA_COUNTIES.find((c) => new RegExp(`\\b${c.replace(/[^a-z ]/gi, '.')}\\b`, 'i').test(named ? text.replace(named[1], '') : text));
  if (county) push({ op: 'county', value: county });
  if (/\bday (and|&|\/|or) boarding\b|\bboarding and day\b|\bboth day\b/.test(low)) push({ op: 'dayBoarding', value: 'both' });
  else if (/\b(boarding|boarders?|bweni)\b/.test(low) && !/\b(no|not|without) (a )?board/.test(low)) push({ op: 'dayBoarding', value: 'boarding' });
  else if (/\bday (school|scholars?|only|mixed)\b|\b(mixed|private|public|girls|boys) day\b|\bkutwa\b/.test(low)) push({ op: 'dayBoarding', value: 'day' });
  if (/\b(catholic|church|mission|islamic|muslim|christian|adventist|anglican|faith)\b/.test(low) && /\b(school|sponsor|owned|based|founded|run by)\b/.test(low) && !/religious education/.test(low)) push({ op: 'ownership', value: 'faith' });
  else if (/\b(private|binafsi)\b/.test(low)) push({ op: 'ownership', value: 'private' });
  else if (/\b(public|government|serikali)\b/.test(low)) push({ op: 'ownership', value: 'public' });
  else if (/\b(community|apbet|informal)\b.{0,12}\bschool\b/.test(low)) push({ op: 'ownership', value: 'community' });
  if (/\bmixed\b|\bboys (and|&) girls\b|\bgirls (and|&) boys\b/.test(low)) push({ op: 'learnerMix', value: 'mixed' });
  else if (/\bgirls'?\b/.test(low)) push({ op: 'learnerMix', value: 'girls' });
  else if (/\bboys'?\b/.test(low)) push({ op: 'learnerMix', value: 'boys' });

  // ── Departments and subjects: "add French under Languages", "create a Science department with Biology and Chemistry"
  let rest = text;
  const take = (re: RegExp, f: (m: RegExpMatchArray) => void) => { for (const m of [...rest.matchAll(re)]) { f(m); rest = rest.replace(m[0], ' . '); } };
  const subject = (raw: string) => matchName(raw, known.subjects);
  const dept = (raw: string) => matchName(raw, known.departments);
  const END = '(?=\\s*(?:[.;!?]|$|,?\\s*(?:and |then |also |na )?(?:add|create|make|remove|delete|drop|we |with \\w+ streams?|two |three |four )\\b))';
  const ADD = '(?:add|create|make|open|set ?up|start|include|we need|we have|there is|ongeza|tengeneza)';
  take(new RegExp(`\\b${ADD}\\s+(?:a |an |the |new )*(?:department|dept)\\s+(?:called |named |of |for )?([\\w&' -]{3,60}?)\\s+(?:with|that has|having|for|under it|:)\\s+(.{2,300}?)${END}`, 'gi'), (m) =>
    push({ op: 'department.add', name: dept(m[1]).name, subjects: listOf(m[2]).map((x) => subject(x).name) }));
  take(new RegExp(`\\b${ADD}\\s+(?:a |an |the |new )*([\\w&' -]{3,60}?)\\s+(?:department|dept|faculty)\\s+(?:with|that has|having|:)\\s+(.{2,300}?)${END}`, 'gi'), (m) =>
    push({ op: 'department.add', name: dept(m[1]).name, subjects: listOf(m[2]).map((x) => subject(x).name) }));
  take(new RegExp(`\\b${ADD}\\s+(?:the |new )*(?:these )?(?:departments|depts)\\s*:?\\s*(.{3,300}?)${END}`, 'gi'), (m) => listOf(m[1]).forEach((x) => push({ op: 'department.add', name: dept(x).name })));
  take(new RegExp(`\\b${ADD}\\s+(?:a |an |the |new )*([\\w&', -]{3,160}?)\\s+(?:departments?|depts?)\\b`, 'gi'), (m) => listOf(m[1]).forEach((x) => push({ op: 'department.add', name: dept(x).name })));
  take(/\b(?:remove|delete|drop|we (?:don't|do not|dont) have|ondoa)\s+(?:the |a )*([\w&', -]{3,160}?)\s+(?:departments?|depts?)\b/gi, (m) => listOf(m[1]).forEach((x) => push({ op: 'department.remove', name: dept(x).name })));
  take(new RegExp(`\\b(?:remove|delete|drop|no|we (?:don't|do not|dont) (?:offer|teach|have|do)|ondoa)\\s+(?:the |any )*(.{2,200}?)${END}`, 'gi'), (m) =>
    listOf(m[1].replace(STOP, '')).forEach((x) => { const s = subject(x); if (s.known) push({ op: 'subject.remove', name: s.name }); }));
  const LEVELWORD = /\b(grade|form|year|pp\d|class|streams?|boarding|day|school|primary|junior|senior|learners?|students?|teachers?|boys|girls|cambridge|igcse|department|8-?4-?4)\b/i;
  take(new RegExp(`\\b(?:add|create|include|offer|teach|we (?:also )?(?:offer|teach|do)|ongeza|tunafundisha)\\s+(?:the |a |new |also )*(?:subjects?|learning areas?|units?|courses?)?\\s*:?\\s*(.{2,400}?)${END}`, 'gi'), (m) => {
    const explicit = /\b(subject|learning area|unit|course)s?\b/i.test(m[0]);
    const under = m[1].match(/\b(?:under|in|into|to)\s+(?:the )?([\w&' -]{3,50}?)(?:\s+(?:department|dept))?$/i);
    const only = [...new Set([...ranges(m[1]), ...singles(m[1])])];
    const home = under && !LEVELWORD.test(under[1]) ? dept(under[1]) : null;
    for (const x of listOf(m[1].replace(/\b(?:under|in|into|for|to)\b.*$/i, ''))) {
      const s = subject(x);
      if (!s.known && (LEVELWORD.test(x) || x.split(' ').length > 5 || (!explicit && !home && !/^[A-Z]/.test(x)))) continue;
      push({ op: 'subject.add', name: s.name, department: home?.name ?? null, ...(only.length ? { levels: only } : {}) });
    }
  });

  // ── Streams: "two streams East and West", "Grade 4 has Blue and Green", "streams: A, B, C"
  const found: { levels: string[] | 'all'; value: string[] }[] = [];
  for (const m of rest.matchAll(/\b(?:((?:[Gg]rade|[Ff]orm|[Yy]ear|[Pp][Pp])\s*\d+[\w ,&-]*?)\s+(?:has|have|with|is)\s+)?(?:(\d|[Oo]ne|[Tt]wo|[Tt]hree|[Ff]our|[Ff]ive|[Ss]ix)\s+)?[Ss]treams?\b(?:\s+(?:each|per class|in each class|for each class|in every class))?\s*(?:called|named|are|is|:|-|,|\()?\s*((?:[A-Z0-9][\w]*)(?:\s*(?:,|and|&|na)\s*[A-Z0-9][\w]*)*)?/g)) {
    const names = m[3] ? listOf(m[3].replace(/&/g, ',')).filter((x) => x.length <= 20 && !/^(Grade|Form|Year|PP\d?|We|The|And|Each)$/i.test(x)) : [];
    const n = m[2] ? ROMAN(m[2].toLowerCase()) : 0;
    const value = names.length ? names : n > 1 && n <= 6 ? ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, n) : [];
    if (value.length) found.push({ levels: m[1] ? [...new Set([...ranges(m[1]), ...singles(m[1])])] : 'all', value });
  }
  for (const m of rest.matchAll(/\b((?:Grade|Form|Year|PP)\s*\d+)\s+(?:has|have|with)\s+((?:[A-Z][\w]*)(?:\s*(?:,|and|&)\s*[A-Z][\w]*)+)/g)) if (!/stream/i.test(m[0])) found.push({ levels: singles(m[1]), value: listOf(m[2].replace(/&/g, ',')) });
  // What was said about streams is not a list of the classes the school has.
  const classText = rest.replace(/\b(?:grade|form|year|pp)\s*\d+[\w ,&-]{0,30}?\s(?:has|have|with)\b/gi, ' . ');

  // ── Classes
  const about = classText.toLowerCase();
  const levels = [...new Set([...ranges(classText), ...singles(classText)])];
  const sections = new Set<Section>(sectionsFrom(about, year));
  levels.forEach((l) => { const s = sectionOfLevel(l); if (s) sections.add(s); });
  if (levels.length && !/\b(pre-?primary|pp1|nursery|comprehensive)\b/.test(about) && !levels.some((l) => l.startsWith('PP'))) sections.delete('pre_primary');
  // "Add Grade 10" means as well as, not instead of.
  const more = known.sections.length > 0 && /\b(add|also|open|start|include|plus|ongeza|pia)\b/.test(about);
  const tidy = tidySections(more && sections.size ? [...known.sections, ...sections] : [...sections]);
  if (tidy.length && JSON.stringify(tidy) !== JSON.stringify(tidySections(known.sections))) push({ op: 'sections', value: tidy });
  // "Grade 4 to 9" is less than the whole of primary: say exactly which classes.
  if (levels.length && tidy.length && !more) {
    const inSections = structureFor(tidy, year).levels;
    const whole = inSections.filter((l) => l.on || levels.includes(l.name)).map((l) => l.name);
    const want = inSections.filter((l) => levels.includes(l.name)).map((l) => l.name);
    const touched = new Set(want.map((n) => inSections.find((l) => l.name === n)!.section));
    const missing = whole.filter((n) => !want.includes(n) && touched.has(inSections.find((l) => l.name === n)!.section));
    if (want.length && missing.length) push({ op: 'levels', value: whole.filter((n) => !missing.includes(n)) });
  }

  found.forEach((f) => push({ op: 'streams', ...f }));
  return out;
}

/** Checks a list of changes from outside (the browser or a language model) before anyone sees it. */
export function cleanChanges(list: unknown): Change[] {
  if (!Array.isArray(list)) return [];
  const str = (v: unknown, max = 60) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const strs = (v: unknown, n = 40) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x)).filter(Boolean))].slice(0, n) : []);
  const oneOf = <T extends string>(v: unknown, all: readonly T[]) => (all as readonly string[]).includes(v as string) ? (v as T) : null;
  const out: Change[] = [];
  for (const c of list.slice(0, 60) as any[]) {
    const name = str(c?.name);
    switch (c?.op) {
      case 'name': case 'county': if (str(c.value, 120).length > 2) out.push({ op: c.op, value: str(c.value, 120) }); break;
      case 'sections': { const v = tidySections(strs(c.value).filter(isSection)); if (v.length) out.push({ op: 'sections', value: v }); break; }
      case 'levels': { const v = strs(c.value); if (v.length) out.push({ op: 'levels', value: v }); break; }
      case 'streams': { const v = strs(c.value, 12).filter((x) => x.length <= 20); if (v.length) out.push({ op: 'streams', levels: c.levels === 'all' || !Array.isArray(c.levels) ? 'all' : strs(c.levels), value: v }); break; }
      case 'dayBoarding': { const v = oneOf(c.value, ['day', 'boarding', 'both'] as const); if (v) out.push({ op: 'dayBoarding', value: v }); break; }
      case 'ownership': { const v = oneOf(c.value, ['public', 'private', 'faith', 'community'] as const); if (v) out.push({ op: 'ownership', value: v }); break; }
      case 'learnerMix': { const v = oneOf(c.value, ['mixed', 'boys', 'girls'] as const); if (v) out.push({ op: 'learnerMix', value: v }); break; }
      case 'subject.add': if (name.length > 1) out.push({ op: 'subject.add', name, department: str(c.department) || null, ...(Array.isArray(c.levels) && c.levels.length ? { levels: strs(c.levels) } : {}) }); break;
      case 'department.add': if (name.length > 1) out.push({ op: 'department.add', name, subjects: strs(c.subjects) }); break;
      case 'subject.remove': case 'department.remove': if (name.length > 1) out.push({ op: c.op, name }); break;
    }
  }
  return out;
}
