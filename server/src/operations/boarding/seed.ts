import type { Tx } from '../../core/db/client.js';
import type { DemoContext, DemoSeed } from '../../core/db/seed-context.js';
import { addDays } from '../../core/lib/time.js';

/**
 * Boarding demo data for schools that take boarders: the CBE senior school (Imara), the 8-4-4
 * secondary school (Kisima) and the university's halls of residence (Kilele). Primary,
 * comprehensive and TVET samples stay day schools. Deterministic through its own PRNG seeded
 * from the school name, so other modules' demo data does not shift.
 */
export const seedBoarding: DemoSeed = async (tx, ctx) => {
  const plan = PLANS[ctx.type];
  if (!plan || !ctx.students.length) return;
  const R = prng(`boarding:${ctx.schoolName}`);
  const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+03:00`;
  const inst = ctx.institutionId;
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await tx.query<T>(sql, p)).rows;

  const matron = (await q<{ id: string }>(`select id from staff where institution_id = $1 and job_title ilike '%matron%' limit 1`, [inst]))[0]?.id ?? null;
  const dean = (await q<{ id: string }>(`select id from staff where institution_id = $1 and job_title ilike '%dean of students%' limit 1`, [inst]))[0]?.id ?? null;
  const staffFor = (ref: Ref) => (ref === 'matron' ? matron : ref === 'dean' ? dean : typeof ref === 'number' ? ctx.teachers[ref]?.id ?? null : null);

  // Houses with dormitories of beds
  const houses: { id: string; gender: 'female' | 'male'; beds: string[]; parent: string | null }[] = [];
  for (const h of plan.houses) {
    const parent = staffFor(h.parent);
    const id = (await q<{ id: string }>(
      `insert into boarding_houses (institution_id, name, kind, gender, capacity, house_parent_staff_id, assistant_staff_id, notes) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [inst, h.name, plan.kind, h.gender, h.rooms.length * h.beds, parent, h.assistant ? staffFor(h.assistant) : null, h.notes ?? null],
    ))[0].id;
    const beds: string[] = [];
    const bedRows: unknown[][] = [];
    for (const room of h.rooms) for (let i = 1; i <= h.beds; i++) bedRows.push([inst, id, room, `${room} · Bed ${i}`]);
    for (const r of bedRows) beds.push((await q<{ id: string }>(`insert into boarding_beds (institution_id, house_id, room, label) values ($1,$2,$3,$4) returning id`, r))[0].id);
    houses.push({ id, gender: h.gender, beds, parent });
  }

  // Boarders: the demo parent's children always board; others by the school's boarding share.
  const genders = new Map((await q<{ id: string; gender: string }>(`select id, gender from students where institution_id = $1`, [inst])).map((s) => [s.id, s.gender]));
  const kids = new Set(ctx.parentChildren);
  const boarders: { id: string; house: (typeof houses)[number] }[] = [];
  const nextBed = new Map(houses.map((h) => [h.id, 0]));
  const turn = { female: 0, male: 0 } as Record<string, number>;
  const allocRows: unknown[][] = [];
  for (const s of ctx.students) {
    if (!kids.has(s.id) && R() > plan.share) continue;
    const g = (genders.get(s.id) ?? 'male') as 'female' | 'male';
    const options = houses.filter((h) => h.gender === g);
    if (!options.length) continue;
    const h = options[turn[g]++ % options.length];
    const n = nextBed.get(h.id)!;
    if (n >= h.beds.length) continue;
    // A couple of new boarders still need a bed, so the boarding master has something to do.
    const noBed = !kids.has(s.id) && allocRows.length % 23 === 7;
    if (!noBed) nextBed.set(h.id, n + 1);
    allocRows.push([inst, s.id, h.id, noBed ? null : h.beds[n], addDays(ctx.today, -120 - Math.floor(R() * 200)), ctx.users.principal]);
    boarders.push({ id: s.id, house: h });
  }
  await insertMany(tx, 'boarding_allocations', ['institution_id', 'student_id', 'house_id', 'bed_id', 'allocated_on', 'allocated_by'], allocRows);
  if (boarders.length < 20) return;

  // Exeats: history, one overdue, some out, an approved departure today and portal requests.
  const pool = boarders.filter((b) => !kids.has(b.id));
  const pickFrom = shuffled(R, pool);
  const guardianOf = async (sid: string) =>
    (await q<{ id: string; full_name: string }>(`select g.id, g.full_name from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and sg.can_pickup order by sg.is_primary desc limit 1`, [sid]))[0];
  const reasons = {
    exeat: ['Family wedding in Eldoret', 'Grandmother’s burial in the village', 'Church confirmation on Sunday', 'Passport appointment at Nyayo House', 'Family function'],
    medical: ['Dental appointment', 'Eye check-up at the county hospital', 'Follow-up clinic visit'],
    leave_out: ['Monthly leave-out', 'Weekend leave-out'],
  } as const;
  const ex = async (sid: string, o: { kind: keyof typeof reasons; depart: string; due: string; status: string; via?: 'portal' | 'staff'; outAt?: string; inAt?: string; note?: string; returnNote?: string; requestedBy?: string | null }) => {
    const g = ['out', 'returned'].includes(o.status) ? await guardianOf(sid) : undefined;
    const decided = !['requested'].includes(o.status);
    await tx.query(
      `insert into boarding_exeats (institution_id, student_id, kind, reason, depart_at, return_due_at, status, requested_via, requested_by, decided_by, decided_at, decision_note,
         collector_guardian_id, collector_name, signed_out_at, signed_out_by, signed_in_at, signed_in_by, return_note, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        inst, sid, o.kind, pickR(R, reasons[o.kind]), o.depart, o.due, o.status, o.via ?? 'staff', o.requestedBy ?? (o.via === 'portal' ? null : ctx.users.deputy),
        decided ? ctx.users.deputy : null, decided ? o.depart.slice(0, 10) + 'T08:00:00+03:00' : null, o.note ?? null,
        g?.id ?? null, g ? (plan.selfSignOut && R() < 0.6 ? 'Signed out self' : g.full_name) : null, o.outAt ?? null, o.outAt ? ctx.users.principal : null,
        o.inAt ?? null, o.inAt ? ctx.users.principal : null, o.returnNote ?? null, addDays(o.depart.slice(0, 10), -2) + 'T10:00:00+03:00',
      ],
    );
  };
  const d = (n: number) => addDays(ctx.today, n);
  let k = 0;
  const next = () => pickFrom[k++ % pickFrom.length].id;
  for (let i = 0; i < 6; i++) {
    const day = d(-30 + i * 4);
    await ex(next(), { kind: i % 3 === 0 ? 'medical' : i % 3 === 1 ? 'exeat' : 'leave_out', depart: at(day, '14:00'), due: at(addDays(day, i % 3 === 0 ? 0 : 2), '17:00'), status: 'returned', outAt: at(day, '14:20'), inAt: at(addDays(day, i % 3 === 0 ? 0 : 2), i === 4 ? '19:45' : '16:30'), returnNote: i === 4 ? 'Came back late: matatu breakdown at Kapsabet' : undefined });
  }
  await ex(next(), { kind: 'exeat', depart: at(d(-12), '15:00'), due: at(d(-10), '17:00'), status: 'declined', via: 'portal', note: 'Mock exams that weekend. Please pick a date after the exams.' });
  await ex(next(), { kind: 'exeat', depart: at(d(-3), '14:00'), due: at(d(-1), '17:00'), status: 'out', outAt: at(d(-3), '14:35') }); // overdue
  await ex(next(), { kind: 'medical', depart: at(d(-1), '09:00'), due: at(d(1), '17:00'), status: 'out', outAt: at(d(-1), '09:20') });
  await ex(next(), { kind: 'exeat', depart: at(d(0), '07:30'), due: at(d(2), '17:00'), status: 'out', outAt: at(d(0), '07:45') });
  await ex(next(), { kind: 'leave_out', depart: at(d(0), '16:00'), due: at(d(2), '17:00'), status: 'approved' });
  await ex(next(), { kind: 'exeat', depart: at(d(2), '14:00'), due: at(d(4), '17:00'), status: 'requested', via: 'portal' });
  await ex(next(), { kind: 'medical', depart: at(d(1), '10:00'), due: at(d(1), '16:00'), status: 'requested', via: 'staff' });
  // The demo parent's second child has a pending request made in the portal.
  if (ctx.parentChildren[1] && boarders.some((b) => b.id === ctx.parentChildren[1]))
    await ex(ctx.parentChildren[1], { kind: 'exeat', depart: at(d(3), '15:00'), due: at(d(5), '17:00'), status: 'requested', via: 'portal', requestedBy: ctx.users.parent });

  // Roll calls: the last five evenings and mornings for every house, plus this morning.
  const outNow = new Set((await q<{ student_id: string }>(`select student_id from boarding_exeats where institution_id = $1 and status = 'out'`, [inst])).map((r) => r.student_id));
  const byHouse = new Map(houses.map((h) => [h.id, boarders.filter((b) => b.house.id === h.id).map((b) => b.id)]));
  const markRows: unknown[][] = [];
  const days = ctx.pastDays.slice(-5);
  let flaggedToday = false;
  for (const h of houses) {
    const list = byHouse.get(h.id)!;
    if (!list.length) continue;
    const sessions: [string, string, string][] = [];
    for (const day of days) sessions.push([day, 'evening', '21:05'], [addDays(day, 1), 'morning', '06:15']);
    if (!sessions.some(([dd, s]) => dd === ctx.today && s === 'morning')) sessions.push([ctx.today, 'morning', '06:15']);
    if (plan.prep) for (const day of days.slice(-2)) sessions.push([day, 'prep', '19:10']);
    for (const [date, session, time] of sessions) {
      if (date > ctx.today) continue;
      const rid = (await q<{ id: string }>(
        `insert into boarding_roll_calls (institution_id, house_id, date, session, taken_by, taken_at) values ($1,$2,$3,$4,$5,$6) on conflict (house_id, date, session) do nothing returning id`,
        [inst, h.id, date, session, ctx.users.teacher, at(date, time)],
      ))[0]?.id;
      if (!rid) continue;
      const isToday = date === ctx.today;
      for (const [i, sid] of list.entries()) {
        let status = 'present';
        let note: string | null = null;
        if (isToday && outNow.has(sid)) status = 'exeat';
        else if (R() < 0.012) (status = 'sick_bay'), (note = 'Resting in the sick bay overnight');
        if (isToday && !flaggedToday && h.gender === 'male' && i === 3 && status === 'present') {
          status = 'absent';
          note = 'Not in the dorm at 06:15. Prefect checking the dining hall.';
          flaggedToday = true;
        }
        markRows.push([inst, rid, sid, status, note]);
      }
    }
  }
  await insertMany(tx, 'boarding_roll_marks', ['institution_id', 'roll_call_id', 'student_id', 'status', 'note'], markRows);

  // Visiting days, house points and the duty roster
  const sat = (from: string, weeks: number) => {
    let x = from;
    while (new Date(x + 'T00:00:00Z').getUTCDay() !== 6) x = addDays(x, 1);
    return addDays(x, weeks * 7);
  };
  await q(`insert into boarding_visiting_days (institution_id, date, starts_at, ends_at, title, notes, created_by) values ($1,$2,'10:00','16:00',$3,$4,$5),($1,$6,'10:00','15:00',$7,null,$5)`, [
    inst, sat(ctx.today, 1), plan.kind === 'hostel' ? 'Family open day' : 'Visiting day', 'Parents sign in at the gate. Food from home must be in sealed containers.', ctx.users.principal, sat(ctx.today, -3), 'Half-term visiting day',
  ]);
  const awards = ['Cleanest dormitory inspection', 'Won inter-house football', 'Late for roll call (three boarders)', 'Best prep attendance this week', 'Litter found behind the dorm', 'Inter-house debate winners', 'Helped at the community clean-up'];
  for (const [i, h] of houses.entries())
    for (let j = 0; j < 3; j++) {
      const reason = awards[(i * 3 + j) % awards.length];
      const negative = /Late|Litter/.test(reason);
      await q(`insert into boarding_points (institution_id, house_id, points, reason, awarded_by, awarded_at) values ($1,$2,$3,$4,$5,$6)`, [
        inst, h.id, negative ? -5 : 5 + Math.floor(R() * 4) * 5, reason, ctx.users.deputy, at(d(-(i * 3 + j) * 2 - 1), '18:00'),
      ]);
    }
  const rota = houses.map((h) => h.parent).filter(Boolean) as string[];
  if (rota.length)
    for (let i = 0; i < 7; i++) {
      const h = houses[i % houses.length];
      await q(`insert into boarding_duties (institution_id, date, shift, staff_id, house_id) values ($1,$2,'evening',$3,$4) on conflict do nothing`, [inst, d(i), rota[(i + 1) % rota.length], h.id]);
    }
};

type Ref = number | 'matron' | 'dean' | null;
interface HousePlan { name: string; gender: 'female' | 'male'; parent: Ref; assistant?: Ref; rooms: string[]; beds: number; notes?: string }
interface SchoolPlan { kind: 'house' | 'hostel' | 'dormitory'; share: number; prep: boolean; selfSignOut: boolean; houses: HousePlan[] }

// teachers[0] (the demo teacher with an account) is a house mistress in every boarding sample.
const PLANS: Partial<Record<DemoContext['type'], SchoolPlan>> = {
  senior: {
    kind: 'house', share: 0.72, prep: true, selfSignOut: false,
    houses: [
      { name: 'Elgon House', gender: 'female', parent: 0, assistant: 'matron', rooms: ['Dorm A', 'Dorm B'], beds: 12, notes: 'Lights out 22:00. Matron on call in room 1.' },
      { name: 'Chepkoilel House', gender: 'female', parent: 4, rooms: ['Dorm A', 'Dorm B'], beds: 10 },
      { name: 'Kerio House', gender: 'male', parent: 7, rooms: ['Dorm A', 'Dorm B'], beds: 12 },
      { name: 'Kaptagat House', gender: 'male', parent: 1, rooms: ['Dorm A', 'Dorm B'], beds: 10 },
    ],
  },
  secondary: {
    kind: 'dormitory', share: 0.8, prep: true, selfSignOut: false,
    houses: [
      { name: 'Mt Kenya Dormitory', gender: 'female', parent: 0, rooms: ['Wing 1', 'Wing 2'], beds: 10, notes: 'Form 1s sleep in Wing 1 near the matron.' },
      { name: 'Nithi Dormitory', gender: 'female', parent: 2, rooms: ['Wing 1', 'Wing 2'], beds: 9 },
      { name: 'Kirinyaga Dormitory', gender: 'male', parent: 1, rooms: ['Wing 1', 'Wing 2'], beds: 10 },
      { name: 'Tana Dormitory', gender: 'male', parent: 3, rooms: ['Wing 1', 'Wing 2'], beds: 9 },
    ],
  },
  university: {
    kind: 'hostel', share: 0.55, prep: false, selfSignOut: true,
    houses: [
      { name: 'Mwende Hall', gender: 'female', parent: 0, assistant: 'dean', rooms: ['Block A', 'Block B'], beds: 8, notes: 'Visitors sign in at the porter’s lodge until 18:00.' },
      { name: 'Iveti Hall', gender: 'female', parent: 'dean', rooms: ['Block A'], beds: 10 },
      { name: 'Mua Hills Hall', gender: 'male', parent: 5, rooms: ['Block A', 'Block B'], beds: 12 },
    ],
  },
};

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** mulberry32 seeded from a string: same school name, same data. */
export function prng(seed: string) {
  let a = hash(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pickR = <T,>(R: () => number, a: readonly T[]) => a[Math.floor(R() * a.length)];
function shuffled<T>(R: () => number, list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(R() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
async function insertMany(tx: Tx, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 300) {
    const chunk = rows.slice(i, i + 300);
    const params: unknown[] = [];
    const values = chunk.map((r) => '(' + r.map((v) => (params.push(v), `$${params.length}`)).join(',') + ')').join(',');
    await tx.query(`insert into ${table} (${cols.join(',')}) values ${values}`, params);
  }
}
