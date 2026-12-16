import { ParentAdmissionCards } from '../../components/admissions/ParentCards';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { CalendarCheck2, CheckCircle2, Clock, LogIn, QrCode, School, Megaphone, Wallet, BookOpen, Phone, Sun, Star, UserRound } from '../../components/icons';
import { useApi } from '../../lib/hooks';
import { TodayTimetableCard } from '../timetable';
import { ParentFeesPanel } from '../finance';
import { MyCalendarCard } from '../calendar';
import { MyHomeworkCard, TeacherHomeworkCard } from '../homework';
import { useT, type Key } from '../../lib/i18n';
import { firstNameOf } from '../../lib/format';
import { useChildDay, TodayLessons, TodayMenu, RecentResults, TellTheSchool, SchoolContacts, SafetyAndConsent, RecentAlerts, KidHome, ParentNotesCard, AssessmentsToFinishCard } from './Portal';
import { CampusDutyCards, ParentCampusCard } from '../campus';
import { BoardingDutyCard, ParentBoardingCard } from '../boarding';
import { MyPayslipsCard } from '../payroll';
import { ParentNext } from './NextThing';
import { ReportCardView } from '../assessments';

import { fmtMoney, fmtMoneyShort } from '../../lib/format';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtLongDate, fmtTime, greeting, timeAgo } from '../../lib/format';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Progress, Skeleton, Spinner, useToast } from '../../components/ui';

const LearnerProgress = lazy(() => import('../progress'));

// ───── Shared: personal clock-in card
export function ClockCard() {
  const { data, loading, reload, error } = useApi<any>('/attendance/me', { live: true });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const tr = useT();
  if (error) return null;
  if (loading && !data) return <Skeleton className="h-28" />;
  if (!data?.staffId) return null;
  const t = data.today;
  const act = async (action: 'in' | 'out') => {
    setBusy(true);
    try {
      const r = await api.post<any>('/attendance/clock', { action });
      toast(r.status === 'clocked_in' ? (r.late ? tr('clk.toastLate') : tr('clk.toastIn')) : r.status === 'clocked_out' ? tr('clk.toastOut') : tr('clk.already'));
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
            {t?.clockOutAt ? tr('clk.outAt', { time: fmtTime(t.clockOutAt) }) : t?.clockInAt ? tr('clk.inAt', { time: fmtTime(t.clockInAt) }) : tr('clk.notYet')}
          </p>
          <p className="text-xs text-ink-soft">
            {t?.clockInAt
              ? `${t.status === 'late' ? tr('clk.late') : tr('clk.onTime')} · ${t.method === 'qr' ? tr('clk.viaQr') : tr('clk.viaSelf')}`
              : data.policy.allowSelfClockIn
                ? tr('clk.by', { time: data.policy.staffClockInBy.slice(0, 5) })
                : tr('clk.scanBy', { time: data.policy.staffClockInBy.slice(0, 5) })}
          </p>
        </div>
        {data.policy.allowSelfClockIn && !t?.clockInAt && <Button loading={busy} onClick={() => act('in')}><LogIn className="h-4 w-4" /> {tr('clock.clockIn')}</Button>}
        {data.policy.allowSelfClockIn && t?.clockInAt && !t.clockOutAt && (
          <Button variant="secondary" loading={busy} onClick={() => act('out')}>{tr('clock.clockOut')}</Button>
        )}
        {!data.policy.allowSelfClockIn && !t?.clockOutAt && (
          <Badge tone="neutral"><QrCode className="h-3.5 w-3.5" /> {t?.clockInAt ? tr('clk.scanOut') : tr('clk.qrAtGate')}</Badge>
        )}
      </div>
    </Card>
  );
}

export function AnnouncementList({ items }: { items: any[] }) {
  const t = useT();
  if (!items.length) return <EmptyState icon={<Megaphone className="h-5 w-5" />} title={t('ann.none')} />;
  return (
    <ul className="divide-y divide-surface-line">
      {items.map((a) => (
        <li key={a.id} className="px-5 py-3">
          <p className="text-sm font-medium">{a.title}</p>
          <p className="mt-0.5 line-clamp-3 text-sm text-ink-soft">{a.body}</p>
          <p className="mt-1 text-xs text-ink-faint">{timeAgo(a.publishedAt)}{a.publishedBy && ` · ${a.publishedBy}`}</p>
        </li>
      ))}
    </ul>
  );
}

// ───── Teacher
export function TeacherDashboard() {
  const { data, error, loading, reload } = useApi<any>('/dashboard/teacher', { live: true });
  const { me } = useAuth();
  const t = useT();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!data.staff) return <Alert title={t('tch.notLinked')}>{t('tch.notLinkedBody')}</Alert>;
  const pending = data.classes.filter((c: any) => c.isClassTeacher && !c.registerTaken);
  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm text-ink-soft">{fmtLongDate(data.today)}{data.period && ` · ${data.period.name}`}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight [text-wrap:balance]">{greeting()}, {firstNameOf(me?.user?.fullName)}</h1>
      </div>
      {/* The day's first job comes first: an untaken register. */}
      {pending.length > 0 && (
        <Alert tone="warn" title={t('tch.registerDue', { classes: pending.map((c: any) => c.name).join(', ') })}>
          {t('tch.registerDueBody')}{' '}
          <Link className="font-medium underline" to={`/app/attendance/register/${pending[0].id}`}>{t('tch.takeNow')}</Link>
        </Alert>
      )}
      <ClockCard />
      <TodayTimetableCard />
      <BoardingDutyCard />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title={t('tch.myClasses')} subtitle={t('tch.myClassesSub')}>
          {data.classes.length === 0 ? (
            <EmptyState icon={<School className="h-5 w-5" />} title={t('tch.noClasses')} description={t('tch.noClassesBody')} />
          ) : (
            <ul className="divide-y divide-surface-line">
              {data.classes.map((c: any) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
                      {c.name} {c.isClassTeacher && <Badge tone="brand">{t('tch.classTeacher')}</Badge>}
                    </p>
                    <p className="truncate text-xs text-ink-soft">{c.mySubjects ?? t('tch.noSubjects')} · {t('tch.learnersCount', { n: c.learners })}</p>
                  </div>
                  <div className="w-28">
                    <p className="mb-1 text-right text-xs text-ink-soft">{c.rate10d == null ? t('common.noData') : t('tch.rate10', { n: c.rate10d })}</p>
                    {c.rate10d != null && <Progress value={c.rate10d} tone={c.rate10d >= 90 ? 'ok' : c.rate10d >= 85 ? 'warn' : 'bad'} />}
                  </div>
                  <Link to={`/app/attendance/register/${c.id}`}>
                    <Button size="sm" variant={c.registerTaken ? 'secondary' : 'primary'}>
                      <CalendarCheck2 className="h-3.5 w-3.5" /> {c.registerTaken ? t('tch.edit') : t('tch.take')}
                    </Button>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title={t('tch.followUp')} subtitle={t('tch.followUpSub')}>
          {data.attention.length === 0 ? (
            <EmptyState icon={<CheckCircle2 className="h-5 w-5" />} title={t('tch.noRepeat')} />
          ) : (
            <ul className="divide-y divide-surface-line">
              {data.attention.map((s: any) => (
                <li key={s.id}>
                  <Link to={`/app/students/${s.id}`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-surface-sunken">
                    <span className="min-w-0"><span className="font-medium">{s.name}</span><span className="block text-xs text-ink-soft">{s.class}</span></span>
                    <Badge tone={s.absences >= 3 ? 'bad' : 'warn'}>{t('tch.absences', { n: s.absences })}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <TeacherHomeworkCard />
      <ParentNotesCard />
      <AssessmentsToFinishCard />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title={t('tch.staffAnn')}><AnnouncementList items={data.announcements} /></Card>
        <Card title={t('tch.quick')}>
          <div className="flex flex-col p-2 text-sm">
            <Link to="/app/assessments" className="flex items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-surface-sunken"><BookOpen className="h-4 w-4 shrink-0 text-brand" /> {t('tch.recordAssessment')}</Link>
            <Link to="/app/leave" className="flex items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-surface-sunken"><Sun className="h-4 w-4 shrink-0 text-brand" /> {t('tch.requestLeave')}</Link>
            <Link to="/app/attendance/corrections" className="flex items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-surface-sunken"><CalendarCheck2 className="h-4 w-4 shrink-0 text-brand" /> {t('tch.correctMark')}</Link>
          </div>
        </Card>
      </div>
      <MyCalendarCard />
      <MyPayslipsCard />
    </div>
  );
}

// ───── Fee collection at a glance (principal + bursar dashboards)
export function FeeSummaryCard({ compact }: { compact?: boolean }) {
  const { data, error } = useApi<any>('/finance/summary', { live: true });
  const t = useT();
  if (error) return null; // not in plan or no permission: stay quiet
  if (!data) return <Card title={t('fee.title')}><div className="p-5"><Skeleton className="h-20" /></div></Card>;
  const rate = data.collectionRate ?? 0;
  // Narrow card: short figures ("Ksh 5.37M") with the exact amount on hover.
  const money = (n: number) => (compact ? <span title={fmtMoney(n)}>{fmtMoneyShort(n)}</span> : fmtMoney(n));
  return (
    <Card title={t('fee.title')} subtitle={data.term ? t('fee.owe', { term: data.term, n: data.learnersOwing }) : undefined} action={<Link to="/app/finance" className="whitespace-nowrap text-xs font-medium text-brand">{t('fee.financeLink')}</Link>}>
      {/* Two columns in narrow cards (e.g. beside the calendar); four only when there is room. */}
      <div className={clsx('grid grid-cols-2 gap-x-4 gap-y-5 border-b border-surface-line p-5', !compact && 'md:grid-cols-4')}>
        <div className="min-w-0"><p className="text-xs text-ink-soft">{t('fee.collected')}</p><p className="money mt-0.5 whitespace-nowrap text-lg font-semibold">{money(data.collected)}</p></div>
        <div className="min-w-0"><p className="text-xs text-ink-soft">{t('fee.outstanding')}</p><p className="money mt-0.5 whitespace-nowrap text-lg font-semibold text-bad">{money(data.outstanding)}</p></div>
        <div className="min-w-0"><p className="text-xs text-ink-soft">{t('fee.today')}</p><p className="money mt-0.5 whitespace-nowrap text-lg font-semibold">{money(data.collectedToday)}</p><p className="text-xs text-ink-faint">{t('fee.payments', { count: data.paymentsToday })}</p></div>
        <div className="min-w-0"><p className="text-xs text-ink-soft">{t('fee.rate')}</p><p className="money mt-0.5 text-lg font-semibold">{rate}%</p><Progress value={rate} tone={rate >= 80 ? 'ok' : rate >= 60 ? 'warn' : 'bad'} /></div>
      </div>
      {data.unmatched > 0 && (
        <Link to="/app/finance?tab=unmatched" className="flex items-center justify-between border-b border-surface-line bg-amber-50 px-5 py-2.5 text-sm text-amber-800 hover:bg-amber-100">
          <span className="min-w-0">{t('fee.unmatched', { count: data.unmatched, amount: fmtMoney(data.unmatchedAmount) })}</span><span className="shrink-0 whitespace-nowrap pl-3 font-medium">{t('fee.match')}</span>
        </Link>
      )}
      {!compact && data.arrears.length > 0 && (
        <ul className="divide-y divide-surface-line">
          {data.arrears.slice(0, 5).map((a: any) => (
            <li key={a.id}>
              <Link to={`/app/finance/learners/${a.id}`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-surface-sunken">
                <span className="min-w-0"><span className="font-medium">{a.name}</span><span className="block text-xs text-ink-soft">{a.className ?? '—'} · {t('common.adm', { no: a.admissionNo })}</span></span>
                <span className="money shrink-0 whitespace-nowrap font-semibold text-bad">{fmtMoney(a.balance)}</span>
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
  const t = useT();
  const ann = useApi<any[]>('/announcements', { live: true });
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
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title={t('staff.announcements')}>{ann.data ? <AnnouncementList items={ann.data.slice(0, 6)} /> : <Spinner />}</Card>
        <Card title={t('staff.tools')}>
          <div className="grid gap-2 p-4">
            {can('finance.collect') && <Link to="/app/finance?tab=learners"><Button className="w-full justify-start"><Wallet className="h-4 w-4" /> {t('staff.recordPayment')}</Button></Link>}
            {can('finance.view') && <Link to="/app/finance?tab=unmatched"><Button variant="secondary" className="w-full justify-start">{t('staff.matchMpesa')}</Button></Link>}
            {can('finance.manage') && <Link to="/app/finance?tab=expenses"><Button variant="secondary" className="w-full justify-start">{t('staff.recordExpense')}</Button></Link>}
            {can('leave.request') && <Link to="/app/leave"><Button variant="secondary" className="w-full justify-start">{t('staff.myLeave')}</Button></Link>}
          </div>
        </Card>
      </div>
      <MyCalendarCard />
      <MyPayslipsCard />
    </div>
  );
}

const STATUS_STYLE: Record<string, { label: Key; cls: string }> = {
  present: { label: 'status.present', cls: 'bg-growth' },
  late: { label: 'status.late', cls: 'bg-amber-400' },
  absent: { label: 'status.absent', cls: 'bg-red-500' },
  excused: { label: 'status.excused', cls: 'bg-sky-400' },
};

function AttendanceStrip({ recent }: { recent: { date: string; status: string }[] }) {
  const t = useT();
  if (!recent.length) return <p className="text-sm text-ink-soft">{t('att.none')}</p>;
  return (
    <div className="flex gap-1.5" aria-label={t('att.last10')}>
      {[...recent].reverse().map((r) => (
        <div key={r.date} className="flex flex-1 flex-col items-center gap-1">
          <span className={clsx('h-7 w-full max-w-[28px] rounded-md', STATUS_STYLE[r.status]?.cls)} title={`${fmtDate(r.date)}: ${STATUS_STYLE[r.status] ? t(STATUS_STYLE[r.status].label) : r.status}`} />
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
  const { data, error, loading, reload } = useApi<any>('/dashboard/student', { live: true });
  const t = useT();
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
        <p className="text-sm text-ink-soft">{s.className} · {t('common.adm', { no: s.admissionNo })}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight [text-wrap:balance]">{greeting()}, {s.firstName}</h1>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="card p-4">
          <p className="text-sm leading-snug text-ink-soft">{t('stu.attTerm')}</p>
          <p className="mt-1 text-2xl font-semibold">{data.attendance.rate == null ? '—' : `${data.attendance.rate}%`}</p>
          <p className="text-xs text-ink-soft">{t('stu.absentLate', { a: data.attendance.absent, l: data.attendance.late })}</p>
        </div>
        <div className="card p-4">
          <p className="text-sm leading-snug text-ink-soft">{t('common.today')}</p>
          <p className={clsx('mt-1 font-semibold leading-snug', today ? 'text-2xl' : 'text-lg')}>{today ? (STATUS_STYLE[today] ? t(STATUS_STYLE[today].label) : today) : t('stu.notMarked')}</p>
          <p className="text-xs text-ink-soft">{t('stu.classTeacher', { name: s.classTeacher ?? '—' })}</p>
        </div>
      </div>
      <LearnerToday studentId={s.id} />
      <MyHomeworkCard studentId={s.id} />
      <ParentCampusCard studentId={s.id} />
      <ParentBoardingCard studentId={s.id} />
      <Card title={t('att.last10')}><div className="p-5"><AttendanceStrip recent={data.recent} /></div></Card>
      <Card title={t('stu.mySubjects')}>
        <ul className="divide-y divide-surface-line">
          {data.subjects.map((x: any) => (
            <li key={x.name} className="flex justify-between gap-3 px-5 py-2.5 text-sm"><span className="min-w-0 font-medium">{x.name}</span><span className="shrink-0 text-right text-ink-soft">{x.teacher ?? '—'}</span></li>
          ))}
        </ul>
      </Card>
      <Suspense fallback={<Skeleton className="h-72" />}><LearnerProgress studentId={s.id} /></Suspense>
      <ReportCardView studentId={s.id} compact />
      <MyCalendarCard />
      <Card title={t('staff.announcements')}><AnnouncementList items={data.announcements} /></Card>
    </div>
  );
}

// ───── Parent / guardian (mobile-first)
export function ParentDashboard() {
  const { data, error, loading, reload } = useApi<any>('/dashboard/parent', { live: true });
  const { me } = useAuth();
  const t = useT();
  const loc = useLocation();
  const [idx, setIdx] = useState(0);
  // Links such as ?child=…#fees open the right child at the right part of the page.
  useEffect(() => {
    if (!data) return;
    const i = data.children.findIndex((k: any) => k.id === new URLSearchParams(loc.search).get('child'));
    if (i >= 0) setIdx(i);
    if (!loc.hash) return;
    const timer = setTimeout(() => document.getElementById(loc.hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 700);
    return () => clearTimeout(timer);
  }, [!!data, loc.key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!data.children.length) return <div className="card"><EmptyState icon={<UserRound className="h-5 w-5" />} title={t('par.noLinked')} description={t('par.noLinkedBody')} /></div>;
  const c = data.children[Math.min(idx, data.children.length - 1)];
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold [text-wrap:balance]">{greeting()}, {firstNameOf(me?.user?.fullName)}</h1>
      {me?.activeRole?.dashboard === 'parent' && <ParentNext />}
      <ParentAdmissionCards />
      {data.children.length > 1 && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="tablist" aria-label={t('par.children')}>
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
  const t = useT();
  const day = useChildDay(c.id);
  const today = c.todayStatus?.status;
  const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <>
      <div className="card p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold">{c.firstName} {c.lastName}</p>
            <p className="truncate text-sm text-ink-soft">{c.className} · {t('common.adm', { no: c.admissionNo })}</p>
          </div>
          <Badge tone={today === 'present' ? 'ok' : today === 'late' ? 'warn' : today === 'absent' ? 'bad' : 'neutral'}>
            {today ? t('par.todayStatus', { status: STATUS_STYLE[today] ? t(STATUS_STYLE[today].label) : today }) : t('par.notMarkedToday')}
          </Badge>
        </div>
        {c.todayStatus?.recordedAt && <p className="mt-2 text-xs text-ink-soft">{t('par.registerTaken', { time: fmtTime(c.todayStatus.recordedAt) })}</p>}
        {/* Kiswahili labels run ~30% longer: let them wrap to two lines instead of overflowing. */}
        <div className="mt-4 grid grid-cols-3 gap-2">
          {([['tell-school', 'par.tell'], ['fees', 'par.pay'], ['results', 'par.results']] as const).map(([id, k]) => (
            <Button key={id} size="sm" variant="secondary" className="h-auto min-h-[2.25rem] whitespace-normal px-2 py-1.5 text-center leading-tight" onClick={() => go(id)}>{t(k)}</Button>
          ))}
        </div>
      </div>
      {day.data ? <TodayLessons day={day.data} /> : day.error ? null : <Skeleton className="h-32" />}
      <MyHomeworkCard studentId={c.id} />
      <ParentCampusCard studentId={c.id} />
      <ParentBoardingCard studentId={c.id} />
      <div className="grid grid-cols-3 gap-3">
        {([
          ['par.attendance', c.attendance.rate == null ? '—' : `${c.attendance.rate}%`],
          ['par.daysAbsent', c.attendance.absent],
          ['par.late', c.attendance.late],
        ] as [Key, string | number][]).map(([l, v]) => (
          <div key={l} className="card p-3 text-center">
            <p className="text-xl font-semibold tabular-nums">{v}</p>
            <p className="text-xs leading-snug text-ink-soft">{t('par.thisPeriod', { label: t(l) })}</p>
          </div>
        ))}
      </div>
      <Card title={t('att.last10')}><div className="p-5"><AttendanceStrip recent={c.recent} /></div></Card>
      <div id="fees" className="scroll-mt-20"><ParentFeesPanel studentId={c.id} studentName={c.firstName} /></div>
      <div id="results" className="scroll-mt-20 space-y-4">
        <Suspense fallback={<Skeleton className="h-72" />}><LearnerProgress studentId={c.id} /></Suspense>
        {day.data && <RecentResults day={day.data} />}
        <ReportCardView studentId={c.id} compact />
      </div>
      <div id="tell-school" className="scroll-mt-20">{day.data && <TellTheSchool day={day.data} onSent={day.reload} />}</div>
      {day.data && <TodayMenu day={day.data} />}
      {day.data && <RecentAlerts day={day.data} />}
      {day.data && <SchoolContacts day={day.data} />}
      {day.data && <SafetyAndConsent day={day.data} onChanged={day.reload} />}
      <MyCalendarCard />
      <Card title={t('par.schoolAnn')}><AnnouncementList items={announcements} /></Card>
    </>
  );
}
