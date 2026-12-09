import type { Tx } from '../../core/db/client.js';
import { localiseDeep } from '../../core/locale/terms.js';
import { localDate, localMinutes, timeToMinutes, lastSchoolDays, isWeekend } from '../../core/lib/time.js';
import { getPolicy } from '../../operations/attendance/routes.js';

/**
 * Deterministic, explainable rules over real records. Each insight states what
 * happened, why it matters, the supporting data, a recommended action and who
 * owns it. Nothing here makes decisions about individuals; it routes attention.
 */
export interface Insight {
  key: string;
  severity: 1 | 2 | 3; // 3 = highest
  category: 'attendance' | 'staffing' | 'setup' | 'academics' | 'finance';
  title: string;
  what: string;
  why: string;
  data: { label: string; value: string; href?: string }[];
  action: string;
  responsible: string;
  status: 'open' | 'acknowledged' | 'resolved';
  source: 'rule';
}

type Draft = Omit<Insight, 'status' | 'source'>;
/** Runs a callback in its own tenant transaction (see core/identity/context.ts `tenant`). */
export type TenantRunner = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

/**
 * Each rule is independent, so they run in parallel, each in its own tenant transaction.
 * On a remote database (Supabase) this turns ~25 sequential round trips into a few.
 */
export async function computeInsights(run: TenantRunner, date = localDate()): Promise<Insight[]> {
  const policy = await run((tx) => getPolicy(tx));
  const nowMins = localMinutes();
  const schoolDay = !isWeekend(date);
  const window = lastSchoolDays(date, 10);
  const rules: ((tx: Tx, out: Draft[]) => Promise<void>)[] = [
    async (tx, out) => {
      // 1. Learners with repeated absence in the last 10 school days.
      const chronic = (
        await tx.query<any>(
          `select s.id, s.first_name || ' ' || s.last_name as name, c.name as class, t.full_name as teacher, count(*)::int as absences
           from attendance_records a join students s on s.id = a.student_id left join classes c on c.id = s.class_id left join staff t on t.id = c.class_teacher_id
           where a.status = 'absent' and a.date between $1 and $2 and s.status = 'active'
           group by s.id, c.name, t.full_name having count(*) >= 3 order by absences desc, name`,
          [window[0], date],
        )
      ).rows;
      if (chronic.length)
        out.push({
          key: 'chronic_absence',
          severity: chronic.length >= 5 ? 3 : 2,
          category: 'attendance',
          title: `${chronic.length} learner${chronic.length > 1 ? 's' : ''} absent 3+ times in the last 10 school days`,
          what: `${chronic.slice(0, 3).map((r) => r.name).join(', ')}${chronic.length > 3 ? ` and ${chronic.length - 3} more` : ''} have repeated absences.`,
          why: 'Repeated absence is an early signal of welfare, health, fees or engagement issues. Early contact improves outcomes.',
          data: chronic.slice(0, 8).map((r) => ({ label: `${r.name} · ${r.class ?? 'No class'}`, value: `${r.absences} absences`, href: `/app/students/${r.id}` })),
          action: 'Class teachers to call guardians today and record the reason. Escalate to the deputy if there is no response.',
          responsible: [...new Set(chronic.map((r) => r.teacher).filter(Boolean))].slice(0, 3).join(', ') || 'Class teachers',
        });

    },
    async (tx, out) => {
      // 2. Registers not taken after the cutoff.
      const cutoff = timeToMinutes(policy.schoolStartsAt) + policy.registerCutoffMinutes;
      if (schoolDay && (date < localDate() || nowMins >= cutoff)) {
        const missing = (
          await tx.query<any>(
            `select c.id, c.name, t.full_name as teacher from classes c left join staff t on t.id = c.class_teacher_id
             where exists(select 1 from students s where s.class_id = c.id and s.status='active')
               and not exists(select 1 from attendance_records a where a.class_id = c.id and a.date = $1) order by c.name`,
            [date],
          )
        ).rows;
        if (missing.length)
          out.push({
            key: 'registers_missing',
            severity: 3,
            category: 'attendance',
            title: `${missing.length} class register${missing.length > 1 ? 's' : ''} not taken today`,
            what: `No attendance has been recorded for ${missing.map((m) => m.name).slice(0, 4).join(', ')}${missing.length > 4 ? '…' : ''}.`,
            why: 'Without a register the school cannot confirm which learners are on site, a safeguarding and emergency-response risk. Guardians of absent learners are not notified.',
            data: missing.map((m) => ({ label: m.name, value: m.teacher ?? 'No class teacher', href: `/app/attendance/register/${m.id}` })),
            action: 'Remind the class teachers now; the deputy can take the register on their behalf if they are away.',
            responsible: 'Deputy Principal',
          });
      }

    },
    async (tx, out) => {
      // 3. Teaching staff not clocked in → lesson coverage + substitute suggestions.
      if (schoolDay && (date < localDate() || nowMins > timeToMinutes(policy.staffClockInBy) + 30)) {
        const notIn = (
          await tx.query<any>(
            `select s.id, s.full_name as name,
               (select string_agg(distinct c.name, ', ') from classes c where c.class_teacher_id = s.id) as class_teacher_of,
               (select json_agg(json_build_object('subjectId', cs.subject_id, 'subject', sub.name, 'class', c.name))
                  from class_subjects cs join subjects sub on sub.id = cs.subject_id join classes c on c.id = cs.class_id where cs.teacher_id = s.id) as lessons
             from staff s where s.status = 'active' and s.is_teaching
               and not exists(select 1 from staff_attendance sa where sa.staff_id = s.id and sa.date = $1 and (sa.clock_in_at is not null or sa.status = 'leave'))
             order by s.full_name`,
            [date],
          )
        ).rows;
        if (notIn.length) {
          const present = (
            await tx.query<any>(
              `select s.id, s.full_name as name, array_agg(distinct cs.subject_id) as subjects
               from staff s join staff_attendance sa on sa.staff_id = s.id and sa.date = $1 and sa.clock_in_at is not null
               left join class_subjects cs on cs.teacher_id = s.id where s.is_teaching group by s.id`,
              [date],
            )
          ).rows;
          const data = notIn.slice(0, 6).map((t) => {
            const subjectIds: string[] = (t.lessons ?? []).map((l: any) => l.subjectId);
            const cover = present.filter((p) => (p.subjects ?? []).some((sid: string) => subjectIds.includes(sid))).map((p) => p.name.split(' ')[0]);
            const n = (t.lessons ?? []).length;
            return {
              label: t.name + (t.class_teacher_of ? ` (class teacher ${t.class_teacher_of})` : ''),
              value: `${n} subject allocation${n === 1 ? '' : 's'} · cover: ${cover.slice(0, 2).join(', ') || 'none teaching same subject'}`,
            };
          });
          out.push({
            key: 'staff_not_clocked_in',
            severity: notIn.length >= 3 ? 3 : 2,
            category: 'staffing',
            title: `${notIn.length} teacher${notIn.length > 1 ? 's have' : ' has'} not clocked in`,
            what: `${notIn.map((t) => t.name).slice(0, 3).join(', ')}${notIn.length > 3 ? ` and ${notIn.length - 3} more` : ''} have no clock-in and no approved leave for today.`,
            why: 'Their classes may be unsupervised. Suggested cover teachers are clocked in and already teach the same learning area.',
            data,
            action: 'Confirm whereabouts, then arrange cover from the suggested teachers. Record leave if it was approved but not logged.',
            responsible: 'Deputy Principal',
          });
        }
      }

    },
    async (tx, out) => {
      // 4. Repeated staff lateness.
      const late = (
        await tx.query<any>(
          `select s.full_name as name, count(*)::int as n from staff_attendance sa join staff s on s.id = sa.staff_id
           where sa.status = 'late' and sa.date between $1 and $2 group by s.id having count(*) >= 3 order by n desc`,
          [window[0], date],
        )
      ).rows;
      if (late.length)
        out.push({
          key: 'staff_repeated_lateness',
          severity: 1,
          category: 'staffing',
          title: `${late.length} staff member${late.length > 1 ? 's' : ''} late 3+ times in 10 school days`,
          what: 'A pattern of late clock-ins, not a single incident.',
          why: 'Persistent lateness affects first-lesson coverage. There may be a valid reason (transport, duties) worth understanding first.',
          data: late.map((r) => ({ label: r.name, value: `${r.n} late arrivals` })),
          action: 'Have a supportive check-in conversation; adjust duties or record an agreed arrangement if appropriate.',
          responsible: 'HR / Principal',
        });

    },
    async (tx, out) => {
      // 5. Setup gaps that weaken accountability.
      const gaps = (
        await tx.query<any>(`select
          (select count(*) from classes where class_teacher_id is null)::int as no_ct,
          (select count(*) from class_subjects where teacher_id is null)::int as no_st,
          (select count(*) from students where class_id is null and status='active')::int as no_class`)
      ).rows[0];
      if (gaps.no_ct || gaps.no_st || gaps.no_class)
        out.push({
          key: 'setup_gaps',
          severity: gaps.no_ct ? 2 : 1,
          category: 'setup',
          title: 'Teaching assignments are incomplete',
          what: [gaps.no_ct && `${gaps.no_ct} class(es) without a class teacher`, gaps.no_st && `${gaps.no_st} learning-area allocation(s) without a teacher`, gaps.no_class && `${gaps.no_class} learner(s) without a class`].filter(Boolean).join('; ') + '.',
          why: 'Unassigned classes have no one accountable for registers, and teacher-level insights cannot be produced.',
          data: [
            { label: 'Classes without class teacher', value: String(gaps.no_ct), href: '/app/classes' },
            { label: 'Learning areas without teacher', value: String(gaps.no_st), href: '/app/classes' },
            { label: 'Learners without class', value: String(gaps.no_class), href: '/app/students' },
          ],
          action: 'Complete teacher allocation in Classes.',
          responsible: 'Academic Director / Deputy',
        });

    },
    async (tx, out) => {
      // 6. Class attendance below 85% this week.
      const weak = (
        await tx.query<any>(
          `select c.name, round(100.0 * count(*) filter (where a.status in ('present','late')) / nullif(count(*),0))::int as rate, count(distinct a.date)::int as days
           from attendance_records a join classes c on c.id = a.class_id where a.date between $1 and $2
           group by c.id having count(distinct a.date) >= 3 and 100.0 * count(*) filter (where a.status in ('present','late')) / nullif(count(*),0) < 85 order by rate`,
          [window[5], date],
        )
      ).rows;
      if (weak.length)
        out.push({
          key: 'class_attendance_low',
          severity: 2,
          category: 'attendance',
          title: `${weak.length} class${weak.length > 1 ? 'es' : ''} below 85% attendance this week`,
          what: `${weak.map((w) => `${w.name} (${w.rate}%)`).join(', ')}.`,
          why: 'Class-wide dips often point to a shared cause (illness, transport route, an event) rather than individual learners.',
          data: weak.map((w) => ({ label: w.name, value: `${w.rate}% over ${w.days} days` })),
          action: 'Ask the class teachers for a likely cause; check for illness clusters with the school nurse.',
          responsible: 'Deputy Principal',
        });

    },
    async (tx, out) => {
      // 7. Lessons today whose teacher is away (approved leave, or not clocked in after school start) with no cover.
      const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
      if (schoolDay && weekday >= 1 && weekday <= 5) {
        const afterStart = date < localDate() || nowMins >= timeToMinutes(policy.schoolStartsAt);
        const uncovered = (
          await tx.query<any>(
            `select s.full_name as teacher, count(*)::int as lessons,
               bool_or(exists(select 1 from leave_requests lr where lr.staff_id = s.id and lr.status = 'approved' and $1 between lr.starts_on and lr.ends_on)) as on_leave
             from timetable_slots ts join staff s on s.id = ts.teacher_id
             where ts.weekday = $2
               and not exists (select 1 from lesson_covers lc where lc.slot_id = ts.id and lc.date = $1)
               and (exists(select 1 from leave_requests lr where lr.staff_id = s.id and lr.status = 'approved' and $1 between lr.starts_on and lr.ends_on)
                    or ($3 and not exists(select 1 from staff_attendance sa where sa.staff_id = s.id and sa.date = $1 and sa.clock_in_at is not null)))
             group by s.id order by lessons desc`,
            [date, weekday, afterStart],
          )
        ).rows;
        const total = uncovered.reduce((n, r) => n + r.lessons, 0);
        if (total)
          out.push({
            key: 'lessons_uncovered',
            severity: total >= 6 ? 3 : 2,
            category: 'staffing',
            title: `${total} lesson${total > 1 ? 's' : ''} today ha${total > 1 ? 've' : 's'} no teacher`,
            what: `${uncovered.map((r) => `${r.teacher} (${r.lessons})`).join(', ')} ${uncovered.length > 1 ? 'are' : 'is'} away and no cover is assigned.`,
            why: 'Unsupervised classes lose learning time and are a safeguarding risk.',
            data: uncovered.map((r) => ({ label: r.teacher, value: `${r.lessons} lesson${r.lessons > 1 ? 's' : ''} · ${r.on_leave ? 'on leave' : 'not clocked in'}`, href: '/app/timetable/cover' })),
            action: 'Open Lesson cover and assign the suggested free teachers (one click each). They are notified by SMS.',
            responsible: 'Deputy Principal',
          });
      }

    },
    async (tx, out) => {
      // 8. Approvals waiting: leave requests and register corrections.
      const waiting = (
        await tx.query<{ leave: number; corrections: number; soonest: string | null }>(
          `select (select count(*) from leave_requests where status = 'pending')::int as leave,
                  (select count(*) from attendance_corrections where status = 'pending')::int as corrections,
                  (select min(starts_on)::text from leave_requests where status = 'pending') as soonest`,
        )
      ).rows[0];
      if (waiting.leave || waiting.corrections)
        out.push({
          key: 'approvals_waiting',
          severity: waiting.soonest && waiting.soonest <= lastSchoolDays(date, 1)[0] ? 2 : 1,
          category: 'staffing',
          title: `${waiting.leave + waiting.corrections} request${waiting.leave + waiting.corrections > 1 ? 's' : ''} waiting for your decision`,
          what: [waiting.leave && `${waiting.leave} leave request${waiting.leave > 1 ? 's' : ''}`, waiting.corrections && `${waiting.corrections} register correction${waiting.corrections > 1 ? 's' : ''}`].filter(Boolean).join(' and ') + ' pending.',
          why: 'Staff plan around leave decisions, and register corrections keep attendance records accurate for guardians and reports.',
          data: [
            ...(waiting.leave ? [{ label: 'Leave requests', value: `${waiting.leave}${waiting.soonest ? ` · earliest starts ${waiting.soonest}` : ''}`, href: '/app/leave' }] : []),
            ...(waiting.corrections ? [{ label: 'Register corrections', value: String(waiting.corrections), href: '/app/attendance/corrections' }] : []),
          ],
          action: 'Approve or decline each request with a short note; the requester is notified.',
          responsible: 'Deputy Principal / HR',
        });

    },
    async (tx, out) => {
      // 9. Learners below expectation (average under "Meeting") in 2+ learning areas this term.
      const term = (await tx.query<{ id: string; name: string }>(`select id, name from academic_periods where is_current limit 1`)).rows[0];
      if (term) {
        const below = (
          await tx.query<any>(
            `with per_area as (
               select r.student_id, a.subject_id, avg(r.points::numeric / ru.max_points) as norm
               from assessment_results r join assessments a on a.id = r.assessment_id join rubrics ru on ru.id = a.rubric_id
               where a.period_id = $1 group by r.student_id, a.subject_id)
             select s.id, s.first_name || ' ' || s.last_name as name, c.name as class, count(*)::int as areas,
               string_agg(sub.name, ', ' order by p.norm) as subjects
             from per_area p join students s on s.id = p.student_id join subjects sub on sub.id = p.subject_id left join classes c on c.id = s.class_id
             where p.norm < 0.625 and s.status = 'active'
             group by s.id, c.name having count(*) >= 2 order by areas desc, name`,
            [term.id],
          )
        ).rows;
        if (below.length)
          out.push({
            key: 'learners_below_expectation',
            severity: below.length >= 8 ? 2 : 1,
            category: 'academics',
            title: `${below.length} learner${below.length > 1 ? 's are' : ' is'} below expectation in 2+ learning areas`,
            what: `${below.slice(0, 3).map((r) => r.name).join(', ')}${below.length > 3 ? ` and ${below.length - 3} more` : ''} are averaging Approaching or Below Expectation this ${term.name}.`,
            why: 'Struggling in several areas at once usually needs a joint plan between the class teacher, subject teachers and the family, not more of the same.',
            data: below.slice(0, 8).map((r) => ({ label: `${r.name} · ${r.class ?? 'No class'}`, value: `${r.areas} areas: ${r.subjects}`, href: `/app/report-cards/${r.id}` })),
            action: 'Class teachers to agree a support plan with subject teachers and share it with guardians at the next contact.',
            responsible: 'Class teachers / Academic Director',
          });
      }

    },
    async (tx, out) => {
      // 10. Fees overdue after the due date.
      const overdue = (
        await tx.query<{ learners: number; amount: number }>(
          `with owed as (
             -- Balance as on the statement (ledger.ts): open invoices − confirmed payments + refunds paid out.
             select i.student_id, sum(i.amount) - coalesce((select sum(p.amount) from payments p where p.student_id = i.student_id and p.status = 'confirmed'), 0)
               + coalesce((select sum(r.amount) from finance_refunds r where r.student_id = i.student_id), 0) as balance,
               min(i.due_date) as due
             from invoices i where i.status = 'open' group by i.student_id)
           select count(*)::int as learners, coalesce(sum(balance), 0)::float8 as amount
           from owed join students s on s.id = owed.student_id where balance > 0 and due < $1 and s.status = 'active'`,
          [date],
        )
      ).rows[0];
      if (overdue.learners)
        out.push({
          key: 'fees_overdue',
          severity: overdue.learners >= 30 ? 2 : 1,
          category: 'finance',
          title: `${overdue.learners} learner${overdue.learners > 1 ? 's have' : ' has'} fees past the due date`,
          what: `KES ${Math.round(overdue.amount).toLocaleString('en-KE')} is overdue across ${overdue.learners} learner${overdue.learners > 1 ? 's' : ''}.`,
          why: 'Collecting early in the term protects the school’s cash flow for salaries, meals and supplies. A friendly reminder recovers most balances.',
          data: [
            { label: 'Learners with overdue balances', value: String(overdue.learners), href: '/app/finance?tab=learners' },
            { label: 'Amount overdue', value: `KES ${Math.round(overdue.amount).toLocaleString('en-KE')}`, href: '/app/finance' },
          ],
          action: 'Send an SMS fee reminder from Fees & payments (it includes the Paybill and each learner’s balance), then follow up the largest balances by phone.',
          responsible: 'Bursar',
        });

    },
  ];
  const [results, states, instType] = await Promise.all([
    Promise.all(rules.map((rule) => run(async (tx) => { const out: Draft[] = []; await rule(tx, out); return out; }))),
    run(async (tx) => new Map(
      (await tx.query<any>(`select insight_key, status from insight_states where for_date = $1`, [date])).rows.map((r) => [r.insight_key, r.status] as [string, string]),
    )),
    run(async (tx) => (await tx.query<{ t: string }>(`select institution_type as t from institutions where id = app_institution_id()`)).rows[0]?.t ?? null),
  ]);
  // Rules are written in school words; universities, colleges and TVETs get their own.
  const out = localiseDeep(results.flat(), instType);
  return out
    .map((i) => ({ ...i, status: (states.get(i.key) ?? 'open') as Insight['status'], source: 'rule' as const }))
    .sort((a, b) => Number(a.status === 'resolved') - Number(b.status === 'resolved') || b.severity - a.severity);
}
