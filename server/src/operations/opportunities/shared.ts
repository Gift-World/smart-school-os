import { z } from 'zod';
import { withSystem, type Tx } from '../../core/db/client.js';
import { demoLoginEnabled } from '../../core/identity/context.js';
import { HttpError, zDate } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { runWithLocale } from '../../core/locale/context.js';
import type { Permission } from '../../core/authz/permissions.js';

/**
 * Support & jobs: what every file here shares. The rule that matters most is in checkText():
 * nothing published about a learner may say who the learner is.
 */

/** False until migration 0037 is applied; everything else in the app keeps working. */
let ready = false;
export async function opportunitiesReady(tx: Tx): Promise<boolean> {
  if (!ready) ready = (await tx.query<{ ok: boolean }>(`select to_regclass('opportunity_reports') is not null as ok`)).rows[0].ok;
  return ready;
}
export async function needReady(tx: Tx) {
  if (!(await opportunitiesReady(tx))) throw new HttpError(503, 'This needs database update 0037.');
}

export const SUPPORT_PERMS: Permission[] = ['institution.manage', 'students.manage', 'finance.manage'];
export const JOB_PERMS: Permission[] = ['staff.manage'];

export const NEED_KINDS = ['fees', 'uniform', 'shoes', 'books', 'meals', 'sanitary_towels', 'transport', 'boarding', 'desks', 'water', 'building', 'equipment', 'other'] as const;

/** JSON columns come back parsed or as text, depending on the driver. */
export const asJson = <T = any,>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;

export const zLine = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
export const zDay = z.union([zDate, z.literal('')]).nullish().transform((v) => v || null);
export const zLines = (n: number, each = 160) =>
  z.array(z.string().trim().max(each)).max(n, `At most ${n} lines`).default([]).transform((v) => [...new Set(v.filter(Boolean))]);
export const zConsent = z.object({
  by: z.string({ required_error: 'Who agreed?' }).trim().min(3, 'Who agreed?').max(120),
  relationship: zLine(40),
  method: z.enum(['signed_form', 'in_person', 'phone'], { errorMap: () => ({ message: 'How did they agree?' }) }),
  on: zDate,
});

export function futureOrNull(day: string | null, field = 'deadline') {
  if (day && day < localDate()) throw new HttpError(422, 'Choose a last day that has not passed', { [field]: ['This day has passed'] });
}

// ───────────────────────── Words that must not be published
const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** " only letters and numbers with single spaces " so a whole word can be looked up as " word ". */
const words = (s: string) => ` ${plain(s).replace(/[’'](?=[a-z])/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim()} `;
const NOT_NAMES = new Set(['mr', 'mrs', 'miss', 'the', 'and', 'late', 'mama', 'baba', 'bin', 'binti', 'mzee', 'madam', 'rev']);
const nameParts = (full: string | null | undefined) => words(full ?? '').trim().split(' ').filter((w) => w.length >= 3 && !NOT_NAMES.has(w) && !/^\d+$/.test(w));

/** Health, family and home: true or not, they are the learner's own business. English and Kiswahili. */
const PRIVATE_WORDS: [RegExp, string][] = [
  [/ (hiv|aids|cancer|epilep\w*|diabet\w*|asthma\w*|sickle|disab\w*|autis\w*|albin\w*|blind|deaf|mental\w*|depress\w*|pregnan\w*|ill|illness|sick|sickly|disease|hospital\w*|surgery|vvu|ukimwi|saratani|ugonjwa|mgonjwa|ulemavu|mlemavu|mjamzito|kifafa|kisukari) /, 'Leave out health details'],
  [/ (orphan\w*|mother|father|mum|mom|dad|parents?|stepmother|stepfather|grandmother|grandfather|grandparents?|aunt\w*|uncle|brothers?|sisters?|siblings?|widow\w*|divorc\w*|died|dead|death|deceased|jail\w*|prison\w*|abus\w*|neglect\w*|yatima|mama|baba|bibi|nyanya|babu|shangazi|mjomba|wazazi|mzazi|kaka|dada|alifariki|walifariki|talaka|gereza\w*) /, 'Leave out family details'],
  [/ (village|estate|slums?|sub ?location|homestead|kijiji|mtaa|kibanda) /, 'Leave out where the learner lives'],
];
const PHONE = /(?:\+?\d[\s\-().]*){9,}/;
const CONTACT = /https?:|www\.|\S+@\S+\.\S+|\b[a-z0-9-]+\.(?:com|org|net|ke|africa)\b/i;
const PAY = /\b(pay\s?bill|till\s?(?:no|number)|pochi|send (?:the )?money to|account (?:no|number)|tuma pesa)\b/i;

/**
 * Throws 422, naming the field and the word, when text is not safe to publish. Every post: no phone
 * numbers, links, payment numbers or a learner's full name. With `studentId`: also nothing that tells
 * who that learner is (names, guardians' names, admission number, class) and no health, family or home.
 */
export async function checkText(tx: Tx, texts: Record<string, string | null | undefined>, o: { studentId?: string | null } = {}) {
  const fields: Record<string, string[]> = {};
  const bad = (f: string, msg: string) => void (fields[f] ??= []).push(msg);
  const entries = Object.entries(texts).filter((e): e is [string, string] => !!e[1]);

  let names: string[] = [];
  let classes: string[] = [];
  let codes: string[] = [];
  if (o.studentId) {
    const s = (
      await tx.query<any>(
        `select s.first_name, s.last_name, s.other_names, s.admission_no, s.upi, c.name as class_name, l.name as level_name
         from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id where s.id = $1`,
        [o.studentId],
      )
    ).rows[0];
    if (!s) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
    const guardians = (await tx.query<{ full_name: string }>(`select g.full_name from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1`, [o.studentId])).rows;
    names = [...new Set([s.first_name, s.last_name, s.other_names, ...guardians.map((g) => g.full_name)].flatMap(nameParts))];
    classes = [s.class_name, s.level_name].filter(Boolean);
    codes = [s.admission_no, s.upi].filter(Boolean).map((x: string) => plain(x).replace(/[^a-z0-9]/g, '')).filter((x) => x.length >= 3);
  }
  for (const [f, text] of entries) {
    const w = words(text);
    if (PHONE.test(text)) bad(f, 'Leave out phone numbers. We show the school’s own number.');
    if (CONTACT.test(text)) bad(f, 'Leave out links and email addresses');
    if (PAY.test(text)) bad(f, 'Leave out payment details. The school gives these to each sponsor.');
    if (!o.studentId) continue;
    const named = names.find((n) => w.includes(` ${n} `));
    if (named) bad(f, `This says who the learner is: “${named}”. Leave out every name.`);
    const klass = classes.find((p) => w.includes(words(p)));
    if (klass) bad(f, `Leave out the class (“${klass}”). We show a wider group instead.`);
    const squeezed = w.replace(/ /g, '');
    if (codes.some((x) => w.includes(` ${x} `) || (x.length >= 6 && squeezed.includes(x)))) bad(f, 'Leave out the admission number');
    for (const [re, message] of PRIVATE_WORDS) {
      const m = re.exec(w);
      if (m) bad(f, `${message}: “${m[1]}”`);
    }
  }
  // Any other learner of this school, by full name.
  if (entries.length && !Object.keys(fields).length) {
    const all = entries.map((e) => words(e[1])).join('|');
    const hit = (
      await tx.query<{ a: string; b: string }>(
        `select first_name || ' ' || last_name as a, last_name || ' ' || first_name as b from students
         where position(' ' || lower(first_name) || ' ' || lower(last_name) || ' ' in $1) > 0 or position(' ' || lower(last_name) || ' ' || lower(first_name) || ' ' in $1) > 0 limit 1`,
        [all],
      )
    ).rows[0];
    if (hit) bad(entries.find(([, v]) => words(v).includes(words(hit.a)) || words(v).includes(words(hit.b)))?.[0] ?? entries[0][0], 'This has the full name of a learner. Leave it out.');
  }
  if (Object.keys(fields).length) throw new HttpError(422, Object.values(fields)[0][0], fields);
}

/**
 * The only words about a learner that leave the school: the range of grades in their part of the school
 * ("Grade 4 – Grade 6") and girl or boy. Fewer than five such learners would point at one child, so the
 * group gets wider: first without girl/boy, then the whole school.
 */
const SMALL = 5;
export async function whoIs(tx: Tx, studentId: string): Promise<{ band: string; gender: 'female' | 'male' | null }> {
  const s = (
    await tx.query<any>(
      `select s.gender, l.stage,
         (select count(*)::int from students x join classes xc on xc.id = x.class_id join levels xl on xl.id = xc.level_id where x.status = 'active' and xl.stage = l.stage) as in_stage,
         (select count(*)::int from students x join classes xc on xc.id = x.class_id join levels xl on xl.id = xc.level_id where x.status = 'active' and xl.stage = l.stage and x.gender = s.gender) as same_gender,
         (select count(*)::int from students x where x.status = 'active' and x.gender = s.gender) as school_gender
       from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id where s.id = $1`,
      [studentId],
    )
  ).rows[0];
  if (!s) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
  const levels = (await tx.query<{ name: string; stage: string }>(`select name, stage from levels order by sort_order, name`)).rows;
  const range = (ls: { name: string }[]) => (ls.length > 1 ? `${ls[0].name} – ${ls[ls.length - 1].name}` : null);
  const own = s.stage && s.in_stage >= SMALL ? range(levels.filter((l) => l.stage === s.stage)) : null;
  return { band: (own ?? range(levels) ?? '').slice(0, 60), gender: s.gender && (own ? s.same_gender : s.school_gender) >= SMALL ? s.gender : null };
}

const TERTIARY = ['tvet', 'college', 'university'];
export function whoText(type: string, band: string | null, gender: string | null) {
  const learner = type === 'tvet' ? 'trainee' : ['senior', 'secondary', 'college', 'university'].includes(type) ? 'student' : 'learner';
  const adult = TERTIARY.includes(type);
  const who = gender === 'female' ? (adult ? 'A young woman' : 'A girl') : gender === 'male' ? (adult ? 'A young man' : 'A boy') : `A ${learner}`;
  return band ? `${who}, ${band}` : who;
}

// ───────────────────────── Schools, seen from outside
export interface PublicSchoolRow {
  id: string; name: string; slug: string; type: string; motto: string | null; logoUrl: string | null; primaryColor: string; phone: string | null; region: string | null;
  country: string; currency: string; locale: string; timezone: string; demo: boolean;
}
export const SCHOOL_COLS = `i.id, i.name, i.slug, i.institution_type as type, i.motto, i.logo_url as "logoUrl", i.primary_color as "primaryColor", i.phone, i.region, i.country, i.currency, i.locale, i.timezone, i.is_demo as demo`;
export const shown = (s: PublicSchoolRow) => ({ name: s.name, slug: s.slug, type: s.type, motto: s.motto, logoUrl: s.logoUrl, primaryColor: s.primaryColor, phone: s.phone, region: s.region, demo: s.demo });
export const inLocale = <T,>(s: PublicSchoolRow, fn: () => Promise<T>) => runWithLocale({ country: s.country, timezone: s.timezone, currency: s.currency, locale: s.locale }, fn);
/** "Today" at the school in alias i. */
export const TODAY = `(now() at time zone i.timezone)::date`;
/** Sample schools stay off the shared public lists of a real deployment: nobody should offer help to a made-up learner. */
export const realSchools = () => (demoLoginEnabled() ? 'true' : 'not i.is_demo');

/** In-app note to everyone at a school who holds one of the permissions. A failed note never fails the request. */
export async function tellSchool(institutionId: string, perms: Permission[], n: { template: string; body: string; entity: string; entityId: string; not?: string | null }) {
  await withSystem((tx) =>
    tx.query(
      `insert into notifications (institution_id, channel, to_address, to_user_id, template, body, status, provider, entity, entity_id, sent_at)
       select $1, 'in_app', 'in-app', x.user_id, $3, $4, 'simulated', 'simulated', $5, $6, now()
       from (select distinct m.user_id from memberships m join roles r on r.id = m.role_id
             where m.institution_id = $1 and m.status = 'active' and r.permissions && $2::text[] and ($7::uuid is null or m.user_id <> $7) limit 200) x`,
      [institutionId, perms, n.template, n.body.slice(0, 600), n.entity, n.entityId, n.not ?? null],
    ),
  ).catch((e) => console.error('[opportunities] note not saved', (e as Error).message));
}

/** A short code people can read out on the phone: no 0 or O, no 1 or I. */
export function code(prefix: string) {
  const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `${prefix}-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ABC[b % 32]).join('')}`;
}

export const howMuch = (n: number, unit: string) => {
  const num = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 2 }).format(n);
  return unit === 'KES' ? `KSh ${num}` : /^[A-Z]{3}$/.test(unit) ? `${unit} ${num}` : `${num} ${unit}`;
};
