import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { can, requirePerm, tenant, audit, type Env, type TenantAuth } from '../../core/identity/context.js';
import { query, HttpError, forbidden, zDate, zUuid } from '../../core/lib/http.js';
import { addDays, isWeekend, localDate } from '../../core/lib/time.js';
import type { Permission, Module } from '../../core/authz/permissions.js';
import { RUBRIC_PRESETS, levelForAverage, rescale, round2, type Rubric, type RubricLevel } from '../../operations/assessments/cbe.js';
import { csvCell } from '../../operations/assessments/service.js';
import { BAL_CTE } from '../../operations/finance/ledger.js';

/**
 * Reports centre. Every report needs `reports.analytics` plus the permission that guards its
 * data (fees need finance.view, staff punctuality needs staff access…). Each report answers
 * with the same shape (summary tiles, one chart, one table) so the web page renders any of
 * them generically, and `?format=csv` downloads the table. Reads run in parallel, each in its
 * own RLS transaction, so reports stay quick on a remote database.
 */
export const reportRoutes = new Hono<Env>();

type Fmt = 'text' | 'number' | 'percent' | 'money' | 'date';
interface Column { key: string; label: string; format?: Fmt }
interface Report {
  key: string;
  view: string;
  title: string;
  subtitle: string;
  summary: { label: string; value: number | string | null; format?: Fmt }[];
  chart: { type: 'bar' | 'line' | 'pie'; xKey: string; series: { key: string; label: string; stack?: string }[]; data: any[]; format?: Fmt } | null;
  table: { columns: Column[]; rows: any[] };
  note?: string;
}

const DEFS: Record<string, { title: string; description: string; perms: Permission[]; module?: Module; views: { key: string; label: string }[]; filters: ('range' | 'class' | 'period' | 'group')[] }> = {
  attendance: {
    title: 'Attendance',
    description: 'Daily attendance, by class and by learner, and chronic absentees.',
    perms: ['attendance.view', 'students.view'],
    views: [{ key: 'daily', label: 'By day' }, { key: 'class', label: 'By class' }, { key: 'learner', label: 'By learner' }, { key: 'chronic', label: 'Chronic absentees' }],
    filters: ['range', 'class'],
  },
  punctuality: {
    title: 'Staff punctuality',
    description: 'Clock-in times, lateness and on-time rate per staff member.',
    perms: ['attendance.staff.view', 'staff.view'],
    views: [{ key: 'staff', label: 'By staff member' }, { key: 'daily', label: 'By day' }],
    filters: ['range'],
  },
  fees: {
    title: 'Fees',
    description: 'Collections by week or month, arrears ageing and collection by class.',
    perms: ['finance.view'],
    module: 'finance',
    views: [{ key: 'collections', label: 'Collections' }, { key: 'arrears', label: 'Arrears ageing' }, { key: 'class', label: 'By class' }],
    filters: ['range', 'class', 'group'],
  },
  academics: {
    title: 'Academics',
    description: 'Average levels by class and subject, level distribution, most improved and struggling.',
    perms: ['assessments.manage', 'reports.view'],
    views: [{ key: 'matrix', label: 'Class × subject' }, { key: 'distribution', label: 'Level distribution' }, { key: 'movers', label: 'Improved & struggling' }],
    filters: ['period', 'class'],
  },
  enrolment: {
    title: 'Enrolment',
    description: 'Learners by level and gender, and new admissions.',
    perms: ['students.view'],
    views: [{ key: 'level', label: 'By level' }, { key: 'gender', label: 'Gender by class' }, { key: 'admissions', label: 'New admissions' }],
    filters: ['range', 'class'],
  },
};
type Key = keyof typeof DEFS;

const allowed = (auth: TenantAuth, key: Key) => can(auth, ...DEFS[key].perms) && (!DEFS[key].module || auth.modules.has(DEFS[key].module!));

function guard(c: Context<Env>, key: string): TenantAuth {
  const auth = requirePerm(c, 'reports.analytics');
  if (!(key in DEFS)) throw new HttpError(404, 'Report not found');
  const d = DEFS[key as Key];
  if (!can(auth, ...d.perms)) throw forbidden(`You need access to ${d.title.toLowerCase()} to open this report`);
  if (d.module && !auth.modules.has(d.module)) throw new HttpError(402, `${d.title} reports are not included in your plan. Upgrade in Settings → Plan & billing.`);
  return auth;
}

const reader = (auth: TenantAuth) => <T = any,>(sql: string, params: unknown[] = []) => tenant(auth, async (t) => (await t.query<T>(sql, params)).rows);
const rate = (part: number, whole: number) => (whole ? Math.round((1000 * part) / whole) / 10 : null);
const fmtDay = (d: string) => new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));

// ───── Catalogue + filter options
reportRoutes.get('/reports', async (c) => {
  const auth = requirePerm(c, 'reports.analytics');
  const all = reader(auth);
  const [classes, periods] = await Promise.all([
    all(`select c.id, c.name from classes c join levels l on l.id = c.level_id order by l.sort_order, c.name`),
    all(`select p.id, p.name, y.name as year, p.is_current as "isCurrent", p.starts_on::text as "startsOn", p.ends_on::text as "endsOn" from academic_periods p join academic_years y on y.id = p.academic_year_id order by p.starts_on desc`),
  ]);
  const current = periods.find((p: any) => p.isCurrent);
  const today = localDate();
  return c.json({
    reports: Object.entries(DEFS).map(([key, d]) => ({ key, title: d.title, description: d.description, views: d.views, filters: d.filters, allowed: allowed(auth, key as Key) })),
    classes,
    periods,
    defaults: { from: current && current.startsOn <= today ? current.startsOn : addDays(today, -30), to: today, periodId: current?.id ?? periods[0]?.id ?? null },
    currency: auth.locale.currency,
  });
});

const filterSchema = z.object({
  view: z.string().max(30).optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  classId: zUuid.optional().or(z.literal('').transform(() => undefined)),
  periodId: zUuid.optional().or(z.literal('').transform(() => undefined)),
  group: z.enum(['week', 'month']).default('week'),
  format: z.enum(['json', 'csv']).default('json'),
});
type Filters = z.infer<typeof filterSchema> & { from: string; to: string; view: string };

reportRoutes.get('/reports/:key', async (c) => {
  const key = c.req.param('key');
  const auth = guard(c, key);
  const q = query(c, filterSchema);
  const def = DEFS[key as Key];
  const view = q.view && def.views.some((v) => v.key === q.view) ? q.view : def.views[0].key;
  const today = localDate();
  const to = q.to ?? today;
  const from = q.from ?? addDays(to, -29);
  if (to < from) throw new HttpError(422, 'The end date must be on or after the start date', { to: ['Must be on or after the start date'] });
  if (Date.parse(to) - Date.parse(from) > 800 * 86400000) throw new HttpError(422, 'Choose a range of at most two years');
  const f: Filters = { ...q, from, to, view };
  const builders: Record<Key, (a: TenantAuth, f: Filters) => Promise<Report>> = { attendance: attendanceReport, punctuality: punctualityReport, fees: feesReport, academics: academicsReport, enrolment: enrolmentReport };
  const report = await builders[key as Key](auth, f);

  if (q.format === 'csv') {
    const cols = report.table.columns;
    const lines = [cols.map((col) => col.label), ...report.table.rows.map((r) => cols.map((col) => r[col.key]))];
    const csv = '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
    const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    await tenant(auth, (tx) => audit(tx, auth, 'report.exported', 'report', key, { view, from, to, classId: q.classId ?? null, rows: report.table.rows.length }));
    return c.body(csv, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${slug(`${def.title}-${report.view}-${from}-to-${to}`)}.csv"`, 'cache-control': 'no-store' });
  }
  return c.json({ ...report, filters: { from, to, classId: q.classId ?? null, periodId: q.periodId ?? null, group: q.group } });
});

// ═════════════ Attendance
async function attendanceReport(auth: TenantAuth, f: Filters): Promise<Report> {
  const all = reader(auth);
  const params: unknown[] = [f.from, f.to];
  let cls = '';
  if (f.classId) {
    params.push(f.classId);
    cls = `and s.class_id = $3`;
  }
  const base = `from attendance_records a join students s on s.id = a.student_id where a.date between $1 and $2 ${cls}`;
  const counts = `count(*) filter (where a.status='present')::int as present, count(*) filter (where a.status='late')::int as late,
    count(*) filter (where a.status='absent')::int as absent, count(*) filter (where a.status='excused')::int as excused, count(*)::int as total`;
  const perLearner = () =>
    all(
      `select s.id, s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", c.name as "className", ${counts}
       ${base.replace('where', 'left join classes c on c.id = s.class_id where')} group by s.id, s.first_name, s.last_name, s.admission_no, c.name`,
      params,
    );
  const [tot, main] = await Promise.all([
    all(`select ${counts}, count(distinct a.student_id)::int as learners ${base}`, params),
    f.view === 'daily'
      ? all(`select a.date::text as date, ${counts} ${base} group by a.date order by a.date`, params)
      : f.view === 'class'
        ? all(
            `select c.id, c.name, count(distinct a.student_id)::int as learners, ${counts}
             from attendance_records a join students s on s.id = a.student_id join classes c on c.id = s.class_id join levels l on l.id = c.level_id
             where a.date between $1 and $2 ${cls} group by c.id, c.name, l.sort_order order by l.sort_order, c.name`,
            params,
          )
        : perLearner(),
  ]);
  const t = tot[0];
  const withRate = (r: any) => ({ ...r, rate: rate(r.present + r.late, r.total) });
  const learners = f.view === 'learner' || f.view === 'chronic' ? main.map(withRate).sort((a: any, b: any) => (a.rate ?? 101) - (b.rate ?? 101) || a.name.localeCompare(b.name)) : [];
  const chronic = learners.filter((l: any) => l.total >= 3 && l.rate != null && l.rate < 90);
  const summary: Report['summary'] = [
    { label: 'Attendance rate', value: rate(t.present + t.late, t.total), format: 'percent' },
    { label: 'Absences', value: t.absent, format: 'number' },
    { label: 'Late arrivals', value: t.late, format: 'number' },
    { label: 'Learners recorded', value: t.learners, format: 'number' },
  ];
  const sub = `${fmtDay(f.from)} to ${fmtDay(f.to)}`;
  const countCols: Column[] = [
    { key: 'present', label: 'Present', format: 'number' }, { key: 'late', label: 'Late', format: 'number' }, { key: 'absent', label: 'Absent', format: 'number' },
    { key: 'excused', label: 'Excused', format: 'number' }, { key: 'rate', label: 'Rate', format: 'percent' },
  ];
  if (f.view === 'daily') {
    const rows = main.map(withRate);
    return {
      key: 'attendance', view: 'daily', title: 'Attendance by day', subtitle: sub, summary,
      chart: { type: 'line', xKey: 'date', series: [{ key: 'rate', label: 'Attendance rate' }], data: rows, format: 'percent' },
      table: { columns: [{ key: 'date', label: 'Date', format: 'date' }, ...countCols], rows },
    };
  }
  if (f.view === 'class') {
    const rows = main.map(withRate);
    return {
      key: 'attendance', view: 'class', title: 'Attendance by class', subtitle: sub, summary,
      chart: { type: 'bar', xKey: 'name', series: [{ key: 'rate', label: 'Attendance rate' }], data: rows, format: 'percent' },
      table: { columns: [{ key: 'name', label: 'Class' }, { key: 'learners', label: 'Learners', format: 'number' }, ...countCols], rows },
    };
  }
  const learnerCols: Column[] = [{ key: 'name', label: 'Learner' }, { key: 'admissionNo', label: 'Adm. no' }, { key: 'className', label: 'Class' }, ...countCols];
  if (f.view === 'chronic') {
    const byClass = new Map<string, number>();
    for (const l of chronic) byClass.set(l.className ?? 'No class', (byClass.get(l.className ?? 'No class') ?? 0) + 1);
    return {
      key: 'attendance', view: 'chronic', title: 'Chronic absentees', subtitle: `${sub} · learners who missed 10% or more of recorded days`,
      summary: [...summary.slice(0, 1), { label: 'Chronic absentees', value: chronic.length, format: 'number' }, { label: 'Share of learners', value: rate(chronic.length, t.learners), format: 'percent' }],
      chart: { type: 'bar', xKey: 'className', series: [{ key: 'count', label: 'Chronic absentees' }], data: [...byClass.entries()].map(([className, count]) => ({ className, count })) },
      table: { columns: learnerCols, rows: chronic },
    };
  }
  return {
    key: 'attendance', view: 'learner', title: 'Attendance by learner', subtitle: `${sub} · lowest attendance first`, summary,
    chart: { type: 'bar', xKey: 'name', series: [{ key: 'rate', label: 'Attendance rate' }], data: learners.slice(0, 15), format: 'percent' },
    table: { columns: learnerCols, rows: learners },
  };
}

// ═════════════ Staff punctuality
async function punctualityReport(auth: TenantAuth, f: Filters): Promise<Report> {
  const all = reader(auth);
  const zone = auth.locale.timezone;
  const mins = `extract(epoch from (sa.clock_in_at at time zone $3)::time) / 60`;
  const [tot, rows] = await Promise.all([
    all(
      `select count(*) filter (where sa.status='on_time')::int as "onTime", count(*) filter (where sa.status='late')::int as late, count(*)::int as days,
         count(distinct sa.staff_id)::int as staff, round(avg(${mins}))::int as "avgMinutes"
       from staff_attendance sa where sa.date between $1 and $2 and sa.clock_in_at is not null`,
      [f.from, f.to, zone],
    ),
    f.view === 'daily'
      ? all(
          `select sa.date::text as date, count(*) filter (where sa.status='on_time')::int as "onTime", count(*) filter (where sa.status='late')::int as late, count(*)::int as days,
             round(avg(${mins}))::int as "avgMinutes"
           from staff_attendance sa where sa.date between $1 and $2 and sa.clock_in_at is not null group by sa.date order by sa.date`,
          [f.from, f.to, zone],
        )
      : all(
          `select s.id, s.full_name as name, s.job_title as "jobTitle", count(sa.id) filter (where sa.status='on_time')::int as "onTime",
             count(sa.id) filter (where sa.status='late')::int as late, count(sa.id) filter (where sa.clock_in_at is not null)::int as days,
             round(avg(${mins}))::int as "avgMinutes", count(sa.id) filter (where sa.early_departure)::int as "earlyOut"
           from staff s left join staff_attendance sa on sa.staff_id = s.id and sa.date between $1 and $2
           where s.status <> 'exited' group by s.id, s.full_name, s.job_title order by s.full_name`,
          [f.from, f.to, zone],
        ),
  ]);
  let schoolDays = 0;
  for (let d = f.from; d <= f.to; d = addDays(d, 1)) if (!isWeekend(d)) schoolDays++;
  const hm = (m: number | null) => (m == null ? null : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  const t = tot[0];
  const summary: Report['summary'] = [
    { label: 'On-time rate', value: rate(t.onTime, t.days), format: 'percent' },
    { label: 'Late clock-ins', value: t.late, format: 'number' },
    { label: 'Average clock-in', value: hm(t.avgMinutes), format: 'text' },
    { label: 'Staff clocking in', value: t.staff, format: 'number' },
  ];
  const sub = `${fmtDay(f.from)} to ${fmtDay(f.to)} · ${schoolDays} school day${schoolDays === 1 ? '' : 's'}`;
  if (f.view === 'daily') {
    const data = rows.map((r: any) => ({ ...r, avgClockIn: hm(r.avgMinutes), rate: rate(r.onTime, r.days) }));
    return {
      key: 'punctuality', view: 'daily', title: 'Staff punctuality by day', subtitle: sub, summary,
      chart: { type: 'bar', xKey: 'date', series: [{ key: 'onTime', label: 'On time', stack: 'a' }, { key: 'late', label: 'Late', stack: 'a' }], data },
      table: { columns: [{ key: 'date', label: 'Date', format: 'date' }, { key: 'days', label: 'Clocked in', format: 'number' }, { key: 'onTime', label: 'On time', format: 'number' }, { key: 'late', label: 'Late', format: 'number' }, { key: 'avgClockIn', label: 'Average clock-in' }, { key: 'rate', label: 'On-time rate', format: 'percent' }], rows: data },
    };
  }
  const data = rows
    .map((r: any) => ({ ...r, avgClockIn: hm(r.avgMinutes), missed: Math.max(0, schoolDays - r.days), rate: rate(r.onTime, r.days) }))
    .sort((a: any, b: any) => (a.rate ?? 101) - (b.rate ?? 101) || a.name.localeCompare(b.name));
  return {
    key: 'punctuality', view: 'staff', title: 'Staff punctuality', subtitle: `${sub} · least punctual first`, summary,
    chart: { type: 'bar', xKey: 'name', series: [{ key: 'rate', label: 'On-time rate' }], data: data.filter((r: any) => r.days).slice(0, 15), format: 'percent' },
    table: {
      columns: [{ key: 'name', label: 'Staff member' }, { key: 'jobTitle', label: 'Role' }, { key: 'days', label: 'Days clocked in', format: 'number' }, { key: 'missed', label: 'No clock-in', format: 'number' }, { key: 'onTime', label: 'On time', format: 'number' }, { key: 'late', label: 'Late', format: 'number' }, { key: 'earlyOut', label: 'Left early', format: 'number' }, { key: 'avgClockIn', label: 'Average clock-in' }, { key: 'rate', label: 'On-time rate', format: 'percent' }],
      rows: data,
    },
    note: 'Days without a clock-in include approved leave and days the staff member was not scheduled.',
  };
}

// ═════════════ Fees
async function feesReport(auth: TenantAuth, f: Filters): Promise<Report> {
  const all = reader(auth);
  const zone = auth.locale.timezone;
  const clsParam = f.classId ?? null;
  const [tot, main] = await Promise.all([
    all(
      `select coalesce((select sum(p.amount) from payments p join students s on s.id = p.student_id where p.status = 'confirmed' and (p.paid_at at time zone $3)::date between $1 and $2 and ($4::uuid is null or s.class_id = $4)), 0)::float8 as collected,
         coalesce((select count(*) from payments p join students s on s.id = p.student_id where p.status = 'confirmed' and (p.paid_at at time zone $3)::date between $1 and $2 and ($4::uuid is null or s.class_id = $4)), 0)::int as payments,
         b.billed, b.paid, b.outstanding
       from (with ${BAL_CTE}
         -- Same ledger as the statement: refunds of credit put money back on the balance.
         select coalesce(sum(b.billed), 0)::float8 as billed, coalesce(sum(b.billed - b.balance), 0)::float8 as paid,
           coalesce(sum(greatest(b.balance, 0)), 0)::float8 as outstanding
         from bal b join students s on s.id = b.student_id where ($4::uuid is null or s.class_id = $4)) b`,
      [f.from, f.to, zone, clsParam],
    ),
    f.view === 'collections'
      ? all(
          `select date_trunc('${f.group}', (p.paid_at at time zone $3)::date)::date::text as period, count(*)::int as payments, sum(p.amount)::float8 as amount,
             coalesce(sum(p.amount) filter (where p.method = 'mpesa'), 0)::float8 as mpesa, coalesce(sum(p.amount) filter (where p.method = 'bank'), 0)::float8 as bank,
             coalesce(sum(p.amount) filter (where p.method = 'cash'), 0)::float8 as cash, coalesce(sum(p.amount) filter (where p.method = 'cheque'), 0)::float8 as cheque
           from payments p join students s on s.id = p.student_id
           where p.status = 'confirmed' and (p.paid_at at time zone $3)::date between $1 and $2 and ($4::uuid is null or s.class_id = $4)
           group by 1 order by 1`,
          [f.from, f.to, zone, clsParam],
        )
      : f.view === 'arrears'
        ? all(
            `select s.id, s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", c.name as "className",
               (coalesce((select sum(p.amount) from payments p where p.student_id = s.id and p.status = 'confirmed'), 0)
                 - coalesce((select sum(r.amount) from finance_refunds r where r.student_id = s.id), 0))::float8 as paid,
               coalesce((select json_agg(json_build_object('amount', i.amount::float8, 'due', coalesce(i.due_date, i.issued_on + 30)::text) order by coalesce(i.due_date, i.issued_on + 30))
                         from invoices i where i.student_id = s.id and i.status = 'open'), '[]') as invoices
             from students s left join classes c on c.id = s.class_id
             where ($1::uuid is null or s.class_id = $1) and exists (select 1 from invoices i where i.student_id = s.id and i.status = 'open')`,
            [clsParam],
          )
        : all(
            `with bal as (
               select s.id, s.class_id, coalesce((select sum(amount) from invoices i where i.student_id = s.id and i.status = 'open'), 0)::float8 as billed,
                 (coalesce((select sum(amount) from payments p where p.student_id = s.id and p.status = 'confirmed'), 0)
                   - coalesce((select sum(amount) from finance_refunds r where r.student_id = s.id), 0))::float8 as paid,
                 coalesce((select sum(amount) from payments p where p.student_id = s.id and p.status = 'confirmed' and (p.paid_at at time zone $3)::date between $1 and $2), 0)::float8 as "inRange"
               from students s where s.status = 'active')
             select c.id, c.name, count(b.id)::int as learners, sum(b.billed)::float8 as billed, sum(b.paid)::float8 as paid, sum(b."inRange")::float8 as "collectedInRange",
               sum(greatest(b.billed - b.paid, 0))::float8 as outstanding, count(*) filter (where b.billed - b.paid > 0)::int as owing
             from classes c join levels l on l.id = c.level_id join bal b on b.class_id = c.id
             where ($4::uuid is null or c.id = $4) group by c.id, c.name, l.sort_order order by l.sort_order, c.name`,
            [f.from, f.to, zone, clsParam],
          ),
  ]);
  const t = tot[0];
  const outstanding = round2(t.outstanding);
  const summary: Report['summary'] = [
    { label: 'Collected in range', value: t.collected, format: 'money' },
    { label: 'Payments', value: t.payments, format: 'number' },
    { label: 'Outstanding now', value: outstanding, format: 'money' },
    { label: 'Collection rate (all time)', value: rate(Math.min(t.paid, t.billed), t.billed), format: 'percent' },
  ];
  const sub = `${fmtDay(f.from)} to ${fmtDay(f.to)}`;
  if (f.view === 'collections') {
    const rows = main.map((r: any) => ({ ...r, label: f.group === 'month' ? new Intl.DateTimeFormat('en-KE', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(r.period + 'T00:00:00Z')) : `Week of ${fmtDay(r.period)}` }));
    return {
      key: 'fees', view: 'collections', title: `Collections by ${f.group}`, subtitle: sub, summary,
      chart: { type: 'bar', xKey: 'label', series: [{ key: 'amount', label: 'Collected' }], data: rows, format: 'money' },
      table: {
        columns: [{ key: 'label', label: f.group === 'month' ? 'Month' : 'Week' }, { key: 'payments', label: 'Payments', format: 'number' }, { key: 'mpesa', label: 'M-Pesa', format: 'money' }, { key: 'bank', label: 'Bank', format: 'money' }, { key: 'cash', label: 'Cash', format: 'money' }, { key: 'cheque', label: 'Cheque', format: 'money' }, { key: 'amount', label: 'Total', format: 'money' }],
        rows,
      },
    };
  }
  if (f.view === 'arrears') {
    // Payments settle the oldest invoices first; what is left is aged from its due date.
    const asOf = f.to;
    const buckets = { notDue: 0, d30: 0, d60: 0, d60plus: 0 };
    const rows: any[] = [];
    for (const l of main) {
      let credit = l.paid;
      const r = { name: l.name, admissionNo: l.admissionNo, className: l.className, notDue: 0, d30: 0, d60: 0, d60plus: 0, balance: 0, oldestDue: null as string | null };
      for (const inv of (typeof l.invoices === 'string' ? JSON.parse(l.invoices) : l.invoices) as { amount: number; due: string }[]) {
        const used = Math.min(credit, inv.amount);
        credit -= used;
        const left = round2(inv.amount - used);
        if (left <= 0) continue;
        const age = Math.round((Date.parse(asOf) - Date.parse(inv.due)) / 86400000);
        const k = age < 0 ? 'notDue' : age <= 30 ? 'd30' : age <= 60 ? 'd60' : 'd60plus';
        r[k] = round2(r[k] + left);
        r.balance = round2(r.balance + left);
        r.oldestDue ??= inv.due;
      }
      if (r.balance <= 0) continue;
      for (const k of Object.keys(buckets) as (keyof typeof buckets)[]) buckets[k] = round2(buckets[k] + r[k]);
      rows.push(r);
    }
    rows.sort((a, b) => b.d60plus - a.d60plus || b.balance - a.balance);
    return {
      key: 'fees', view: 'arrears', title: 'Arrears ageing', subtitle: `As at ${fmtDay(asOf)} · days past the invoice due date`,
      summary: [{ label: 'Outstanding', value: round2(buckets.notDue + buckets.d30 + buckets.d60 + buckets.d60plus), format: 'money' }, { label: '0–30 days', value: buckets.d30, format: 'money' }, { label: '31–60 days', value: buckets.d60, format: 'money' }, { label: 'Over 60 days', value: buckets.d60plus, format: 'money' }],
      chart: { type: 'bar', xKey: 'bucket', series: [{ key: 'amount', label: 'Outstanding' }], format: 'money', data: [{ bucket: 'Not yet due', amount: buckets.notDue }, { bucket: '0–30 days', amount: buckets.d30 }, { bucket: '31–60 days', amount: buckets.d60 }, { bucket: 'Over 60 days', amount: buckets.d60plus }] },
      table: {
        columns: [{ key: 'name', label: 'Learner' }, { key: 'admissionNo', label: 'Adm. no' }, { key: 'className', label: 'Class' }, { key: 'oldestDue', label: 'Oldest due', format: 'date' }, { key: 'notDue', label: 'Not yet due', format: 'money' }, { key: 'd30', label: '0–30 days', format: 'money' }, { key: 'd60', label: '31–60 days', format: 'money' }, { key: 'd60plus', label: 'Over 60 days', format: 'money' }, { key: 'balance', label: 'Balance', format: 'money' }],
        rows,
      },
    };
  }
  const rows = main.map((r: any) => ({ ...r, rate: rate(Math.min(r.paid, r.billed), r.billed) }));
  return {
    key: 'fees', view: 'class', title: 'Fees by class', subtitle: `Balances now · collected ${sub}`, summary,
    chart: { type: 'bar', xKey: 'name', series: [{ key: 'paid', label: 'Paid', stack: 'a' }, { key: 'outstanding', label: 'Outstanding', stack: 'a' }], data: rows, format: 'money' },
    table: {
      columns: [{ key: 'name', label: 'Class' }, { key: 'learners', label: 'Learners', format: 'number' }, { key: 'billed', label: 'Billed', format: 'money' }, { key: 'paid', label: 'Paid', format: 'money' }, { key: 'collectedInRange', label: 'Collected in range', format: 'money' }, { key: 'outstanding', label: 'Outstanding', format: 'money' }, { key: 'owing', label: 'Learners owing', format: 'number' }, { key: 'rate', label: 'Collection rate', format: 'percent' }],
      rows,
    },
  };
}

// ═════════════ Academics
async function academicsReport(auth: TenantAuth, f: Filters): Promise<Report> {
  const all = reader(auth);
  const [periods, rubrics] = await Promise.all([
    all(`select p.id, p.name, y.name as year, p.is_current as "isCurrent" from academic_periods p join academic_years y on y.id = p.academic_year_id order by p.starts_on desc`),
    all(`select id, name, scale, levels, max_points as "maxPoints" from rubrics where is_active limit 1`),
  ]);
  const period = periods.find((p: any) => p.id === f.periodId) ?? periods.find((p: any) => p.isCurrent) ?? periods[0];
  const r0 = rubrics[0];
  const rubric: Rubric = r0
    ? { id: r0.id, name: r0.name, scale: r0.scale, maxPoints: r0.maxPoints, levels: [...((typeof r0.levels === 'string' ? JSON.parse(r0.levels) : r0.levels) as RubricLevel[])].sort((a, b) => b.points - a.points) }
    : { id: '', name: RUBRIC_PRESETS.cbe4.name, scale: 'cbe4', maxPoints: RUBRIC_PRESETS.cbe4.levels.length, levels: [...RUBRIC_PRESETS.cbe4.levels].sort((a, b) => b.points - a.points) };
  const rows: { studentId: string; name: string; admissionNo: string; classId: string; className: string; classSort: number; subject: string; points: number; max: number; date: string }[] = period
    ? await all(
        `select r.student_id as "studentId", s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", c.id as "classId", c.name as "className",
           l.sort_order as "classSort", sub.name as subject, r.points, rb.max_points as max, a.assessed_on::text as date
         from assessment_results r join assessments a on a.id = r.assessment_id join rubrics rb on rb.id = a.rubric_id join subjects sub on sub.id = a.subject_id
         join students s on s.id = r.student_id join classes c on c.id = a.class_id join levels l on l.id = c.level_id
         where a.period_id = $1 and ($2::uuid is null or a.class_id = $2)`,
        [period.id, f.classId ?? null],
      )
    : [];
  const pts = (r: { points: number; max: number }) => rescale(r.points, r.max, rubric.maxPoints);
  const lvl = (avg: number) => levelForAverage(rubric, avg);
  const subjects = [...new Set(rows.map((r) => r.subject))].sort();
  const overallAvg = rows.length ? rows.reduce((t, r) => t + pts(r), 0) / rows.length : null;
  const learnersAssessed = new Set(rows.map((r) => r.studentId)).size;
  const meeting = rubric.levels.find((l) => l.band === 'ME');
  const meetingShare = rows.length && meeting ? rate(rows.filter((r) => Math.round(pts(r)) >= meeting.points).length, rows.length) : null;
  const summary: Report['summary'] = [
    { label: 'Average level', value: overallAvg == null ? null : `${lvl(overallAvg).code} (${round2(overallAvg)})`, format: 'text' },
    { label: 'Meeting expectations or better', value: meetingShare, format: 'percent' },
    { label: 'Results recorded', value: rows.length, format: 'number' },
    { label: 'Learners assessed', value: learnersAssessed, format: 'number' },
  ];
  const sub = `${period ? `${period.name} ${period.year}` : 'No term'} · ${rubric.name} (1 to ${rubric.maxPoints} points)`;

  if (f.view === 'distribution') {
    const levels = [...rubric.levels].sort((a, b) => a.points - b.points);
    const tally = new Map<string, Map<string, number>>();
    const overall = new Map<string, number>();
    for (const r of rows) {
      const code = lvl(pts(r)).code;
      const m = tally.get(r.subject) ?? new Map();
      m.set(code, (m.get(code) ?? 0) + 1);
      tally.set(r.subject, m);
      overall.set(code, (overall.get(code) ?? 0) + 1);
    }
    const tableRows = subjects.map((s) => {
      const m = tally.get(s)!;
      const n = [...m.values()].reduce((a, b) => a + b, 0);
      const row: any = { subject: s, total: n };
      for (const l of levels) row[l.code] = m.get(l.code) ?? 0;
      return row;
    });
    return {
      key: 'academics', view: 'distribution', title: 'Distribution of levels', subtitle: sub, summary,
      chart: { type: 'bar', xKey: 'level', series: [{ key: 'count', label: 'Results' }], data: levels.map((l) => ({ level: `${l.code}`, label: l.label, count: overall.get(l.code) ?? 0, share: rate(overall.get(l.code) ?? 0, rows.length) })) },
      table: { columns: [{ key: 'subject', label: 'Subject' }, ...levels.map((l) => ({ key: l.code, label: `${l.code} · ${l.label}`, format: 'number' as Fmt })), { key: 'total', label: 'Results', format: 'number' }], rows: tableRows },
    };
  }

  if (f.view === 'movers') {
    // Within the term: earlier half of a learner's results vs the later half.
    const byLearner = new Map<string, typeof rows>();
    for (const r of rows) byLearner.set(r.studentId, [...(byLearner.get(r.studentId) ?? []), r]);
    const learners = [...byLearner.values()].map((rs) => {
      const sorted = [...rs].sort((a, b) => a.date.localeCompare(b.date));
      const half = Math.floor(sorted.length / 2);
      const avg = (xs: typeof rows) => (xs.length ? xs.reduce((t, r) => t + pts(r), 0) / xs.length : null);
      const early = avg(sorted.slice(0, half)), recent = avg(sorted.slice(half)), overall = avg(sorted)!;
      return {
        name: rs[0].name, admissionNo: rs[0].admissionNo, className: rs[0].className, results: rs.length,
        early: early == null ? null : round2(early), recent: recent == null ? null : round2(recent), change: early == null || recent == null ? null : round2(recent - early),
        average: round2(overall), level: lvl(overall).code,
      };
    });
    const improved = learners.filter((l) => l.change != null && l.results >= 4 && l.change > 0).sort((a, b) => b.change! - a.change!).slice(0, 15).map((l) => ({ ...l, group: 'Most improved' }));
    const struggling = learners.filter((l) => l.results >= 2).sort((a, b) => a.average - b.average || (a.change ?? 0) - (b.change ?? 0)).slice(0, 15).map((l) => ({ ...l, group: 'Needs support' }));
    return {
      key: 'academics', view: 'movers', title: 'Most improved and struggling', subtitle: `${sub} · earlier results compared with recent ones`, summary,
      chart: { type: 'bar', xKey: 'name', series: [{ key: 'change', label: 'Change in average points' }], data: [...improved.slice(0, 8), ...[...struggling].filter((s) => (s.change ?? 0) < 0).slice(0, 7)] },
      table: {
        columns: [{ key: 'group', label: 'Group' }, { key: 'name', label: 'Learner' }, { key: 'admissionNo', label: 'Adm. no' }, { key: 'className', label: 'Class' }, { key: 'early', label: 'Earlier average', format: 'number' }, { key: 'recent', label: 'Recent average', format: 'number' }, { key: 'change', label: 'Change', format: 'number' }, { key: 'average', label: 'Term average', format: 'number' }, { key: 'level', label: 'Level' }],
        rows: [...improved, ...struggling],
      },
    };
  }

  // Class × subject matrix of average points.
  const cells = new Map<string, { sum: number; n: number }>();
  const classMeta = new Map<string, { name: string; sort: number }>();
  const subjAgg = new Map<string, { sum: number; n: number }>();
  for (const r of rows) {
    const k = `${r.classId}|${r.subject}`;
    const c = cells.get(k) ?? { sum: 0, n: 0 };
    c.sum += pts(r);
    c.n++;
    cells.set(k, c);
    classMeta.set(r.classId, { name: r.className, sort: r.classSort });
    const s = subjAgg.get(r.subject) ?? { sum: 0, n: 0 };
    s.sum += pts(r);
    s.n++;
    subjAgg.set(r.subject, s);
  }
  const tableRows = [...classMeta.entries()]
    .sort((a, b) => a[1].sort - b[1].sort || a[1].name.localeCompare(b[1].name))
    .map(([cid, m]) => {
      const row: any = { className: m.name };
      let sum = 0, n = 0;
      for (const s of subjects) {
        const c = cells.get(`${cid}|${s}`);
        row[s] = c ? round2(c.sum / c.n) : null;
        if (c) (sum += c.sum), (n += c.n);
      }
      row.overall = n ? round2(sum / n) : null;
      row.level = n ? lvl(sum / n).code : null;
      return row;
    });
  return {
    key: 'academics', view: 'matrix', title: 'Average level by class and subject', subtitle: `${sub} · average points`, summary,
    chart: { type: 'bar', xKey: 'subject', series: [{ key: 'average', label: 'Average points' }], data: subjects.map((s) => ({ subject: s, average: round2(subjAgg.get(s)!.sum / subjAgg.get(s)!.n) })) },
    table: { columns: [{ key: 'className', label: 'Class' }, ...subjects.map((s) => ({ key: s, label: s, format: 'number' as Fmt })), { key: 'overall', label: 'Overall', format: 'number' }, { key: 'level', label: 'Level' }], rows: tableRows },
  };
}

// ═════════════ Enrolment
async function enrolmentReport(auth: TenantAuth, f: Filters): Promise<Report> {
  const all = reader(auth);
  const cls = f.classId ?? null;
  const [tot, main] = await Promise.all([
    all(
      `select count(*) filter (where status = 'active')::int as active, count(*) filter (where status = 'active' and gender = 'female')::int as female,
         count(*) filter (where status = 'active' and gender = 'male')::int as male, count(*) filter (where admitted_on between $1 and $2)::int as admitted,
         count(*) filter (where status in ('transferred','withdrawn'))::int as left
       from students where ($3::uuid is null or class_id = $3)`,
      [f.from, f.to, cls],
    ),
    f.view === 'admissions'
      ? all(
          `select s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", c.name as "className", s.gender, s.admitted_on::text as "admittedOn", s.status
           from students s left join classes c on c.id = s.class_id where s.admitted_on between $1 and $2 and ($3::uuid is null or s.class_id = $3) order by s.admitted_on desc, s.first_name`,
          [f.from, f.to, cls],
        )
      : f.view === 'gender'
        ? all(
            `select c.name, count(s.id) filter (where s.gender = 'female')::int as female, count(s.id) filter (where s.gender = 'male')::int as male, count(s.id)::int as total, c.capacity
             from classes c join levels l on l.id = c.level_id left join students s on s.class_id = c.id and s.status = 'active'
             where ($1::uuid is null or c.id = $1) group by c.id, c.name, c.capacity, l.sort_order order by l.sort_order, c.name`,
            [cls],
          )
        : all(
            `select l.name, count(distinct c.id)::int as classes, count(s.id) filter (where s.gender = 'female')::int as female, count(s.id) filter (where s.gender = 'male')::int as male, count(s.id)::int as total
             from levels l left join classes c on c.level_id = l.id left join students s on s.class_id = c.id and s.status = 'active'
             where ($1::uuid is null or c.id = $1) group by l.id, l.name, l.sort_order having count(c.id) > 0 order by l.sort_order`,
            [cls],
          ),
  ]);
  const t = tot[0];
  const summary: Report['summary'] = [
    { label: 'Active learners', value: t.active, format: 'number' },
    { label: 'Female', value: rate(t.female, t.active), format: 'percent' },
    { label: 'Male', value: rate(t.male, t.active), format: 'percent' },
    { label: 'New admissions in range', value: t.admitted, format: 'number' },
  ];
  if (f.view === 'admissions') {
    const byMonth = new Map<string, number>();
    for (const r of main) byMonth.set(r.admittedOn.slice(0, 7), (byMonth.get(r.admittedOn.slice(0, 7)) ?? 0) + 1);
    const data = [...byMonth.entries()].sort().map(([m, count]) => ({ month: new Intl.DateTimeFormat('en-KE', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(m + '-01T00:00:00Z')), count }));
    return {
      key: 'enrolment', view: 'admissions', title: 'New admissions', subtitle: `${fmtDay(f.from)} to ${fmtDay(f.to)}`, summary,
      chart: { type: 'bar', xKey: 'month', series: [{ key: 'count', label: 'Admissions' }], data },
      table: { columns: [{ key: 'admittedOn', label: 'Admitted', format: 'date' }, { key: 'name', label: 'Learner' }, { key: 'admissionNo', label: 'Adm. no' }, { key: 'className', label: 'Class' }, { key: 'gender', label: 'Gender' }, { key: 'status', label: 'Status' }], rows: main },
    };
  }
  if (f.view === 'gender') {
    const rows = main.map((r: any) => ({ ...r, femaleShare: rate(r.female, r.total), fill: r.capacity ? rate(r.total, r.capacity) : null }));
    return {
      key: 'enrolment', view: 'gender', title: 'Gender by class', subtitle: 'Active learners today', summary,
      chart: { type: 'pie', xKey: 'name', series: [{ key: 'value', label: 'Learners' }], data: [{ name: 'Female', value: t.female }, { name: 'Male', value: t.male }, ...(t.active - t.female - t.male > 0 ? [{ name: 'Not recorded', value: t.active - t.female - t.male }] : [])] },
      table: { columns: [{ key: 'name', label: 'Class' }, { key: 'female', label: 'Female', format: 'number' }, { key: 'male', label: 'Male', format: 'number' }, { key: 'total', label: 'Total', format: 'number' }, { key: 'femaleShare', label: 'Female share', format: 'percent' }, { key: 'capacity', label: 'Capacity', format: 'number' }, { key: 'fill', label: 'Full', format: 'percent' }], rows },
    };
  }
  return {
    key: 'enrolment', view: 'level', title: 'Enrolment by level', subtitle: 'Active learners today', summary,
    chart: { type: 'bar', xKey: 'name', series: [{ key: 'female', label: 'Female', stack: 'a' }, { key: 'male', label: 'Male', stack: 'a' }], data: main },
    table: { columns: [{ key: 'name', label: 'Level' }, { key: 'classes', label: 'Classes', format: 'number' }, { key: 'female', label: 'Female', format: 'number' }, { key: 'male', label: 'Male', format: 'number' }, { key: 'total', label: 'Total', format: 'number' }], rows: main },
  };
}
