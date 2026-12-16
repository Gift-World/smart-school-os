import { Hono } from 'hono';
import { can, myStaffId, requireTenant, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import type { Permission } from '../../core/authz/permissions.js';
import { addDays, isWeekend, localDate, localMinutes, tz } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import { getPolicy } from '../../operations/attendance/routes.js';
import { BAL_CTE } from '../../operations/finance/ledger.js';
import { claimsReady } from '../../operations/finance/claims.js';
import { slipsReady } from '../../operations/finance/slip-checks.js';
import { HW_WITH_COUNTS } from '../../operations/homework/service.js';

/**
 * One screen for one person. Someone may be headteacher, bursar, class teacher and parent at
 * once: this gathers what is waiting for them in every one of those jobs and puts it in one
 * ordered list, so nobody has to remember which page to open or which role to switch to.
 *
 * Every source is guarded by the same permission (and plan module) as the page it opens, and runs
 * under row-level security. A source that fails is left out and logged; the others still show.
 *
 * Cards carry a kind and plain values; the words live in the web app (English and Kiswahili).
 * Cards about money never carry a one-tap action: they open the page where the person checks first.
 */
export const todayRoutes = new Hono<Env>();

export interface TodayCard {
  id: string;
  kind: string;
  /** Lower comes first. */
  rank: number;
  tone: 'urgent' | 'normal';
  href: string | null;
  vars: Record<string, string | number | null>;
  /** One-tap decisions the web app may offer. */
  act?: 'clock_in' | 'leave' | 'correction';
  ref?: string;
}

const list = async <T = any>(tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows;
const first = async <T = any>(tx: Tx, sql: string, params: unknown[] = []) => (await list<T>(tx, sql, params))[0];
const learner = `s.first_name || ' ' || s.last_name`;

/** True when lessons are on today: a weekday, inside the term, not on the school's holiday calendar. */
async function isSchoolDay(tx: Tx, today: string) {
  if (isWeekend(today)) return false;
  const r = await first<{ holiday: boolean; out: boolean }>(
    tx,
    `select exists(select 1 from calendar_events where kind = 'holiday' and audience = 'everyone' and $1::date between starts_on and ends_on) as holiday,
       (exists(select 1 from academic_periods where is_current)
         and not exists(select 1 from academic_periods where $1::date between starts_on and ends_on)) as out`,
    [today],
  );
  return !r.holiday && !r.out;
}

type Source = { name: string; on: boolean; run: (tx: Tx) => Promise<TodayCard[]> };

function sources(auth: TenantAuth, today: string, open: boolean): Source[] {
  const has = (...p: Permission[]) => can(auth, ...p);
  const mod = (m: Parameters<typeof auth.modules.has>[0]) => auth.modules.has(m);
  const mins = localMinutes();
  return [
    // ───── My own day
    {
      name: 'clock',
      on: open && has('attendance.clock'),
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        if (!sid) return [];
        const policy = await getPolicy(tx);
        if (!policy.allowSelfClockIn) return []; // they scan the code at the gate instead
        const done = await first(tx, `select 1 from staff_attendance where staff_id = $1 and date = $2 and (clock_in_at is not null or status = 'leave')`, [sid, today]);
        const away = await first(tx, `select 1 from leave_requests where staff_id = $1 and status = 'approved' and $2::date between starts_on and ends_on`, [sid, today]);
        return done || away ? [] : [{ id: `clock:${today}`, kind: 'clock', rank: 10, tone: 'normal', href: null, act: 'clock_in', vars: { time: policy.staffClockInBy.slice(0, 5) } }];
      },
    },
    {
      name: 'register',
      on: open && has('attendance.record', 'attendance.record.any'),
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        if (!sid) return [];
        const rows = await list(
          tx,
          `select c.id, c.name, (select count(*) from students s where s.class_id = c.id and s.status = 'active')::int as learners
           from classes c where c.class_teacher_id = $1 and not exists (select 1 from attendance_records a where a.class_id = c.id and a.date = $2) order by c.name`,
          [sid, today],
        );
        return rows
          .filter((c) => c.learners > 0)
          .map((c) => ({ id: `register:${c.id}:${today}`, kind: 'register', rank: 12, tone: 'urgent', href: `/app/attendance/register/${c.id}`, vars: { class: c.name, n: c.learners } }));
      },
    },
    {
      name: 'cover',
      on: open && has('timetable.view') && mod('academics'),
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        if (!sid) return [];
        const r = await first<{ n: number; names: string | null }>(
          tx,
          `select count(*)::int as n, string_agg(distinct c.name, ', ') as names
           from lesson_covers lc join timetable_slots ts on ts.id = lc.slot_id join classes c on c.id = ts.class_id where lc.cover_teacher_id = $1 and lc.date = $2`,
          [sid, today],
        );
        return r?.n ? [{ id: `cover:${today}:${r.n}`, kind: 'cover', rank: 14, tone: 'urgent', href: '/app/timetable', vars: { count: r.n, names: r.names } }] : [];
      },
    },
    {
      name: 'rollcall',
      on: has('boarding.manage', 'boarding.house', 'attendance.clock') && (mins >= 18 * 60 || (mins >= 5 * 60 && mins < 10 * 60)),
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        if (!sid) return [];
        const session = mins >= 16 * 60 ? 'evening' : 'morning';
        const rows = await list(
          tx,
          `select h.id, h.name, (select count(*) from boarding_allocations a where a.house_id = h.id)::int as boarders from boarding_houses h
           where h.active and (h.house_parent_staff_id = $1 or h.assistant_staff_id = $1 or h.id in (select house_id from boarding_duties where staff_id = $1 and date = $2))
             and not exists (select 1 from boarding_roll_calls r where r.house_id = h.id and r.date = $2 and r.session = $3 and r.taken_at is not null)`,
          [sid, today, session],
        );
        return rows
          .filter((h) => h.boarders > 0)
          .map((h) => ({ id: `rollcall:${h.id}:${today}:${session}`, kind: session === 'evening' ? 'rollEvening' : 'rollMorning', rank: 13, tone: 'urgent', href: '/app/boarding', vars: { house: h.name, n: h.boarders } }));
      },
    },

    // ───── My children
    {
      name: 'childAbsent',
      on: has('children.view'),
      run: async (tx) =>
        (
          await list(
            tx,
            `select distinct s.id, s.first_name as name from guardians g join student_guardians sg on sg.guardian_id = g.id join students s on s.id = sg.student_id
             join attendance_records a on a.student_id = s.id and a.date = $2 and a.status = 'absent' where g.user_id = $1 and s.status = 'active'`,
            [auth.user.id, today],
          )
        ).map((k) => ({ id: `absent:${k.id}:${today}`, kind: 'childAbsent', rank: 5, tone: 'urgent', href: `/app/children?child=${k.id}#tell-school`, vars: { name: k.name } })),
    },
    {
      name: 'childFees',
      on: has('children.view') && mod('finance'),
      run: async (tx) =>
        (
          await list(
            tx,
            `with ${BAL_CTE} select distinct s.id, s.first_name as name, b.balance from guardians g join student_guardians sg on sg.guardian_id = g.id
             join students s on s.id = sg.student_id join bal b on b.student_id = s.id where g.user_id = $1 and s.status = 'active' and b.balance > 0 order by name`,
            [auth.user.id],
          )
        ).map((k) => ({ id: `childFees:${k.id}:${k.balance}`, kind: 'childFees', rank: 40, tone: 'normal', href: `/app/children?child=${k.id}#fees`, vars: { name: k.name, amount: k.balance } })),
    },

    // ───── Decisions other people are waiting for
    {
      name: 'leave',
      on: has('leave.manage') && mod('staff'),
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        const rows = await list(
          tx,
          `select l.id, s.full_name as name, l.kind, l.starts_on::text as s, l.ends_on::text as e, l.working_days as days, l.reason
           from leave_requests l join staff s on s.id = l.staff_id where l.status = 'pending' and l.staff_id is distinct from $1 order by l.starts_on limit 5`,
          [sid],
        );
        return rows.map((l) => ({
          id: `leave:${l.id}`, kind: 'leave', rank: l.s <= addDays(today, 2) ? 20 : 30, tone: l.s <= addDays(today, 2) ? 'urgent' : 'normal', href: '/app/leave', act: 'leave', ref: l.id,
          vars: { name: l.name, leaveKind: l.kind, from: l.s, to: l.e, days: l.days, reason: l.reason },
        }));
      },
    },
    {
      name: 'corrections',
      on: has('attendance.record.any'),
      run: async (tx) =>
        (
          await list(
            tx,
            `select ac.id, ${learner} as name, c.name as class, ac.date::text as date, ac.from_status as f, ac.to_status as t, ac.reason
             from attendance_corrections ac join students s on s.id = ac.student_id left join classes c on c.id = ac.class_id where ac.status = 'pending' order by ac.created_at limit 5`,
          )
        ).map((r) => ({
          id: `correction:${r.id}`, kind: 'correction', rank: 34, tone: 'normal', href: '/app/attendance/corrections', act: 'correction', ref: r.id,
          vars: { name: r.name, class: r.class, date: r.date, fromStatus: r.f, toStatus: r.t, reason: r.reason },
        })),
    },
    {
      name: 'notes',
      on: has('attendance.record', 'attendance.record.any', 'students.view.assigned'),
      run: async (tx) => {
        const all = has('students.view', 'attendance.record.any');
        const sid = await myStaffId(tx, auth);
        if (!all && !sid) return [];
        const where = all ? `($1::uuid is null or true)` : `s.class_id in (select id from classes where class_teacher_id = $1 union select class_id from class_subjects where teacher_id = $1)`;
        const r = await first(
          tx,
          `select count(*)::int as n, (array_agg(${learner} order by n.created_at desc))[1] as name, (array_agg(left(n.body, 160) order by n.created_at desc))[1] as body, max(n.created_at)::text as last
           from parent_notes n join students s on s.id = n.student_id where n.status = 'new' and ${where}`,
          [sid],
        );
        return r?.n ? [{ id: `notes:${r.last}`, kind: 'notes', rank: 22, tone: 'normal', href: '/app/notes', vars: { count: r.n, name: r.name, body: r.body } }] : [];
      },
    },

    // ───── Money
    {
      name: 'slips',
      on: has('finance.collect') && mod('finance'),
      run: async (tx) => {
        if (!(await slipsReady(tx))) return [];
        const r = await first(tx, `select count(*)::int as n, coalesce(sum(amount), 0)::float8 as amount from deposit_slips where status = 'pending'`);
        return r.n ? [{ id: `slips:${r.n}:${r.amount}`, kind: 'slips', rank: 24, tone: 'normal', href: '/app/finance?tab=slips', vars: { count: r.n, amount: r.amount } }] : [];
      },
    },
    {
      name: 'receipts',
      on: has('finance.manage') && mod('finance'),
      run: async (tx) => {
        if (!(await claimsReady(tx))) return [];
        const r = await first(
          tx,
          `select count(*)::int as n, coalesce(sum(e.amount), 0)::float8 as amount, (array_agg(u.full_name order by e.submitted_at))[1] as name
           from expense_claims e join users u on u.id = e.claimed_by where e.status = 'pending' and e.claimed_by <> $1`,
          [auth.user.id],
        );
        return r.n ? [{ id: `receipts:${r.n}:${r.amount}`, kind: 'receipts', rank: 25, tone: 'normal', href: '/app/receipts?tab=review', vars: { count: r.n, amount: r.amount, name: r.name } }] : [];
      },
    },
    {
      name: 'myReceipt',
      on: has('attendance.clock') && mod('finance'),
      run: async (tx) => {
        if (!(await claimsReady(tx))) return [];
        const rows = await list(tx, `select id, payee, amount::float8 as amount, staff_note as note from expense_claims where claimed_by = $1 and status = 'needs_info' order by updated_at limit 3`, [auth.user.id]);
        return rows.map((r) => ({ id: `myReceipt:${r.id}:${r.note}`, kind: 'myReceipt', rank: 21, tone: 'urgent', href: `/app/receipts?open=${r.id}`, vars: { name: r.payee, amount: r.amount, reason: r.note } }));
      },
    },
    {
      name: 'unmatched',
      on: has('finance.collect') && mod('finance'),
      run: async (tx) => {
        const r = await first(tx, `select count(*)::int as n, coalesce(sum(amount), 0)::float8 as amount from payments where status = 'unmatched'`);
        return r.n ? [{ id: `unmatched:${r.n}:${r.amount}`, kind: 'unmatched', rank: 26, tone: 'normal', href: '/app/finance?tab=unmatched', vars: { count: r.n, amount: r.amount } }] : [];
      },
    },
    {
      name: 'reversals',
      on: has('finance.manage') && mod('finance'),
      run: async (tx) => {
        const r = await first(tx, `select count(*)::int as n from payment_reversals where status = 'pending' and requested_by is distinct from $1`, [auth.user.id]);
        return r.n ? [{ id: `reversals:${r.n}`, kind: 'reversals', rank: 28, tone: 'normal', href: '/app/finance?tab=adjustments', vars: { count: r.n } }] : [];
      },
    },

    // ───── Running the school
    {
      name: 'registersMissing',
      on: open && has('attendance.view') && mins >= 9 * 60,
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        const rows = await list(
          tx,
          `select c.name from classes c join levels l on l.id = c.level_id where c.class_teacher_id is distinct from $2
             and exists (select 1 from students s where s.class_id = c.id and s.status = 'active')
             and not exists (select 1 from attendance_records a where a.class_id = c.id and a.date = $1) order by l.sort_order, c.name`,
          [today, sid],
        );
        const names = rows.slice(0, 4).map((r) => r.name).join(', ') + (rows.length > 4 ? ` +${rows.length - 4}` : '');
        return rows.length ? [{ id: `missing:${today}:${rows.length}`, kind: 'registersMissing', rank: 16, tone: 'urgent', href: '/app/attendance', vars: { count: rows.length, names } }] : [];
      },
    },
    {
      name: 'admissions',
      on: has('admissions.manage'),
      run: async (tx) => {
        const r = await first(tx, `select count(*)::int as n from admission_applications where status = 'submitted'`);
        return r.n ? [{ id: `admissions:${r.n}`, kind: 'admissions', rank: 36, tone: 'normal', href: '/app/admissions', vars: { count: r.n } }] : [];
      },
    },
    {
      name: 'exeats',
      on: has('boarding.manage', 'boarding.house'),
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        const r = await first(
          tx,
          `select count(*)::int as n from boarding_exeats e join boarding_allocations a on a.student_id = e.student_id join boarding_houses h on h.id = a.house_id
           where e.status = 'requested' and ($1::bool or h.house_parent_staff_id = $2 or h.assistant_staff_id = $2 or h.id in (select house_id from boarding_duties where staff_id = $2 and date = $3))`,
          [has('boarding.manage'), sid, today],
        );
        return r.n ? [{ id: `exeats:${r.n}`, kind: 'exeats', rank: 32, tone: 'normal', href: '/app/boarding?tab=exeats', vars: { count: r.n } }] : [];
      },
    },
    {
      name: 'requisitions',
      on: has('inventory.manage'),
      run: async (tx) => {
        const r = await first(tx, `select count(*)::int as n from inv_requisitions where status = 'pending'`);
        return r.n ? [{ id: `requisitions:${r.n}`, kind: 'requisitions', rank: 38, tone: 'normal', href: '/app/inventory?tab=requisitions', vars: { count: r.n } }] : [];
      },
    },

    // ───── Teaching
    {
      name: 'toMark',
      on: has('homework.manage'),
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        if (!sid) return [];
        const rows = await list(tx, `${HW_WITH_COUNTS} where h.teacher_id = $1 and h.due_on >= $2`, [sid, addDays(today, -45)]);
        const n = rows.reduce((sum, r) => sum + (Number(r.toMark) || 0), 0);
        return n ? [{ id: `toMark:${n}`, kind: 'toMark', rank: 42, tone: 'normal', href: '/app/homework', vars: { count: n } }] : [];
      },
    },
    {
      name: 'results',
      on: has('assessments.record') && mod('cbe'),
      run: async (tx) => {
        const sid = await myStaffId(tx, auth);
        if (!sid) return [];
        const rows = await list(
          tx,
          `select a.id, a.title, c.name as class,
             (select count(*) from students x where x.class_id = a.class_id and x.status = 'active')::int as learners,
             (select count(*) from assessment_results r join students x on x.id = r.student_id where r.assessment_id = a.id and x.class_id = a.class_id and x.status = 'active')::int as done
           from assessments a join classes c on c.id = a.class_id join class_subjects cs on cs.class_id = a.class_id and cs.subject_id = a.subject_id
           where cs.teacher_id = $1 and a.assessed_on between $2 and $3 order by a.assessed_on`,
          [sid, addDays(today, -60), today],
        );
        const open = rows.filter((r) => r.done < r.learners);
        if (!open.length) return [];
        const a = open[0];
        return [{ id: `results:${a.id}:${a.done}`, kind: 'results', rank: 44, tone: 'normal', href: open.length === 1 ? `/app/assessments/${a.id}` : '/app/assessments', vars: { count: open.length, title: a.title, class: a.class, done: a.done, learners: a.learners } }];
      },
    },
  ];
}

/** The few numbers a person checks every day, limited to what their jobs let them see. */
async function pulse(auth: TenantAuth, today: string) {
  const run = <T,>(fn: (tx: Tx) => Promise<T>) => tenant(auth, fn);
  /** `trend`: the last few days with records and then today, for the small bars. */
  const jobs: Promise<{ key: string; value: number; of?: number; href: string; trend?: number[] } | null>[] = [];
  if (can(auth, 'attendance.view')) {
    jobs.push(
      run(async (tx) => {
        const r = await first(
          tx,
          `select count(*) filter (where status in ('present','late'))::int as here, (select count(*) from students where status = 'active')::int as total
           from attendance_records where date = $1 and session = 'morning'`,
          [today],
        );
        const days = await list(
          tx,
          `select count(*) filter (where status in ('present','late'))::int as n from attendance_records where date > $1::date - 14 and date < $1 and session = 'morning' group by date order by date desc limit 6`,
          [today],
        );
        return { key: 'learnersIn', value: r.here, of: r.total, href: '/app/attendance', trend: [...days.map((d) => d.n).reverse(), r.here] };
      }),
    );
    jobs.push(
      run(async (tx) => {
        const r = await first(
          tx,
          `select (select count(*) from staff_attendance where date = $1 and clock_in_at is not null)::int as here, (select count(*) from staff where status = 'active')::int as total`,
          [today],
        );
        return { key: 'staffIn', value: r.here, of: r.total, href: can(auth, 'staff.view', 'staff.manage') ? '/app/staff' : '/app/attendance' };
      }),
    );
  }
  if (can(auth, 'finance.view') && auth.modules.has('finance')) {
    jobs.push(
      run(async (tx) => {
        const r = await first(tx, `select coalesce(sum(amount), 0)::float8 as amount from payments where status = 'confirmed' and student_id is not null and (paid_at at time zone $1)::date = $2`, [tz(), today]);
        const days = await list(
          tx,
          `select coalesce(sum(p.amount), 0)::float8 as n from generate_series($2::date - 6, $2::date, interval '1 day') d
           left join payments p on p.status = 'confirmed' and p.student_id is not null and (p.paid_at at time zone $1)::date = d::date group by d order by d`,
          [tz(), today],
        );
        return { key: 'moneyToday', value: r.amount, href: '/app/finance?tab=payments', trend: days.map((d) => d.n) };
      }),
    );
    jobs.push(
      run(async (tx) => {
        const r = await first(tx, `with ${BAL_CTE} select coalesce(sum(greatest(b.balance, 0)), 0)::float8 as amount from bal b`);
        return { key: 'moneyOwed', value: r.amount, href: '/app/finance?tab=learners' };
      }),
    );
  }
  return (await Promise.all(jobs.map((j) => j.catch((e) => (console.error('[today] pulse', (e as Error).message), null))))).filter((x) => x !== null);
}

todayRoutes.get('/today', async (c) => {
  const auth = requireTenant(c);
  const today = localDate();
  const open = await tenant(auth, (tx) => isSchoolDay(tx, today));
  const on = sources(auth, today, open).filter((s) => s.on);
  const failed: string[] = [];
  const [groups, numbers] = await Promise.all([
    Promise.all(
      on.map((s) =>
        tenant(auth, s.run).catch((e) => {
          console.error(`[today] ${s.name}:`, (e as Error).message);
          failed.push(s.name);
          return [] as TodayCard[];
        }),
      ),
    ),
    pulse(auth, today),
  ]);
  const cards = groups.flat().sort((a, b) => a.rank - b.rank);
  // `failed` lets the screen say "some items could not be loaded" instead of claiming all is done.
  return c.json({ today, schoolDay: open, cards, numbers, failed });
});
