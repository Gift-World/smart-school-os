import type { DemoSeed, DemoContext } from '../../core/db/seed-context.js';
import type { Tx } from '../../core/db/client.js';
import { addDays, isWeekend } from '../../core/lib/time.js';

/**
 * Demo calendar: public holidays, breaks, exam windows, meetings, sports, trips and
 * ceremonies, relative to "today" and the seeded terms/semesters so the calendar always
 * looks live. Deterministic: no randomness. Adapts to the institution type: schools get
 * parents' day, half-term and the KPSEA / KJSEA / KCSE windows that apply; colleges and
 * universities get semester exam weeks, orientation, career fair and graduation.
 */

type Ev = {
  title: string;
  kind: 'term' | 'holiday' | 'exam' | 'meeting' | 'sports' | 'parents_day' | 'trip' | 'other';
  startsOn: string;
  endsOn?: string;
  time?: [string, string];
  location?: string;
  audience?: 'everyone' | 'staff' | 'parents' | 'learners' | 'classes';
  classIds?: string[];
  description?: string;
};

/** First date on or after `d` that falls on ISO weekday `wd` (1 = Mon … 7 = Sun). */
function onOrAfter(d: string, wd: number) {
  for (let i = 0; i < 7; i++) {
    const x = addDays(d, i);
    const w = ((new Date(x + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;
    if (w === wd) return x;
  }
  return d;
}
/** Next weekday (Mon–Fri) on or after d. */
const schoolDay = (d: string) => {
  let x = d;
  while (isWeekend(x)) x = addDays(x, 1);
  return x;
};
/** A weekday-only span of n school days starting on or after d. */
function span(d: string, n: number): [string, string] {
  let s = schoolDay(d), e = s, k = 1;
  while (k < n) {
    e = addDays(e, 1);
    if (!isWeekend(e)) k++;
  }
  return [s, e];
}

function publicHolidays(year: number): Ev[] {
  const y = String(year);
  // Good Friday / Easter Monday (anonymous Gregorian algorithm).
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  const easter = `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const list: [string, string, string?][] = [
    ['New Year’s Day', `${y}-01-01`],
    ['Good Friday', addDays(easter, -2)],
    ['Easter Monday', addDays(easter, 1)],
    ['Labour Day', `${y}-05-01`],
    ['Madaraka Day', `${y}-06-01`],
    ['Utamaduni Day', `${y}-10-10`],
    ['Mashujaa Day', `${y}-10-20`],
    ['Jamhuri Day', `${y}-12-12`],
    ['Christmas Day', `${y}-12-25`],
    ['Boxing Day', `${y}-12-26`],
  ];
  return list.map(([title, date]) => ({ title, kind: 'holiday', startsOn: date, description: 'Public holiday. No classes.' }));
}

async function periodsOf(tx: Tx, institutionId: string) {
  return (
    await tx.query<{ name: string; s: string; e: string; current: boolean }>(
      `select name, starts_on::text as s, ends_on::text as e, is_current as current from academic_periods where institution_id = $1 order by starts_on`,
      [institutionId],
    )
  ).rows;
}

export function calendarEventsFor(ctx: Pick<DemoContext, 'type' | 'today' | 'classes'>, periods: { name: string; s: string; e: string; current: boolean }[]): Ev[] {
  const { today, type } = ctx;
  const year = Number(today.slice(0, 4));
  const tertiary = type === 'university' || type === 'college' || type === 'tvet';
  const current = periods.find((p) => p.current) ?? periods.at(-1);
  const termEnd = current?.e ?? addDays(today, 16);
  const classesOfGrade = (g: number) => ctx.classes.filter((c) => c.grade === g).map((c) => c.id);
  const ev: Ev[] = [...publicHolidays(year)];

  // Breaks between terms / semesters and mid-term breaks of earlier periods.
  for (const [i, p] of periods.entries()) {
    const next = periods[i + 1];
    if (next && addDays(p.e, 1) < next.s)
      ev.push({ title: tertiary ? 'Inter-semester break' : `${p.name} holiday`, kind: 'holiday', startsOn: addDays(p.e, 1), endsOn: addDays(next.s, -1), description: tertiary ? 'No teaching. Offices remain open.' : 'School closed for the holidays.' });
    if (!tertiary && !p.current) {
      const mid = addDays(p.s, Math.floor((Date.parse(p.e) - Date.parse(p.s)) / 86400000 / 2));
      const [s, e] = span(onOrAfter(mid, 4), 3); // Thursday to Monday-ish half-term
      ev.push({ title: `${p.name} half-term break`, kind: 'holiday', startsOn: s, endsOn: e, description: 'Learners go home for a short break.' });
    }
  }

  const staffMeeting = schoolDay(addDays(today, 2));
  const pastMeeting = schoolDay(addDays(today, -9));

  if (tertiary) {
    const [exS, exE] = span(addDays(today, 5), 9);
    ev.push(
      { title: 'Senate meeting', kind: 'meeting', startsOn: staffMeeting, time: ['10:00', '13:00'], location: 'Senate boardroom', audience: 'staff', description: 'Approval of examination timetables and graduation lists.' },
      { title: 'Departmental heads meeting', kind: 'meeting', startsOn: pastMeeting, time: ['14:00', '16:00'], location: 'Boardroom', audience: 'staff' },
      { title: 'End of semester examinations', kind: 'exam', startsOn: exS, endsOn: exE, audience: 'learners', location: 'Examination halls', description: 'Bring your student ID and exam card to every paper.' },
      { title: 'Career and internship fair', kind: 'other', startsOn: schoolDay(addDays(today, 3)), time: ['09:00', '16:00'], location: 'Main quadrangle' },
      { title: 'Inter-faculty games', kind: 'sports', startsOn: onOrAfter(addDays(today, -14), 6), time: ['08:00', '17:00'], location: 'Sports ground' },
      { title: 'Graduation ceremony', kind: 'other', startsOn: schoolDay(addDays(termEnd, 10)), time: ['09:00', '14:00'], location: 'Graduation square', description: 'Graduands collect gowns from the registry the week before.' },
      { title: 'First-year orientation', kind: 'other', startsOn: schoolDay(addDays(termEnd, 21)), endsOn: schoolDay(addDays(termEnd, 23)), audience: 'learners' },
      { title: 'Field visit: county assembly', kind: 'trip', startsOn: schoolDay(addDays(today, 1)), time: ['08:30', '13:00'], location: 'County assembly', audience: 'learners' },
    );
    return ev;
  }

  // ── Schools (primary, comprehensive, junior, senior, secondary)
  const [hS, hE] = span(addDays(today, -21), 3);
  const [eS, eE] = span(addDays(termEnd, -6), 5);
  ev.push(
    { title: `${current?.name ?? 'Term'} half-term break`, kind: 'holiday', startsOn: hS, endsOn: hE, description: 'Learners go home for a short break. Classes resume the next school day.' },
    { title: 'Staff meeting', kind: 'meeting', startsOn: staffMeeting, time: ['15:30', '17:00'], location: 'Staff room', audience: 'staff', description: 'Agenda: end-of-term assessments, report cards and closing day duties.' },
    { title: 'Board of Management meeting', kind: 'meeting', startsOn: pastMeeting, time: ['10:00', '13:00'], location: 'Boardroom', audience: 'staff' },
    { title: 'Parents’ day', kind: 'parents_day', startsOn: onOrAfter(addDays(today, 3), 6), time: ['09:00', '13:00'], location: 'School hall', audience: 'parents', description: 'Meet class teachers, view portfolios and discuss progress. Tea will be served.' },
    { title: 'Sports day', kind: 'sports', startsOn: schoolDay(addDays(today, 6)), time: ['08:00', '16:00'], location: 'School field', description: 'Inter-house athletics. Learners come in sports uniform; parents are welcome.' },
    { title: 'End of term assessments', kind: 'exam', startsOn: eS, endsOn: eE, audience: 'learners', description: 'Summative assessments for every learning area.' },
    { title: 'Closing day and prize giving', kind: 'other', startsOn: termEnd, time: ['10:00', '12:30'], location: 'School hall', description: 'Learners are released at 12:30 pm after the ceremony.' },
    { title: 'Music festival (county level)', kind: 'trip', startsOn: schoolDay(addDays(today, -12)), time: ['07:00', '18:00'], location: 'County hall', audience: 'learners' },
  );
  // Class trips and national assessment windows, only for grades this school has.
  const g7 = classesOfGrade(7), g5 = classesOfGrade(5), g6 = classesOfGrade(6), g9 = classesOfGrade(9), g10 = classesOfGrade(10), g12 = classesOfGrade(12);
  const tripClasses = g7.length ? { ids: g7, name: 'Grade 7' } : g5.length ? { ids: g5, name: 'Grade 5' } : g10.length ? { ids: g10, name: 'Grade 10' } : null;
  if (tripClasses)
    ev.push({ title: `${tripClasses.name} trip: National Museum`, kind: 'trip', startsOn: schoolDay(addDays(today, 4)), time: ['07:30', '16:00'], location: 'Nairobi National Museum', audience: 'classes', classIds: tripClasses.ids, description: 'Packed lunch and consent form required. Bus leaves at 7:30 am.' });
  const [nS, nE] = span(addDays(today, 8), 3);
  if ((type === 'primary' || type === 'comprehensive') && g6.length)
    ev.push({ title: 'KPSEA (Grade 6)', kind: 'exam', startsOn: nS, endsOn: nE, audience: 'classes', classIds: g6, description: 'Kenya Primary School Education Assessment administered by KNEC.' });
  const [jS, jE] = span(addDays(today, 11), 4);
  if ((type === 'junior' || type === 'comprehensive') && g9.length)
    ev.push({ title: 'KJSEA (Grade 9)', kind: 'exam', startsOn: jS, endsOn: jE, audience: 'classes', classIds: g9, description: 'Kenya Junior School Education Assessment administered by KNEC.' });
  if (type === 'secondary') {
    const [kS, kE] = span(addDays(today, -25), 20);
    ev.push({ title: 'KCSE examinations (Form 4)', kind: 'exam', startsOn: kS, endsOn: kE, audience: 'learners', description: 'Kenya Certificate of Secondary Education. Form 4 candidates only.' });
  }
  if (type === 'senior' && g12.length) ev.push({ title: 'Grade 12 mock assessments', kind: 'exam', startsOn: nS, endsOn: nE, audience: 'classes', classIds: g12 });
  return ev;
}

export const seedCalendar: DemoSeed = async (tx, ctx) => {
  const periods = await periodsOf(tx, ctx.institutionId);
  const events = calendarEventsFor(ctx, periods);
  for (const e of events)
    await tx.query(
      `insert into calendar_events (institution_id, title, description, kind, starts_on, ends_on, all_day, starts_at, ends_at, location, audience, class_ids, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::uuid[],$13)`,
      [
        ctx.institutionId, e.title, e.description ?? null, e.kind, e.startsOn, e.endsOn ?? e.startsOn, !e.time, e.time?.[0] ?? null, e.time?.[1] ?? null,
        e.location ?? null, e.audience ?? 'everyone', e.classIds ?? [], ctx.users.principal,
      ],
    );
};
