import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  LayoutDashboard, CalendarCheck2, GraduationCap, School, Users, BookOpen, Megaphone, Settings, ScrollText, ShieldCheck,
  Search, LogOut, UserRound, ChevronsUpDown, ChevronDown, Menu, X, Wallet, ClipboardList, CalendarClock, Check, Command, Network, Sun, Mail, Star, Sparkles,
} from './icons';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { fmtDate } from '../lib/format';
import { Avatar, Badge, Logo, LogoMark } from './ui';
import { ViewAsMenu } from './DemoSwitcher';
import { Assistant, toggleAssistant } from './Assistant';
import { NotificationBell } from './NotificationBell';
import { useT, type Key } from '../lib/i18n';
import { LanguageSwitch } from './LanguageSwitch';

// Loaded on demand so the billing page code stays out of the main bundle.
const BillingStatusBanner = lazy(() => import('../pages/billing').then((m) => ({ default: m.BillingStatusBanner })));
import { CalendarBlank, ChartLine, Bus, ForkKnife, DoorOpen, FirstAidKit, Books, Notebook, Exam, UserPlus, Bed, Package, Money, Certificate, Receipt, ChatsCircle, TreeStructure, IdentificationCard, Trophy, FileText, HandHeart } from '@phosphor-icons/react';

interface NavItem { to: string; label: Key; icon: ReactNode; perms?: string[]; end?: boolean; core?: boolean; coreIf?: string[]; own?: string[]; tab?: Key }

// Labels are i18n keys (lib/i18n-strings.ts), translated in useVisibleNav.
// core: always in the short list. coreIf: in the short list for anyone holding one of these. own: also in the short list for someone whose job it is
// (holds one of these permissions) but who does not run the whole school. The rest fold under "More".
// tab: short label for the phone tab bar.
const NAV: { group: Key; items: NavItem[] }[] = [
  {
    group: 'nav.g.overview',
    items: [
      { to: '/app', label: 'nav.dashboard', icon: <LayoutDashboard />, end: true, core: true },
      { to: '/app/children', label: 'nav.children', icon: <UserRound />, perms: ['children.view'], core: true, tab: 'tab.children' },
      { to: '/app/overview', label: 'nav.overview', icon: <ChartLine /> },
      { to: '/app/calendar', label: 'nav.calendar', icon: <CalendarBlank />, perms: ['calendar.view', 'calendar.manage'], core: true },
      { to: '/app/attendance', label: 'nav.attendance', icon: <CalendarCheck2 />, perms: ['attendance.view', 'attendance.record', 'attendance.record.any'], end: true, core: true },
      { to: '/app/reports', label: 'nav.reports', icon: <ChartLine />, perms: ['reports.analytics'] },
      { to: '/app/attendance/corrections', label: 'nav.corrections', icon: <Check />, perms: ['attendance.record', 'attendance.record.any'] },
    ],
  },
  {
    group: 'nav.g.people',
    items: [
      { to: '/app/students', label: 'nav.learners', icon: <GraduationCap />, perms: ['students.view', 'students.view.assigned', 'students.manage'], core: true },
      { to: '/app/staff', label: 'nav.staff', icon: <Users />, perms: ['staff.view', 'staff.manage'], core: true },
      { to: '/app/departments', label: 'nav.departments', icon: <TreeStructure />, perms: ['attendance.clock', 'staff.view'], coreIf: ['assessments.record', 'assessments.manage'] },
      { to: '/app/people', label: 'nav.colleagues', icon: <IdentificationCard />, perms: ['attendance.clock', 'staff.view'], own: ['attendance.clock'] },
      { to: '/app/recognition', label: 'nav.recognition', icon: <Trophy />, perms: ['attendance.clock', 'staff.view'] },
      { to: '/app/admissions', label: 'nav.admissions', icon: <UserPlus />, perms: ['admissions.manage'], own: ['admissions.manage'] },
      { to: '/app/payroll', label: 'nav.payroll', icon: <Money />, perms: ['payroll.manage', 'attendance.clock'], own: ['payroll.manage'] },
      { to: '/app/leave', label: 'nav.leave', icon: <Sun />, perms: ['leave.request', 'leave.manage'], own: ['leave.request'] },
    ],
  },
  {
    group: 'nav.g.academics',
    items: [
      { to: '/app/classes', label: 'nav.classes', icon: <School />, perms: ['classes.view', 'classes.manage'], coreIf: ['classes.manage', 'attendance.record', 'assessments.record'] },
      { to: '/app/timetable', label: 'nav.timetable', icon: <CalendarClock />, perms: ['timetable.view', 'timetable.manage'], end: true, coreIf: ['timetable.manage', 'assessments.record', 'homework.manage'] },
      { to: '/app/assessments', label: 'nav.assessments', icon: <ClipboardList />, perms: ['assessments.record', 'assessments.manage', 'reports.view'], core: true },
      { to: '/app/homework', label: 'nav.homework', icon: <Notebook />, perms: ['homework.manage'], core: true },
      { to: '/app/timetable/cover', label: 'nav.cover', icon: <Users />, perms: ['timetable.manage'] },
      { to: '/app/exams', label: 'nav.exams', icon: <Exam />, perms: ['exams.manage', 'timetable.view'], own: ['exams.manage'] },
      { to: '/app/papers', label: 'nav.papers', icon: <FileText />, perms: ['assessments.record', 'assessments.manage', 'exams.manage'], own: ['assessments.record'] },
      { to: '/app/registration', label: 'nav.registration', icon: <Certificate />, perms: ['registration.manage'], own: ['registration.manage'] },
      { to: '/app/setup/academics', label: 'nav.academicStructure', icon: <BookOpen />, perms: ['academics.manage'] },
    ],
  },
  {
    group: 'nav.g.finance',
    items: [
      { to: '/app/finance', label: 'nav.fees', icon: <Wallet />, perms: ['finance.view', 'finance.collect'], core: true, tab: 'tab.fees' },
      { to: '/app/receipts', label: 'nav.receipts', icon: <Receipt />, perms: ['attendance.clock', 'finance.view', 'finance.manage'], core: true },
    ],
  },
  {
    group: 'nav.g.campus',
    items: [
      { to: '/app/transport', label: 'nav.transport', icon: <Bus />, perms: ['transport.view', 'transport.manage', 'transport.operate'], own: ['transport.manage', 'transport.operate'] },
      { to: '/app/meals', label: 'nav.meals', icon: <ForkKnife />, perms: ['meals.view', 'meals.manage'], own: ['meals.manage'], tab: 'tab.meals' },
      { to: '/app/gate', label: 'nav.gate', icon: <DoorOpen />, perms: ['gate.operate'], own: ['gate.operate'], tab: 'tab.gate' },
      { to: '/app/health', label: 'nav.health', icon: <FirstAidKit />, perms: ['health.manage'], own: ['health.manage'] },
      { to: '/app/library', label: 'nav.library', icon: <Books />, perms: ['library.manage'], own: ['library.manage'] },
      { to: '/app/boarding', label: 'nav.boarding', icon: <Bed />, perms: ['boarding.manage', 'boarding.house'], own: ['boarding.manage', 'boarding.house'] },
      { to: '/app/inventory', label: 'nav.inventory', icon: <Package />, perms: ['inventory.manage', 'attendance.clock'], own: ['inventory.manage'] },
    ],
  },
  {
    group: 'nav.g.communication',
    items: [
      { to: '/app/announcements', label: 'nav.announcements', icon: <Megaphone />, perms: ['announcements.view', 'announcements.publish'], core: true, tab: 'tab.news' },
      { to: '/app/chat', label: 'nav.chat', icon: <ChatsCircle />, perms: ['attendance.clock', 'staff.view'], core: true },
      { to: '/app/messages', label: 'nav.messages', icon: <Mail />, perms: ['messages.view', 'messages.send'], core: true },
      { to: '/app/support', label: 'nav.support', icon: <HandHeart />, perms: ['institution.manage', 'students.manage', 'finance.manage', 'staff.manage'] },
      { to: '/app/network', label: 'nav.network', icon: <Network />, perms: ['network.view'], core: true },
    ],
  },
  {
    group: 'nav.g.administration',
    items: [
      { to: '/app/settings', label: 'nav.settings', icon: <Settings />, perms: ['institution.manage', 'attendance.policy.manage'] },
      { to: '/app/roles', label: 'nav.roles', icon: <ShieldCheck />, perms: ['roles.manage'] },
      { to: '/app/billing', label: 'nav.billing', icon: <Star />, perms: ['subscription.view', 'billing.manage'] },
      { to: '/app/audit', label: 'nav.audit', icon: <ScrollText />, perms: ['audit.view'] },
    ],
  },
];

/** Up to this many pages everything shows; beyond it, rarely used pages fold under "More". */
const SHORT_LIST = 10;
/** Phone tab bar picks the first three of these the person can open (Home and Menu are always there). */
const TAB_ORDER = ['/app/attendance', '/app/finance', '/app/children', '/app/homework', '/app/health', '/app/transport', '/app/gate', '/app/library', '/app/meals', '/app/boarding', '/app/chat', '/app/students', '/app/calendar', '/app/announcements'];

type VisibleItem = Omit<NavItem, 'label'> & { label: string; tabLabel: string; primary: boolean };

export function useVisibleNav(): { group: string; items: VisibleItem[] }[] {
  const { can, me } = useAuth();
  const t = useT();
  // Page names follow the institution's words (Students / Cohorts at a university…), via t().
  const rename: Partial<Record<Key, Key>> = {
    // Staff without the manager permission get their own slice of these pages.
    ...(can('payroll.manage') ? {} : { 'nav.payroll': 'nav.payslips' as Key }),
    ...(can('inventory.manage') ? {} : { 'nav.inventory': 'nav.requestSupplies' as Key }),
  };
  const tertiary = ['university', 'college', 'tvet'].includes(me?.institution?.type ?? '');
  // Pages that do not belong to this kind of school stay out of the menu: unit registration is for
  // higher education, and a day school has no boarding.
  const fits = (i: NavItem) => (i.to !== '/app/registration' || tertiary) && (i.to !== '/app/boarding' || me?.institution?.dayBoarding !== 'day');
  const runsSchool = can('institution.manage');
  const groups = NAV.map((g) => ({ group: t(g.group), items: g.items.filter((i) => (!i.perms || can(...i.perms)) && fits(i)) })).filter((g) => g.items.length);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  return groups.map((g) => ({
    group: g.group,
    items: g.items.map((i) => {
      const label = t(rename[i.label] ?? i.label);
      return { ...i, label, tabLabel: i.tab ? t(i.tab) : label, primary: total <= SHORT_LIST || !!i.core || (!!i.coreIf && can(...i.coreIf)) || (!runsSchool && !!i.own && can(...i.own)) };
    }),
  }));
}

/**
 * Unread chats. Asking also tells senders their message has arrived (two ticks) and keeps this
 * person shown as online, so it runs wherever they are in the app.
 */
interface Waiting { unread: number; people?: number; titles?: number }
const waitingNow = { v: { unread: 0 } as Waiting, set: new Set<(v: Waiting) => void>() };
function useChatHeartbeat() {
  const { can } = useAuth();
  const enabled = can('attendance.clock', 'staff.view');
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    const tick = () => document.visibilityState === 'visible' && api.get<Waiting>('/chat/unread').then((r) => { if (!stop) { waitingNow.v = r; waitingNow.set.forEach((f) => f(r)); } }, () => {});
    tick();
    const t = setInterval(tick, 20_000);
    document.addEventListener('visibilitychange', tick);
    return () => { stop = true; clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, [enabled]);
}
/** Chats not read, people asking to connect, and titles a leader has to confirm, each on its own menu item. */
const waitingFor = (to: string, w: Waiting) => (to === '/app/chat' ? w.unread : to === '/app/people' ? (w.people ?? 0) : to === '/app/staff' ? (w.titles ?? 0) : 0);
function useWaiting() {
  const [v, setV] = useState(waitingNow.v);
  useEffect(() => { waitingNow.set.add(setV); setV(waitingNow.v); return () => void waitingNow.set.delete(setV); }, []);
  return v;
}

/** Chat, one tap away on every page, with how many messages are waiting. */
function ChatButton() {
  const t = useT();
  const { can } = useAuth();
  const n = useWaiting().unread;
  if (!can('attendance.clock', 'staff.view')) return null;
  return (
    <Link to="/app/chat" aria-label={n ? `${t('nav.chat')}, ${t('nav.unread', { n })}` : t('nav.chat')} className="relative flex h-10 w-10 items-center justify-center rounded-xl text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink">
      <ChatsCircle className="h-5 w-5" />
      {n > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-growth px-1 text-[11px] font-bold text-white ring-2 ring-white">{n > 99 ? '99+' : n}</span>}
    </Link>
  );
}

/** New Network activity, checked every 30 s (only for network users). */
function useNetworkBadge() {
  const { can } = useAuth();
  const enabled = can('network.view');
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    const tick = () =>
      api
        .get<{ notifications: number }>('/network/unread')
        .then((r) => !stop && setN(r.notifications ?? 0))
        .catch(() => {});
    tick();
    const t = setInterval(tick, 30_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [enabled]);
  return n;
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { me } = useAuth();
  const t = useT();
  const nav = useVisibleNav();
  const networkUnread = useNetworkBadge();
  const waiting = useWaiting();
  const { pathname } = useLocation();
  const primary = nav.map((g) => ({ group: g.group, items: g.items.filter((i) => i.primary) })).filter((g) => g.items.length);
  const extra = nav.map((g) => ({ group: g.group, items: g.items.filter((i) => !i.primary) })).filter((g) => g.items.length);
  const extraCount = extra.reduce((n, g) => n + g.items.length, 0);
  const onExtra = extra.some((g) => g.items.some((i) => pathname === i.to || pathname.startsWith(i.to + '/')));
  const [showMore, setShowMore] = useState(() => localStorage.getItem('nav.more') === '1');
  const moreOpen = showMore || onExtra;
  const toggleMore = () => {
    localStorage.setItem('nav.more', showMore ? '0' : '1');
    setShowMore(!showMore);
  };
  const renderGroup = (g: { group: string; items: VisibleItem[] }) => (
    <div key={g.group}>
      <p className="eyebrow mb-1.5 px-3 text-[11px] text-navy-400/80">{g.group}</p>
      <ul className="space-y-0.5">
        {g.items.map((i) => (
          <li key={i.to}>
            <NavLink
              to={i.to}
              end={i.end}
              onClick={onNavigate}
              className={({ isActive }) =>
                clsx('group flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition duration-300 ease-out [&>svg]:h-5 [&>svg]:w-5 [&>svg]:shrink-0', isActive ? 'bg-white/10 text-white [&>svg]:text-sky' : 'text-navy-400 hover:bg-white/5 hover:text-white')
              }
            >
              {i.icon}
              <span className="min-w-0 flex-1 truncate leading-snug">{i.label}</span>
              {waitingFor(i.to, waiting) > 0 && (
                <span className="rounded-full bg-growth px-1.5 py-0.5 text-[11px] font-bold leading-none text-white" aria-label={t('bell.new', { n: waitingFor(i.to, waiting) })}>{waitingFor(i.to, waiting) > 99 ? '99+' : waitingFor(i.to, waiting)}</span>
              )}
              {i.to === '/app/network' && networkUnread > 0 && (
                <span className="rounded-full bg-sky px-1.5 py-0.5 text-[11px] font-bold leading-none text-navy" aria-label={t('nav.unread', { n: networkUnread })}>{networkUnread > 99 ? '99+' : networkUnread}</span>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <nav className="flex h-full flex-col gap-5 overflow-y-auto px-3 pb-4" aria-label="Main">
      <div className="px-2 pt-2">
        <Logo dark />
      </div>
      <InstitutionSwitcher />
      {primary.map(renderGroup)}
      {extraCount > 0 && (
        <div className="space-y-5">
          <button onClick={toggleMore} disabled={onExtra} aria-expanded={moreOpen} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-navy-400 transition duration-300 ease-out hover:bg-white/5 hover:text-white disabled:cursor-default disabled:hover:bg-transparent">
            <ChevronDown className={clsx('h-5 w-5 shrink-0 transition-transform', moreOpen && 'rotate-180')} />
            <span className="flex-1 text-left">{moreOpen ? t('nav.less') : t('nav.more')}</span>
            {!moreOpen && <span className="text-xs text-navy-400/70">{extraCount}</span>}
          </button>
          {moreOpen && extra.map(renderGroup)}
        </div>
      )}
      {me?.user?.isPlatformAdmin && (
        <NavLink to="/platform" className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm text-navy-400 hover:bg-white/5 hover:text-white [&>svg]:h-5 [&>svg]:w-5">
          <ShieldCheck /> {t('nav.platform')}
        </NavLink>
      )}
      {me?.subscription && me.permissions.includes('subscription.view') && (
        <div className="mt-auto rounded-2xl bg-white/5 p-4 text-xs text-white ring-1 ring-white/10">
          <div className="flex items-center justify-between">
            <span className="font-semibold">{me.subscription.planName} plan</span>
            <Badge tone={me.subscription.status === 'trialing' ? 'brand' : 'ok'}>{me.subscription.status === 'trialing' ? 'Trial' : me.subscription.status}</Badge>
          </div>
          {me.subscription.trialEndsAt && (
            <p className="mt-1 text-navy-400">
              Trial ends {fmtDate(me.subscription.trialEndsAt)}
            </p>
          )}
        </div>
      )}
    </nav>
  );
}

const jobNames = (roles: { name: string }[]) => [...new Set(roles.map((r) => r.name))].join(' · ');

function InstitutionSwitcher() {
  const { me, refresh } = useAuth();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const inst = me?.institution;
  if (!inst) return null;
  const options = me.memberships; // one entry per school: all of a person's roles there work together
  const switchTo = async (institutionId: string) => {
    await api.post('/auth/switch', { institutionId });
    setOpen(false);
    await refresh();
    navigate('/app');
  };
  return (
    <div className="relative pt-1">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-3 rounded-2xl bg-white/5 p-2 text-left ring-1 ring-white/10 transition duration-300 ease-out hover:bg-white/10" aria-expanded={open}>
        {inst.logoUrl ? (
          <img src={inst.logoUrl} alt="" className="h-8 w-8 rounded-lg object-cover" />
        ) : (
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-sm font-bold text-white">{inst.name[0]}</span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold leading-tight text-white">{inst.name}</span>
          <span className="block truncate text-xs text-navy-400">{jobNames(me.roles)}</span>
        </span>
        {options.length > 1 && <ChevronsUpDown className="h-4 w-4 text-navy-400" />}
      </button>
      {open && options.length > 1 && (
        <div className="absolute left-0 right-0 z-30 mt-2 animate-rise rounded-2xl border border-surface-line bg-white p-1 text-ink shadow-pop">
          {options.map((m) => {
            const active = m.id === inst.id;
            return (
              <button key={m.id} onClick={() => switchTo(m.id)} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-surface-sunken">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{m.name}</span>
                  <span className="block text-xs text-ink-soft">{jobNames(m.roles)}</span>
                </span>
                {active && <Check className="h-4 w-4 text-brand" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const { me, logout } = useAuth();
  const t = useT();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  if (!me?.user) return null;
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 rounded-full p-0.5 transition duration-300 ease-out hover:ring-4 hover:ring-brand/10" aria-label={t('shell.accountMenu')} aria-expanded={open}>
        <Avatar name={me.user.fullName} src={me.user.photoUrl} size={32} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-2 w-72 max-w-[calc(100vw-1.5rem)] animate-rise rounded-2xl border border-surface-line bg-white p-1 shadow-pop">
            <div className="px-3 py-2.5">
              <p className="truncate text-sm font-medium">{me.user.fullName}</p>
              <p className="truncate text-xs text-ink-soft">{me.user.email}</p>
            </div>
            <div className="my-1 h-px bg-surface-line" />
            <LanguageSwitch variant="menu" />
            <div className="my-1 h-px bg-surface-line" />
            <Link to="/app/profile" onClick={() => setOpen(false)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-soft hover:bg-surface-sunken hover:text-ink">
              <UserRound className="h-4 w-4 shrink-0" /> {t('shell.profile')}
            </Link>
            <button
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-soft hover:bg-surface-sunken hover:text-ink"
            >
              <LogOut className="h-4 w-4 shrink-0" /> {me.demoMode ? t('shell.signOutDemo') : t('shell.signOut')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Ctrl/⌘+K command bar: jump to pages and search learners by name or admission number. */
function CommandBar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useVisibleNav();
  const { can } = useAuth();
  const t = useT();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [students, setStudents] = useState<any[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const canSearch = can('students.view', 'students.view.assigned');

  useEffect(() => {
    if (open) {
      setQ('');
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    if (!canSearch || q.trim().length < 2) return setStudents([]);
    const t = setTimeout(() => api.get<any[]>(`/students?q=${encodeURIComponent(q.trim())}`).then((r) => setStudents(r.slice(0, 6))).catch(() => setStudents([])), 180);
    return () => clearTimeout(t);
  }, [q, canSearch]);

  const results = useMemo(() => {
    const pages = nav.flatMap((g) => g.items).filter((i) => i.label.toLowerCase().includes(q.toLowerCase())).map((i) => ({ key: i.to, label: i.label, hint: t('shell.page'), to: i.to }));
    const learners = students.map((s) => ({ key: s.id, label: `${s.firstName} ${s.lastName}`, hint: `${s.className ?? ''} · ${s.admissionNo}`, to: `/app/students/${s.id}` }));
    return [...learners, ...pages];
  }, [nav, q, students, t]);

  if (!open) return null;
  const go = (to: string) => {
    navigate(to);
    onClose();
  };
  return (
    <div className="fixed inset-0 z-50 flex animate-fade items-start justify-center bg-navy/40 px-4 pt-[12vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div className="w-full max-w-lg animate-rise overflow-hidden rounded-3xl bg-white shadow-pop" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Search">
        <div className="flex items-center gap-2 border-b border-surface-line px-4">
          <Search className="h-4 w-4 text-ink-faint" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, results.length - 1));
              if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
              if (e.key === 'Enter' && results[active]) go(results[active].to);
            }}
            placeholder={canSearch ? t('shell.searchPlaceholder') : t('shell.jumpPlaceholder')}
            className="h-12 flex-1 bg-transparent text-sm outline-none"
          />
        </div>
        <ul className="max-h-80 overflow-y-auto p-1.5">
          {results.length === 0 && <li className="px-3 py-6 text-center text-sm text-ink-soft">{t('shell.noMatches')}</li>}
          {results.map((r, i) => (
            <li key={r.key}>
              <button onMouseEnter={() => setActive(i)} onClick={() => go(r.to)} className={clsx('flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm', i === active && 'bg-brand-soft text-brand')}>
                <span className="font-medium">{r.label}</span>
                <span className="text-xs text-ink-faint">{r.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function AppShell() {
  const { can } = useAuth();
  const t = useT();
  const [mobileOpen, setMobileOpen] = useState(false);
  useChatHeartbeat();
  const [cmdOpen, setCmdOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setMobileOpen(false), [location.pathname]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="min-h-screen [--assistant-offset:5.25rem] lg:grid lg:grid-cols-[264px_1fr] lg:[--assistant-offset:1rem]">
      <aside className="sticky top-0 hidden h-screen bg-navy pt-4 print:hidden lg:block">
        <Sidebar />
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-[45] lg:hidden">
          <div className="absolute inset-0 animate-fade bg-navy/50 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-full max-w-xs animate-rise bg-navy/95 pt-4 shadow-pop backdrop-blur-xl">
            <button onClick={() => setMobileOpen(false)} className="absolute right-4 top-5 z-10 rounded-lg p-2 text-navy-400 hover:text-white" aria-label={t('shell.closeMenu')}>
              <X className="h-5 w-5" />
            </button>
            <Sidebar onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}
      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-surface-line bg-white/80 px-3 backdrop-blur-xl print:hidden sm:gap-3 sm:px-6">
          <Link to="/app" className="shrink-0 lg:hidden" aria-label={t('nav.dashboard')}>
            <LogoMark size={32} />
          </Link>
          <button onClick={() => setCmdOpen(true)} className="flex h-10 min-w-0 max-w-md flex-1 items-center gap-2 rounded-xl border border-surface-line bg-surface-sunken px-3 text-sm text-ink-faint transition duration-300 ease-out hover:border-brand/30 hover:bg-white">
            <Search className="h-4 w-4" />
            <span className="flex-1 truncate text-left">{t('shell.search')}</span>
            <kbd className="caption-4 hidden items-center gap-0.5 rounded-md border border-surface-line bg-white px-2 sm:flex">
              <Command className="h-3 w-3" />K
            </kbd>
          </button>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <ViewAsMenu />
            <ChatButton />
            <NotificationBell />
            <UserMenu />
          </div>
        </header>
        <main className="mx-auto max-w-[1280px] px-4 pb-44 pt-5 sm:px-6 sm:pt-6 lg:py-8">
          {can('subscription.view', 'billing.manage') && (
            <Suspense fallback={null}>
              <BillingStatusBanner />
            </Suspense>
          )}
          <Outlet />
        </main>
      </div>
      <TabBar onMenu={() => setMobileOpen(true)} />
      <CommandBar open={cmdOpen} onClose={() => setCmdOpen(false)} />
      <Assistant inTabBar />
    </div>
  );
}

/** Phone and tablet tab bar: Home, the person's two most used pages, the assistant in the middle, and Menu for the rest. */
function TabBar({ onMenu }: { onMenu: () => void }) {
  const t = useT();
  const { can } = useAuth();
  const ask = can('ai.use');
  const items = useVisibleNav().flatMap((g) => g.items);
  const picks = TAB_ORDER.map((to) => items.find((i) => i.to === to)).filter((i): i is VisibleItem => !!i).slice(0, ask ? 2 : 3);
  const tab = 'flex h-16 w-full flex-col items-center justify-center gap-1 px-0.5 text-[11px] font-medium transition [&>svg]:h-6 [&>svg]:w-6 [&>svg]:shrink-0';
  return (
    <nav aria-label="Tabs" className="fixed inset-x-0 bottom-0 z-30 border-t border-surface-line bg-white/90 backdrop-blur-xl print:hidden lg:hidden" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <ul className="mx-auto grid max-w-xl" style={{ gridTemplateColumns: `repeat(${picks.length + (ask ? 3 : 2)}, minmax(0, 1fr))` }}>
        {[{ to: '/app', end: true, icon: <LayoutDashboard />, tabLabel: t('tab.home') }, ...picks].map((i, n) => (
          <li key={i.to} style={{ order: n }}>
            <NavLink to={i.to} end={i.end} className={({ isActive }) => clsx(tab, isActive ? 'text-brand' : 'text-ink-soft hover:text-ink')}>
              {i.icon}
              <span className="block max-w-full truncate leading-tight">{i.tabLabel}</span>
            </NavLink>
          </li>
        ))}
        {ask && (
          <li style={{ order: 1 }}>
            <button onClick={toggleAssistant} className={clsx(tab, 'text-ink-soft hover:text-ink')}>
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-navy"><Sparkles className="h-5 w-5 text-sky" weight="fill" /></span>
              <span className="block max-w-full truncate leading-tight">{t('tab.ask')}</span>
            </button>
          </li>
        )}
        <li style={{ order: 9 }}>
          <button onClick={onMenu} className={clsx(tab, 'text-ink-soft hover:text-ink')} aria-label={t('shell.openMenu')}>
            <Menu />
            <span className="block max-w-full truncate leading-tight">{t('tab.menu')}</span>
          </button>
        </li>
      </ul>
    </nav>
  );
}

/** Mobile-first portal for parents and learners: no admin chrome. */
export function PortalShell({ children }: { children: ReactNode }) {
  const { me, can } = useAuth();
  const t = useT();
  const tabs = [
    { to: '/app', label: t('tab.home'), icon: <LayoutDashboard />, end: true, show: true },
    { to: '/app/homework', label: t('tab.homework'), icon: <Notebook />, show: !['university', 'college', 'tvet'].includes(me?.institution?.type ?? '') && can('children.view', 'self.view') },
    // Higher education: units, grades and transcript replace homework as the daily tab.
    { to: '/app/my-units', label: t('tab.units'), icon: <Certificate />, show: ['university', 'college', 'tvet'].includes(me?.institution?.type ?? '') && can('children.view', 'self.view') },
    { to: '/app/calendar', label: t('tab.calendar'), icon: <CalendarBlank />, show: can('calendar.view') },
    { to: '/app/announcements', label: t('tab.news'), icon: <Megaphone />, show: can('announcements.view') },
    { to: '/app/profile', label: t('tab.me'), icon: <UserRound />, show: true },
  ].filter((x) => x.show);
  return (
    <div className="min-h-screen bg-surface-sunken" style={{ ['--assistant-offset' as string]: '5.25rem' }}>
      <header className="sticky top-0 z-20 border-b border-surface-line bg-white/80 backdrop-blur-xl print:hidden">
        <div className="mx-auto flex h-16 max-w-2xl items-center gap-2 px-4 sm:gap-3">
          <Link to="/app" className="flex min-w-0 flex-1 items-center gap-2.5">
            {me?.institution?.logoUrl ? (
              <img src={me.institution.logoUrl} alt="" className="h-8 w-8 shrink-0 rounded-lg object-cover" />
            ) : (
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-sm font-bold text-white">{me?.institution?.name?.[0] ?? "O"}</span>
            )}
            <span className="min-w-0 truncate text-sm font-semibold leading-tight">{me?.institution?.name}</span>
          </Link>
          <div className="flex shrink-0 items-center gap-1.5">
            <ViewAsMenu />
            <NotificationBell />
            <UserMenu />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-6 pb-16">{children}</main>
      <footer className="pb-40 text-center print:hidden"><Logo className="opacity-60" /></footer>
      {/* Bottom tab bar: thumb-friendly navigation for parents and learners on phones. */}
      <nav aria-label="Portal" className="fixed inset-x-0 bottom-0 z-30 border-t border-surface-line bg-white/90 backdrop-blur-xl print:hidden" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <ul className="mx-auto grid max-w-2xl" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map((tab) => (
            <li key={tab.to}>
              <NavLink
                to={tab.to}
                end={tab.end}
                className={({ isActive }) => clsx('flex h-16 flex-col items-center justify-center gap-1 px-0.5 text-xs font-medium transition [&>svg]:h-6 [&>svg]:w-6 [&>svg]:shrink-0', isActive ? 'text-brand' : 'text-ink-soft hover:text-ink')}
              >
                {tab.icon}
                <span className="block max-w-full truncate leading-tight">{tab.label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Assistant />
    </div>
  );
}
