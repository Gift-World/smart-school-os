import { useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { CalendarCheck2, CheckCircle2, Clock, LogIn, QrCode, School, Megaphone, Wallet, BookOpen, Phone, Sun, Star, UserRound } from '../../components/icons';
import { useApi } from '../../lib/hooks';
import { TodayTimetableCard } from '../timetable';
import { ParentFeesPanel } from '../finance';
import { MyCalendarCard } from '../calendar';
import { MyHomeworkCard, TeacherHomeworkCard } from '../homework';
import { useTerms } from '../../lib/terms';
import { firstNameOf } from '../../lib/format';
import { useChildDay, TodayLessons, TodayMenu, RecentResults, TellTheSchool, SchoolContacts, SafetyAndConsent, RecentAlerts, KidHome, ParentNotesCard, AssessmentsToFinishCard } from './Portal';
import { CampusDutyCards, ParentCampusCard } from '../campus';
import { BoardingDutyCard, ParentBoardingCard } from '../boarding';
import { MyPayslipsCard } from '../payroll';
import { ReportCardView } from '../assessments';
import { fmtMoney, fmtMoneyShort } from '../../lib/format';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtLongDate, fmtTime, greeting, timeAgo } from '../../lib/format';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Progress, Skeleton, Spinner, useToast } from '../../components/ui';

// ───── Shared: personal clock-in card
export function ClockCard() {
  const { data, loading, reload, error } = useApi<any>('/attendance/me');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  if (error) return null;
  if (loading && !data) return <Skeleton className="h-28" />;
  if (!data?.staffId) return null;
  const t = data.today;
  const act = async (action: 'in' | 'out') => {
    setBusy(true);
    try {
      const r = await api.post<any>('/attendance/clock', { action });
      toast(r.status === 'clocked_in' ? (r.late ? 'Clocked in (late)' : 'Clocked in') : r.status === 'clocked_out' ? 'Clocked out' : 'Already recorded');
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-4 p-5">
        <span className={clsx('rounded-xl p-2.5', t?.clockInAt ? 'bg-growth-soft text-growth' : 'bg-amber-50 text-amber-600')}>
          {t?.clockInAt ? <CheckCircle2 className="h-5 w-5" /> : <Clock className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {t?.clockOutAt ? `Clocked out at ${fmtTime(t.clockOutAt)}` : t?.clockInAt ? `Clocked in at ${fmtTime(t.clockInAt)}` : 'You haven’t clocked in today'}
          </p>
          <p className="text-xs text-ink-soft">
            {t?.clockInAt
              ? `${t.status === 'late' ? 'Late arrival' : 'On time'} · via ${t.method === 'qr' ? 'gate QR' : 'self-reported'}`
              : data.policy.allowSelfClockIn
                ? `Clock in by ${data.policy.staffClockInBy.slice(0, 5)}`
                : `Scan the QR code at the gate with your phone camera (by ${data.policy.staffClockInBy.slice(0, 5)})`}
          </p>
        </div>
        {data.policy.allowSelfClockIn && !t?.clockInAt && <Button loading={busy} onClick={() => act('in')}><LogIn className="h-4 w-4" /> Clock in</Button>}
        {data.policy.allowSelfClockIn && t?.clockInAt && !t.clockOutAt && (
          <Button variant="secondary" loading={busy} onClick={() => act('out')}>Clock out</Button>
        )}
        {!data.policy.allowSelfClockIn && !t?.clockOutAt && (
          <Badge tone="neutral"><QrCode className="h-3.5 w-3.5" /> {t?.clockInAt ? 'Scan at the gate to clock out' : 'QR at gate'}</Badge>
        )}
      </div>
    </Card>
  );
}

function AnnouncementList({ items }: { items: any[] }) {
  if (!items.length) return <EmptyState icon={<Megaphone className="h-5 w-5" />} title="No announcements" />;
  return (
    <ul className="divide-y divide-surface-line">
      {items.map((a) => (
        <li key={a.id} className="px-5 py-3">
          <p className="text-sm font-medium">{a.title}</p>
          <p className="mt-0.5 text-sm text-ink-soft">{a.body}</p>
          <p className="mt-1 text-xs text-ink-faint">{timeAgo(a.publishedAt)}{a.publishedBy && ` · ${a.publishedBy}`}</p>
        </li>
      ))}
    </ul>
  );
}

// ───── Teacher
export function TeacherDashboard() {
  const { data, error, loading, reload } = useApi<any>('/dashboard/teacher');
  const { me } = useAuth();
  const t = useTerms();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!data.staff) return <Alert title="Your account isn’t linked to a staff record">Ask the school administrator to link your account to your staff profile.</Alert>;
  const pending = data.classes.filter((c: any) => c.isClassTeacher && !c.registerTaken);
  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm text-ink-soft">{fmtLongDate(data.today)}{data.period && ` · ${data.period.name}`}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{greeting()}, {firstNameOf(me?.user?.fullName)}</h1>
      </div>
      <ClockCard />
      <BoardingDutyCard />
      <TodayTimetableCard />
      <TeacherHomeworkCard />
      <ParentNotesCard />
      <AssessmentsToFinishCard />
      <MyCalendarCard />
      <MyPayslipsCard />
      {pending.length > 0 && (
        <Alert tone="warn" title={`${t.register[0].toUpperCase() + t.register.slice(1)} due for ${pending.map((c: any) => c.name).join(', ')}`}>
          {`Take your ${t.klass} ${t.register} so ${t.guardian}s of absent ${t.learners} can be informed.`}{' '}
          <Link className="font-medium underline" to={`/app/attendance/register/${pending[0].id}`}>{`Take ${t.register} now →`}</Link>
        </Alert>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title={`My ${t.classes}`} subtitle={`${t.Class} ${t.teacher} and ${t.subject} allocations`}>
          {data.classes.length === 0 ? (
            <EmptyState icon={<School className="h-5 w-5" />} title="No classes assigned yet" description="Once the deputy or principal assigns you to a class, it will appear here." />
          ) : (
            <ul className="divide-y divide-surface-line">
              {data.classes.map((c: any) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-sm font-semibold">
                      {c.name} {c.isClassTeacher && <Badge tone="brand">{`${t.Class} ${t.teacher}`}</Badge>}
                    </p>
                    <p className="truncate text-xs text-ink-soft">{c.mySubjects ?? `No ${t.subjects} allocated`} · {c.learners} {t.learners}</p>
                  </div>
                  <div className="w-28">
                    <p className="mb-1 text-right text-xs text-ink-soft">{c.rate10d == null ? 'No data' : `${c.rate10d}% · 10 days`}</p>
                    {c.rate10d != null && <Progress value={c.rate10d} tone={c.rate10d >= 90 ? 'ok' : c.rate10d >= 85 ? 'warn' : 'bad'} />}
                  </div>
                  <Link to={`/app/attendance/register/${c.id}`}>
                    <Button size="sm" variant={c.registerTaken ? 'secondary' : 'primary'}>
                      <CalendarCheck2 className="h-3.5 w-3.5" /> {c.registerTaken ? `Edit ${t.register}` : `Take ${t.register}`}
                    </Button>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title={`${t.Learners} to follow up`} subtitle="Absent 2+ times in the last 10 school days">
          {data.attention.length === 0 ? (
            <EmptyState icon={<CheckCircle2 className="h-5 w-5" />} title="No repeated absences" />
          ) : (
            <ul className="divide-y divide-surface-line">
              {data.attention.map((s: any) => (
                <li key={s.id}>
                  <Link to={`/app/students/${s.id}`} className="flex items-center justify-between px-5 py-2.5 text-sm hover:bg-surface-sunken">
                    <span><span className="font-medium">{s.name}</span><span className="block text-xs text-ink-soft">{s.class}</span></span>
                    <Badge tone={s.absences >= 3 ? 'bad' : 'warn'}>{s.absences} absences</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Staff announcements"><AnnouncementList items={data.announcements} /></Card>
        <Card title="Quick actions">
          <div className="flex flex-col p-2 text-sm">
            <Link to="/app/assessments" className="flex items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-surface-sunken"><BookOpen className="h-4 w-4 text-brand" /> Record an assessment</Link>
            <Link to="/app/timetable" className="flex items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-surface-sunken"><Clock className="h-4 w-4 text-brand" /> My timetable</Link>
            <Link to="/app/leave" className="flex items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-surface-sunken"><Sun className="h-4 w-4 text-brand" /> Request leave</Link>
            <Link to="/app/attendance/corrections" className="flex items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-surface-sunken"><CalendarCheck2 className="h-4 w-4 text-brand" /> Correct a register mark</Link>
          </div>
        </Card>
      </div>
    </div>
  );
}

// ───── Fee collection at a glance (principal + bursar dashboards)
export function FeeSummaryCard({ compact }: { compact?: boolean }) {
  const { data, error } = useApi<any>('/finance/summary');
  if (error) return null; // not in plan or no permission: stay quiet
  if (!data) return <Card title="Fee collection"><div className="p-5"><Skeleton className="h-20" /></div></Card>;
  const rate = data.collectionRate ?? 0;
  // Narrow card: short figures ("Ksh 5.37M") with the exact amount on hover.
  const money = (n: number) => (compact ? <span title={fmtMoney(n)}>{fmtMoneyShort(n)}</span> : fmtMoney(n));
  return (
    <Card title="Fee collection" subtitle={data.term ? `${data.term} · ${data.learnersOwing} learners still owe` : undefined} action={<Link to="/app/finance" className="whitespace-nowrap text-xs font-medium text-brand">Finance →</Link>}>
      {/* Two columns in narrow cards (e.g. beside the calendar); four only when there is room. */}
      <div className={clsx('grid grid-cols-2 gap-x-4 gap-y-5 border-b border-surface-line p-5', !compact && 'md:grid-cols-4')}>
        <div><p className="text-xs text-ink-soft">Collected</p><p className="money mt-0.5 whitespace-nowrap text-lg font-semibold">{money(data.collected)}</p></div>
        <div><p className="text-xs text-ink-soft">Outstanding</p><p className="money mt-0.5 whitespace-nowrap text-lg font-semibold text-bad">{money(data.outstanding)}</p></div>
        <div><p className="text-xs text-ink-soft">Today</p><p className="money mt-0.5 whitespace-nowrap text-lg font-semibold">{money(data.collectedToday)}</p><p className="text-xs text-ink-faint">{data.paymentsToday} payment{data.paymentsToday === 1 ? '' : 's'}</p></div>
        <div><p className="text-xs text-ink-soft">Collection rate</p><p className="money mt-0.5 text-lg font-semibold">{rate}%</p><Progress value={rate} tone={rate >= 80 ? 'ok' : rate >= 60 ? 'warn' : 'bad'} /></div>
      </div>
      {data.unmatched > 0 && (
        <Link to="/app/finance?tab=unmatched" className="flex items-center justify-between border-b border-surface-line bg-amber-50 px-5 py-2.5 text-sm text-amber-800 hover:bg-amber-100">
          <span className="min-w-0">{data.unmatched} M-Pesa payment{data.unmatched > 1 ? 's' : ''} ({fmtMoney(data.unmatchedAmount)}) need matching to a learner</span><span className="shrink-0 whitespace-nowrap pl-3 font-medium">Match →</span>
        </Link>
      )}
      {!compact && data.arrears.length > 0 && (
        <ul className="divide-y divide-surface-line">
          {data.arrears.slice(0, 5).map((a: any) => (
            <li key={a.id}>
              <Link to={`/app/finance/learners/${a.id}`} className="flex items-center justify-between px-5 py-2.5 text-sm hover:bg-surface-sunken">
                <span><span className="font-medium">{a.name}</span><span className="block text-xs text-ink-soft">{a.className ?? '—'} · Adm. {a.admissionNo}</span></span>
                <span className="font-semibold text-bad">{fmtMoney(a.balance)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───── Generic staff (finance, HR, registrar)
export function StaffDashboard() {
  const { me, can } = useAuth();
  const ann = useApi<any[]>('/announcements');
  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm text-ink-soft">{me?.activeRole?.name}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{greeting()}, {firstNameOf(me?.user?.fullName)}</h1>
      </div>
      <ClockCard />
      <CampusDutyCards />
      <BoardingDutyCard />
      {can('finance.view') && <FeeSummaryCard />}
      <MyCalendarCard />
      <MyPayslipsCard />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Announcements">{ann.data ? <AnnouncementList items={ann.data.slice(0, 6)} /> : <Spinner />}</Card>
        <Card title="Your tools">
          <div className="grid gap-2 p-4">
            {can('students.view') && <Link to="/app/students"><Button variant="secondary" className="w-full justify-start">Learner directory</Button></Link>}
            {can('staff.view') && <Link to="/app/staff"><Button variant="secondary" className="w-full justify-start">Staff directory</Button></Link>}
            {can('finance.collect') && <Link to="/app/finance?tab=learners"><Button className="w-full justify-start"><Wallet className="h-4 w-4" /> Record a payment</Button></Link>}
            {can('finance.view', 'finance.collect') && <Link to="/app/finance"><Button variant="secondary" className="w-full justify-start"><Wallet className="h-4 w-4" /> Fees & payments overview</Button></Link>}
            {can('finance.view') && <Link to="/app/finance?tab=unmatched"><Button variant="secondary" className="w-full justify-start">Match M-Pesa payments</Button></Link>}
            {can('finance.manage') && <Link to="/app/finance?tab=expenses"><Button variant="secondary" className="w-full justify-start">Record an expense</Button></Link>}
            {can('reports.analytics') && <Link to="/app/reports"><Button variant="secondary" className="w-full justify-start">Reports</Button></Link>}
            {can('messages.send') && <Link to="/app/messages"><Button variant="secondary" className="w-full justify-start">Messages & SMS</Button></Link>}
            {can('leave.request') && <Link to="/app/leave"><Button variant="secondary" className="w-full justify-start">My leave</Button></Link>}
          </div>
        </Card>
      </div>
    </div>
  );
}

const STATUS_STYLE: Record<string, { label: string; cls: string }> = {
  present: { label: 'Present', cls: 'bg-growth' },
  late: { label: 'Late', cls: 'bg-amber-400' },
  absent: { label: 'Absent', cls: 'bg-red-500' },
  excused: { label: 'Excused', cls: 'bg-sky-400' },
};

function AttendanceStrip({ recent }: { recent: { date: string; status: string }[] }) {
  if (!recent.length) return <p className="text-sm text-ink-soft">No attendance recorded yet this term.</p>;
  return (
    <div className="flex gap-1.5" aria-label="Last 10 school days">
      {[...recent].reverse().map((r) => (
        <div key={r.date} className="flex flex-1 flex-col items-center gap-1">
          <span className={clsx('h-7 w-full max-w-[28px] rounded-md', STATUS_STYLE[r.status]?.cls)} title={`${fmtDate(r.date)}: ${STATUS_STYLE[r.status]?.label}`} />
          <span className="text-xs text-ink-faint">{fmtDate(r.date, { weekday: 'narrow' })}</span>
        </div>
      ))}
    </div>
  );
}

// ───── Learner (age-appropriate: younger learners get a simpler, friendlier view)
/** Older learner: today's lessons, lunch and latest results from the portal feed. */
function LearnerToday({ studentId }: { studentId: string }) {
  const day = useChildDay(studentId);
  if (day.error) return null;
  if (!day.data) return <Skeleton className="h-32" />;
  return (
    <>
      <TodayLessons day={day.data} />
      <RecentResults day={day.data} />
      <TodayMenu day={day.data} />
    </>
  );
}

export function StudentDashboard() {
  const { data, error, loading, reload } = useApi<any>('/dashboard/student');
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  const s = data.student;
  const young = ['pre_primary', 'lower_primary', 'upper_primary'].includes(s.stage);
  const today = data.todayStatus?.status;

  if (young)
    return <KidHome studentId={s.id} firstName={s.firstName} className={s.className} attendance={data.attendance} todayStatus={today} classTeacher={s.classTeacher} />;

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-ink-soft">{s.className} · Adm. {s.admissionNo}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{greeting()}, {s.firstName}</h1>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="card p-4">
          <p className="text-sm text-ink-soft">Attendance this term</p>
          <p className="mt-1 text-2xl font-semibold">{data.attendance.rate == null ? '—' : `${data.attendance.rate}%`}</p>
          <p className="text-xs text-ink-soft">{data.attendance.absent} absent · {data.attendance.late} late</p>
        </div>
        <div className="card p-4">
          <p className="text-sm text-ink-soft">Today</p>
          <p className="mt-1 text-2xl font-semibold capitalize">{today ?? 'Not marked'}</p>
          <p className="text-xs text-ink-soft">Class teacher: {s.classTeacher ?? '—'}</p>
        </div>
      </div>
      <LearnerToday studentId={s.id} />
      <MyHomeworkCard studentId={s.id} />
      <ParentCampusCard studentId={s.id} />
      <ParentBoardingCard studentId={s.id} />
      <Card title="Last 10 school days"><div className="p-5"><AttendanceStrip recent={data.recent} /></div></Card>
      <Card title="My subjects">
        <ul className="divide-y divide-surface-line">
          {data.subjects.map((x: any) => (
            <li key={x.name} className="flex justify-between px-5 py-2.5 text-sm"><span className="font-medium">{x.name}</span><span className="text-ink-soft">{x.teacher ?? '—'}</span></li>
          ))}
        </ul>
      </Card>
      <ReportCardView studentId={s.id} compact />
      <MyCalendarCard />
      <Card title="Announcements"><AnnouncementList items={data.announcements} /></Card>
    </div>
  );
}

// ───── Parent / guardian (mobile-first)
export function ParentDashboard() {
  const { data, error, loading, reload } = useApi<any>('/dashboard/parent');
  const { me } = useAuth();
  const t = useTerms();
  const [idx, setIdx] = useState(0);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!data.children.length) return <EmptyState title={`No ${t.learners} linked yet`} description="Ask the school office to link your children to your account." />;
  const c = data.children[Math.min(idx, data.children.length - 1)];
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{greeting()}, {firstNameOf(me?.user?.fullName)}</h1>
      {data.children.length > 1 && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="tablist">
          {data.children.map((k: any, i: number) => {
            const st = k.todayStatus?.status;
            return (
              <button key={k.id} role="tab" aria-selected={i === idx} onClick={() => setIdx(i)} className={clsx('flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition', i === idx ? 'bg-brand text-white' : 'bg-white text-ink-soft shadow-card')}>
                <span className={clsx('h-2 w-2 rounded-full', st === 'present' ? 'bg-growth' : st === 'late' ? 'bg-amber-400' : st === 'absent' ? 'bg-red-500' : 'bg-navy/20')} />
                {k.firstName}
              </button>
            );
          })}
        </div>
      )}
      <ChildSections key={c.id} c={c} announcements={data.announcements} />
    </div>
  );
}

function ChildSections({ c, announcements }: { c: any; announcements: any[] }) {
  const t = useTerms();
  const day = useChildDay(c.id);
  const today = c.todayStatus?.status;
  const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <>
      <div className="card p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold">{c.firstName} {c.lastName}</p>
            <p className="text-sm text-ink-soft">{c.className} · Adm. {c.admissionNo}</p>
          </div>
          <Badge tone={today === 'present' ? 'ok' : today === 'late' ? 'warn' : today === 'absent' ? 'bad' : 'neutral'}>
            {today ? `Today: ${STATUS_STYLE[today].label}` : 'Not yet marked today'}
          </Badge>
        </div>
        {c.todayStatus?.recordedAt && <p className="mt-2 text-xs text-ink-soft">{t.register[0].toUpperCase() + t.register.slice(1)} taken at {fmtTime(c.todayStatus.recordedAt)}</p>}
        <div className="mt-4 grid grid-cols-3 gap-2">
          <Button size="sm" variant="secondary" onClick={() => go('tell-school')}>Tell the school</Button>
          <Button size="sm" variant="secondary" onClick={() => go('fees')}>Pay fees</Button>
          <Button size="sm" variant="secondary" onClick={() => go('results')}>Results</Button>
        </div>
      </div>
      {day.data ? <TodayLessons day={day.data} /> : day.error ? null : <Skeleton className="h-32" />}
      <MyHomeworkCard studentId={c.id} />
      <ParentCampusCard studentId={c.id} />
      <ParentBoardingCard studentId={c.id} />
      <div className="grid grid-cols-3 gap-3">
        {[
          ['Attendance', c.attendance.rate == null ? '—' : `${c.attendance.rate}%`],
          ['Days absent', c.attendance.absent],
          ['Late', c.attendance.late],
        ].map(([l, v]) => (
          <div key={l} className="card p-3 text-center">
            <p className="text-xl font-semibold">{v}</p>
            <p className="text-xs text-ink-soft">{l} this {t.period}</p>
          </div>
        ))}
      </div>
      <Card title="Last 10 school days"><div className="p-5"><AttendanceStrip recent={c.recent} /></div></Card>
      <div id="fees" className="scroll-mt-20"><ParentFeesPanel studentId={c.id} studentName={c.firstName} /></div>
      <div id="results" className="scroll-mt-20 space-y-4">
        {day.data && <RecentResults day={day.data} />}
        <ReportCardView studentId={c.id} compact />
      </div>
      <div id="tell-school" className="scroll-mt-20">{day.data && <TellTheSchool day={day.data} onSent={day.reload} />}</div>
      {day.data && <TodayMenu day={day.data} />}
      {day.data && <RecentAlerts day={day.data} />}
      {day.data && <SchoolContacts day={day.data} />}
      {day.data && <SafetyAndConsent day={day.data} onChanged={day.reload} />}
      <MyCalendarCard />
      <Card title="School announcements"><AnnouncementList items={announcements} /></Card>
    </>
  );
}
