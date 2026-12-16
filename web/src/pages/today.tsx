import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Bus, ForkKnife, DoorOpen, FirstAidKit, Books, Notebook, Bed, Package, Money, UserPlus, Student, Receipt, HandCoins, PaperPlaneTilt, SquaresFour, Camera, Check, QrCode } from '@phosphor-icons/react';
import { ArrowRight, CalendarCheck2, ClipboardList, Megaphone, Search, Sun } from '../components/icons';
import { AiBriefCard } from '../components/Assistant';
import { Card, ErrorState, Progress, Skeleton } from '../components/ui';
import { useVisibleNav } from '../components/AppShell';
import { useApi } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { useT, type Key } from '../lib/i18n';
import { firstNameOf, fmtLongDate, fmtMoney, fmtMoneyShort, fmtNum, greeting } from '../lib/format';
import { CampusDutyCards, useHasDuty } from './campus';
import { AnnouncementList, ClockCard, StaffDashboard, TeacherDashboard } from './dashboards/Others';
import { TodayTimetableCard } from './timetable';
import { ParentNotesCard } from './dashboards/Portal';
import PrincipalDashboard from './dashboards/Principal';
import { SectionCards } from './dashboards/Sections';
import { say } from '../lib/say';
import { NextThing, type TodayData } from './dashboards/NextThing';

/**
 * Today: one screen for one person, whatever jobs they hold.
 *   1. The next thing that needs them, big, one at a time, until "All done" (NextThing).
 *   2. Big buttons for what they do most, with everything else one tap below.
 *   3. The few numbers they check every day.
 */
function Week({ values }: { values: number[] }) {
  const t = useT();
  const top = Math.max(...values, 1);
  return (
    <div className="mt-auto flex h-11 items-end gap-1 pt-3" role="img" aria-label={t('today.last7')} title={t('today.last7')}>
      {values.map((v, i) => <span key={i} className={clsx('flex-1 rounded-sm', i === values.length - 1 ? 'bg-brand' : 'bg-brand/25')} style={{ height: `${Math.max(8, (100 * v) / top)}%` }} />)}
    </div>
  );
}

/**
 * How much of today's list is finished. A card seen today that has since gone is done, whether it was
 * finished here, on its own page or by someone else. Counts stay on this phone, for today only.
 */
function useDayProgress(data: TodayData | null, userId: string | undefined) {
  const [p, setP] = useState({ done: 0, total: 0 });
  useEffect(() => {
    if (!data) return;
    const key = `eduos.today.seen.${userId}`;
    const now = data.cards.map((c) => `${c.kind}:${c.ref ?? c.href ?? ''}`);
    let seen: string[] = [];
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (v?.day === data.today && Array.isArray(v.seen)) seen = v.seen;
    } catch {
      /* storage unavailable: progress starts from now */
    }
    seen = [...new Set([...seen, ...now])];
    try {
      localStorage.setItem(key, JSON.stringify({ day: data.today, seen }));
    } catch {
      /* as above */
    }
    // When something failed to load, its cards are missing but not done.
    if (!data.failed.length) setP({ done: seen.filter((k) => !now.includes(k)).length, total: seen.length });
  }, [data, userId]);
  return p;
}

function Ring({ done, total }: { done: number; total: number }) {
  const r = 26;
  const len = 2 * Math.PI * r;
  const full = done >= total;
  return (
    <span className="relative flex h-16 w-16 shrink-0 items-center justify-center" aria-hidden>
      <svg viewBox="0 0 64 64" className="absolute inset-0 -rotate-90">
        <circle cx="32" cy="32" r={r} fill="none" strokeWidth="6" className="stroke-white/15" />
        <circle cx="32" cy="32" r={r} fill="none" strokeWidth="6" strokeLinecap="round" strokeDasharray={len} strokeDashoffset={len * (1 - done / total)} className={full ? 'stroke-growth' : 'stroke-sky'} />
      </svg>
      <span className="caption-2 tabular-nums">{full ? <Check weight="bold" className="h-6 w-6" /> : `${done}/${total}`}</span>
    </span>
  );
}

function Numbers({ items }: { items: TodayData['numbers'] }) {
  const t = useT();
  if (!items.length) return null;
  return (
    <section aria-label={t('today.numbers')} className="grid grid-cols-2 gap-3">
      {items.map((n) => {
        const money = n.key.startsWith('money');
        return (
          <Link key={n.key} to={n.href} className="card flex flex-col p-4 transition duration-300 ease-out hover:border-brand/30">
            <p className="caption-4 text-ink-soft">{t(`today.n.${n.key}` as Key)}</p>
            <p className="money heading-6 mt-1 whitespace-nowrap" title={money ? fmtMoney(n.value) : undefined}>
              {money ? fmtMoneyShort(n.value) : fmtNum(n.value)}
              {n.of != null && <span className="caption-5 text-ink-faint"> / {fmtNum(n.of)}</span>}
            </p>
            {n.trend && n.trend.length > 1 && n.trend.some(Boolean) ? <Week values={n.trend} /> : n.of ? <div className="mt-auto pt-3"><Progress value={(100 * n.value) / n.of} tone="ok" /></div> : null}
          </Link>
        );
      })}
    </section>
  );
}

/** What each job does most, said as a plain action. Someone's own duty comes first; the first seven show. */
const ACTIONS: { key: Key; to: string; icon: ReactNode; perms: string[]; duty?: boolean; mod?: string }[] = [
  { key: 'today.do.bus', to: '/app/transport', icon: <Bus />, perms: ['transport.operate'], duty: true },
  { key: 'today.do.kitchen', to: '/app/meals', icon: <ForkKnife />, perms: ['meals.manage'], duty: true },
  { key: 'today.do.gate', to: '/app/gate', icon: <DoorOpen />, perms: ['gate.operate'], duty: true },
  { key: 'today.do.staffCode', to: '/app/attendance/kiosk', icon: <QrCode />, perms: ['gate.operate'], duty: true },
  { key: 'today.do.sick', to: '/app/health', icon: <FirstAidKit />, perms: ['health.manage'], duty: true },
  { key: 'today.do.library', to: '/app/library', icon: <Books />, perms: ['library.manage'], duty: true },
  { key: 'today.do.boarding', to: '/app/boarding', icon: <Bed />, perms: ['boarding.house'], duty: true },
  { key: 'today.do.pay', to: '/app/finance?tab=learners', icon: <HandCoins />, perms: ['finance.collect'] },
  { key: 'today.do.register', to: '/app/attendance', icon: <CalendarCheck2 />, perms: ['attendance.record', 'attendance.record.any'] },
  { key: 'today.do.children', to: '/app/children', icon: <Student />, perms: ['children.view'] },
  { key: 'today.do.receipt', to: '/app/receipts?new=1', icon: <Camera />, perms: ['attendance.clock'], mod: 'finance' },
  { key: 'today.do.message', to: '/app/messages', icon: <PaperPlaneTilt />, perms: ['messages.send'] },
  { key: 'today.do.learner', to: '/app/students', icon: <Search />, perms: ['students.view', 'students.view.assigned'] },
  { key: 'today.do.marks', to: '/app/assessments', icon: <ClipboardList />, perms: ['assessments.record', 'assessments.manage'] },
  { key: 'today.do.homework', to: '/app/homework', icon: <Notebook />, perms: ['homework.manage'] },
  { key: 'today.do.addLearner', to: '/app/students?new=1', icon: <UserPlus />, perms: ['students.manage'] },
  { key: 'today.do.expense', to: '/app/finance?tab=expenses', icon: <Receipt />, perms: ['finance.manage'] },
  { key: 'today.do.stores', to: '/app/inventory', icon: <Package />, perms: ['inventory.manage'] },
  { key: 'today.do.announce', to: '/app/announcements', icon: <Megaphone />, perms: ['announcements.publish'] },
  { key: 'today.do.leave', to: '/app/leave', icon: <Sun />, perms: ['leave.request'] },
  { key: 'today.do.payslip', to: '/app/payroll', icon: <Money />, perms: ['attendance.clock'] },
];

/** Colour helps people remember where a button is; the picture and the word carry the meaning. */
const TINTS = ['bg-brand-soft text-brand', 'bg-growth-soft text-growth', 'bg-amber-50 text-amber-700', 'bg-violet-50 text-violet-700'];

function DoSomething() {
  const { can, me } = useAuth();
  const t = useT();
  const nav = useVisibleNav();
  const [open, setOpen] = useState(false);
  // A leader can open every duty page, but it is not their daily job: keep those under "Everything".
  const runsSchool = can('institution.manage');
  const actions = useMemo(() => ACTIONS.filter((a) => can(...a.perms) && !(a.duty && runsSchool) && (!a.mod || !me?.modules || me.modules.includes(a.mod))).slice(0, 7), [can, runsSchool, me]);
  const tile = 'flex min-h-[6rem] w-full flex-col items-center justify-center gap-2 rounded-card border border-surface-line bg-white px-1 py-3 text-center shadow-card transition duration-300 ease-out hover:border-brand/30 active:scale-[0.97]';
  return (
    <section>
      <h2 className="body-4 mb-2 px-1">{t('today.do.title')}</h2>
      <ul className="grid grid-cols-4 gap-2 sm:gap-3">
        {actions.map((a, i) => (
          <li key={a.key}>
            <Link to={a.to} className={tile}><span className={clsx('flex h-11 w-11 items-center justify-center rounded-2xl [&>svg]:h-6 [&>svg]:w-6', TINTS[i % TINTS.length])}>{a.icon}</span><span className="caption-4 leading-tight">{t(a.key)}</span></Link>
          </li>
        ))}
        <li>
          <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className={tile}>
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-surface-sunken text-ink-soft"><SquaresFour className="h-6 w-6" weight={open ? 'fill' : 'regular'} /></span><span className="caption-4 leading-tight">{t('today.do.all')}</span>
          </button>
        </li>
      </ul>
      {open && (
        <div className="card mt-3 animate-fade space-y-5 p-4">
          {nav.map((g) => (
            <div key={g.group}>
              <p className="caption-3 mb-1 px-1 text-ink-faint">{g.group}</p>
              <ul className="grid grid-cols-2 gap-1 sm:grid-cols-3">
                {g.items.filter((i) => i.to !== '/app').map((i) => (
                  <li key={i.to}>
                    <Link to={i.to} className="body-5 flex min-h-[2.75rem] items-center gap-2.5 rounded-xl px-2 leading-tight hover:bg-surface-sunken [&>svg]:h-5 [&>svg]:w-5 [&>svg]:shrink-0 [&>svg]:text-ink-soft">{i.icon}<span className="min-w-0">{i.label}</span></Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** A new school sees the next setup step here until everything is in place. */
function SetupNext() {
  const { can } = useAuth();
  const t = useT();
  const { data } = useApi<{ complete: boolean; steps: { key: string; label: string; done: boolean; href: string }[] }>(can('institution.manage') ? '/setup/checklist' : null);
  const next = data?.steps.find((s) => !s.done);
  if (!data || data.complete || !next) return null;
  const done = data.steps.filter((s) => s.done).length;
  return (
    <Link to={done ? next.href : '/app/setup'} className="card mb-6 flex items-center gap-4 border-brand/30 p-4 transition duration-300 ease-out hover:border-brand">
      <span className="min-w-0 flex-1">
        <span className="caption-5 block text-ink-soft">{t('today.setup', { done, total: data.steps.length })}</span>
        <span className="body-4 mt-0.5 block font-semibold">{say(next.label)}</span>
        <span className="mt-2 block"><Progress value={(100 * done) / data.steps.length} /></span>
      </span>
      <ArrowRight className="h-5 w-5 shrink-0 text-brand" />
    </Link>
  );
}

export function TodayPage() {
  const { me, can } = useAuth();
  const t = useT();
  const { data, error, loading, reload } = useApi<TodayData>('/today', { live: true });
  const news = useApi<any[]>(can('announcements.view', 'announcements.publish') ? '/announcements' : null, { live: true });
  const duty = useHasDuty();
  const day = useDayProgress(data, me?.user?.id);
  const roles = me?.roles ?? [];
  // Owner and principal are the same screens and rights: show the working title only.
  const jobs = roles.filter((r) => !(r.key === 'owner' && roles.some((x) => x.key === 'principal'))).map((r) => r.name);
  const teaches = roles.some((r) => r.dashboard === 'teacher');
  const left = data?.cards.length ?? 0;
  return (
    <div className="mx-auto max-w-5xl">
      <header className="mb-5 flex items-center gap-4 rounded-3xl bg-navy p-5 text-white sm:p-6">
        <div className="min-w-0 flex-1">
          <p className="caption-4 text-sky">{data ? fmtLongDate(data.today) : '\u00a0'}</p>
          <h1 className="heading-5 mt-1">{greeting()}, {firstNameOf(me?.user?.fullName)}</h1>
          <p className="body-6 mt-1 text-white/70">{!data || data.failed.length ? jobs.join(' · ') : left ? t('today.status.todo', { count: left }) : duty ? jobs.join(' · ') : t('today.status.clear')}</p>
          {data && !data.failed.length && (left > 0 || !duty) && <p className="caption-5 mt-1 text-white/50">{jobs.join(' · ')}</p>}
        </div>
        {day.total > 0 && <><Ring done={day.done} total={day.total} /><span className="sr-only">{t('today.status.done', day)}</span></>}
      </header>
      <SetupNext />
      {/* A trip not started or lunches to cook come before anything else, and never sit under an "All done". */}
      {duty && <div className="mb-6"><CampusDutyCards /></div>}
      <div className="grid items-start gap-6 lg:grid-cols-[1.1fr_1fr]">
        <div className="space-y-6">
          {error && !data ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Skeleton className="h-64" /> : data && <NextThing data={data} reload={reload} quiet={duty} />}
          <div className="lg:hidden"><DoSomething /></div>
          {/* Schools using the gate code have no one-tap clock-in card: show how, and the time once done. */}
          {data && can('attendance.clock') && !data.cards.some((c) => c.act === 'clock_in') && <ClockCard />}
          {teaches && <TodayTimetableCard />}
          <AiBriefCard />
        </div>
        <div className="space-y-6">
          <div className="hidden lg:block"><DoSomething /></div>
          <SectionCards />
          {data ? <Numbers items={data.numbers} /> : !error && <Skeleton className="h-20" />}
          {!!news.data?.length && <Card title={t('today.news')} action={<Link to="/app/announcements" className="caption-3 text-brand">{t('common.seeAll')}</Link>}><AnnouncementList items={news.data.slice(0, 2)} /></Card>}
        </div>
      </div>
      <Link to="/app/overview" className="body-4 mt-6 inline-flex items-center gap-1.5 rounded-lg px-1 py-2 text-brand">{t('today.full')} <ArrowRight className="h-4 w-4" /></Link>
    </div>
  );
}

/** The detailed dashboards, one tab for each kind of job. */
export function OverviewPage() {
  const { me } = useAuth();
  const t = useT();
  const kinds = (['principal', 'teacher', 'staff'] as const).filter((d) => me?.roles.some((r) => r.dashboard === d));
  const [tab, setTab] = useState(kinds[0]);
  return (
    <div className="space-y-5">
      {kinds.length > 1 && (
        <div role="tablist" className="flex flex-wrap gap-2">
          {kinds.map((k) => (
            <button key={k} role="tab" aria-selected={k === tab} onClick={() => setTab(k)} className={clsx('body-4 h-10 rounded-full px-4 transition duration-300 ease-out', k === tab ? 'bg-brand text-white' : 'bg-white text-ink-soft shadow-card')}>{t(`today.tab.${k}` as Key)}</button>
          ))}
        </div>
      )}
      {tab === 'principal' ? <PrincipalDashboard /> : tab === 'teacher' ? <TeacherDashboard /> : <StaffDashboard />}
    </div>
  );
}

export function NotesPage() {
  return <div className="mx-auto max-w-2xl"><ParentNotesCard /></div>;
}
