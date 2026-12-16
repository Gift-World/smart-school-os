import { say } from '../../lib/say';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertOctagon, AlertTriangle, ArrowUpRight, Check, ChevronDown, Info, UserCheck, Users, GraduationCap, Wallet, QrCode, CalendarCheck2, Megaphone } from '../../components/icons';
import { clsx } from 'clsx';
import { useApi } from '../../lib/hooks';
import { FeeSummaryCard } from './Others';
import { SectionCards } from './Sections';
import { MyCalendarCard } from '../calendar';
import { BoardingDutyCard } from '../boarding';
import { useTerms } from '../../lib/terms';
import { AiBriefCard } from '../../components/Assistant';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { firstNameOf, fmtDate, fmtLongDate, fmtNum, greeting, pct, timeAgo } from '../../lib/format';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Skeleton, Stat, useToast } from '../../components/ui';

export interface Insight {
  key: string;
  severity: 1 | 2 | 3;
  category: string;
  title: string;
  what: string;
  why: string;
  data: { label: string; value: string; href?: string }[];
  action: string;
  responsible: string;
  status: 'open' | 'acknowledged' | 'resolved';
}

export default function PrincipalDashboard() {
  const { me, can } = useAuth();
  const t = useTerms();
  const { data, error, loading, reload } = useApi<any>('/dashboard/principal', { live: true });

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <DashboardSkeleton />;
  const d = data;
  const marked = d.students.present + d.students.late + d.students.absent + d.students.excused;
  const rate = pct(d.students.present + d.students.late, marked);
  const firstName = firstNameOf(me?.user?.fullName);
  const top = d.insights.filter((i: Insight) => i.status !== 'resolved').slice(0, 3);
  const rest = d.insights.filter((i: Insight) => !top.includes(i));
  // The AI brief above already lists today's top items, so the full insight cards fold away.
  const briefShown = can('ai.use') && can('insights.view', 'leave.manage', 'timetable.manage');

  return (
    <div className="space-y-6">
      <section className="animate-rise overflow-hidden rounded-3xl bg-navy p-6 text-white sm:p-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="caption-4 text-sky">{fmtLongDate(d.today)}{d.period && <> · {d.period.name}</>}</p>
            <h1 className="heading-4 sm:heading-3 hero-text mt-2">{greeting()}, {firstName}</h1>
            <p className="body-6 mt-2 max-w-xl text-navy-400">
              {top.length
                ? `${top.length} thing${top.length > 1 ? 's' : ''} need${top.length > 1 ? '' : 's'} you today. The rest looks normal.`
                : `All quiet. We’ll flag anything unusual as ${t.register}s come in.`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/app/attendance/kiosk"><Button variant="light"><QrCode className="h-4 w-4" /> Open gate kiosk</Button></Link>
            <Link to="/app/announcements"><Button className="bg-white/10 hover:bg-white/15"><Megaphone className="h-4 w-4" /> Announce</Button></Link>
          </div>
        </div>
      </section>

      {d.setupIncomplete && (
        <Alert tone="brand" title="Finish setting up your school">
          A few steps remain before every dashboard fills with live data. <Link to="/app/setup" className="font-medium text-brand underline">Continue setup →</Link>
        </Alert>
      )}

      {/* ── KPIs: each answers "is today normal?" */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={`${t.Learners} present today`}
          icon={<GraduationCap className="h-4 w-4" />}
          value={rate == null ? '—' : `${rate}%`}
          tone={rate == null ? undefined : rate >= 92 ? 'ok' : rate >= 85 ? 'warn' : 'bad'}
          sub={marked ? `${fmtNum(d.students.present + d.students.late)} of ${fmtNum(marked)} marked · ${d.students.late} late` : `No ${t.register}s yet today`}
        />
        <Stat
          label={`${t.register[0].toUpperCase() + t.register.slice(1)}s taken`}
          icon={<CalendarCheck2 className="h-4 w-4" />}
          value={`${d.students.registers}/${d.students.registersExpected}`}
          tone={d.students.registers < d.students.registersExpected ? 'warn' : 'ok'}
          sub={d.students.registers < d.students.registersExpected ? `${d.students.registersExpected - d.students.registers} ${d.students.registersExpected - d.students.registers === 1 ? t.klass : t.classes} outstanding` : `All ${t.classes} accounted for`}
        />
        <Stat
          label="Staff clocked in"
          icon={<UserCheck className="h-4 w-4" />}
          value={`${d.staff.clocked_in}/${d.staff.total}`}
          tone={d.staff.pastClockInDeadline && d.staff.clocked_in < d.staff.total - d.staff.on_leave ? 'warn' : undefined}
          sub={`${d.staff.late} late · clock-in by ${d.staff.clockInBy.slice(0, 5)}`}
        />
        <Stat label="Enrolment" icon={<Users className="h-4 w-4" />} value={fmtNum(d.counts.learners)} sub={`${d.counts.classes} ${t.classes} · ${d.counts.teachers} ${t.teachers} · ${pct(d.counts.girls, d.counts.learners) ?? 0}% girls`} />
      </div>

      <SectionCards />

      <AiBriefCard />

      {/* ── Three things requiring attention */}
      <section aria-labelledby="attn">
        {briefShown ? (
          <AllInsights insights={d.insights} onChange={reload} />
        ) : (
          <>
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 id="attn" className="text-base font-semibold">
            {top.length ? `${top.length === 1 ? 'One thing' : top.length === 2 ? 'Two things' : 'Three things'} need your attention` : 'Nothing needs your attention'}
          </h2>
          <span className="hidden text-xs text-ink-faint sm:inline">From today’s records</span>
        </div>
        {top.length === 0 ? (
          <Card><EmptyState icon={<Check className="h-5 w-5" />} title="All clear" description="Registers are in, staff are present and no attendance patterns need follow-up." /></Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {top.map((i: Insight) => <InsightCard key={i.key} insight={i} onChange={reload} />)}
          </div>
        )}
        {rest.length > 0 && <MoreInsights insights={rest} onChange={reload} />}
          </>
        )}
      </section>

      <BoardingDutyCard />

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3" title="Is attendance improving?" subtitle={say('Learner attendance and staff clock-in rate, last 15 school days')}>
          <div className="h-64 px-2 pb-3 pt-4">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={d.trend.map((t: any) => ({ ...t, label: fmtDate(t.date) }))} margin={{ left: -18, right: 12 }}>
                <defs>
                  <linearGradient id="g" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="rgb(var(--brand))" stopOpacity={0.22} />
                    <stop offset="100%" stopColor="rgb(var(--brand))" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#eef2f7" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={18} />
                <YAxis domain={[60, 100]} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} unit="%" />
                <ReferenceLine y={90} stroke="#cbd5e1" strokeDasharray="4 4" label={{ value: 'Target 90%', fontSize: 10, fill: '#94a3b8', position: 'insideTopLeft' }} />
                <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 12 }} formatter={(v: any, n: any) => [`${v}%`, n === 'rate' ? 'Learners' : 'Staff']} />
                <Area type="monotone" dataKey="rate" stroke="rgb(var(--brand))" strokeWidth={2} fill="url(#g)" connectNulls />
                <Line type="monotone" dataKey="staffRate" stroke="#60A5FA" strokeWidth={1.5} dot={false} strokeDasharray="3 3" connectNulls />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="flex gap-4 border-t border-surface-line px-5 py-2.5 text-xs text-ink-soft">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-brand" /> {t.Learners} present</span>
            <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 bg-sky-500" /> Staff clocked in</span>
          </div>
        </Card>

        <Card className="lg:col-span-2" title={`Which ${t.classes} are below target today?`} subtitle={`Share of ${t.learners} present, by ${t.klass}`}>
          {d.byClass.length === 0 ? (
            <EmptyState title={say('No classes yet')} action={<Link to="/app/classes"><Button size="sm">{say('Create classes')}</Button></Link>} />
          ) : (
            <div className="h-64 px-2 pb-3 pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={d.byClass.map((c: any) => ({ name: c.name.replace('Grade ', 'G'), full: c.name, rate: c.marked ? pct(c.present, c.marked) : 0, marked: c.marked }))} layout="vertical" margin={{ left: 4, right: 16 }}>
                  <CartesianGrid stroke="#eef2f7" horizontal={false} />
                  <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 11, fill: '#94a3b8' }} unit="%" tickLine={false} axisLine={false} />
                  <YAxis type="category" dataKey="name" width={62} tick={{ fontSize: 11, fill: '#475569' }} tickLine={false} axisLine={false} />
                  <Tooltip cursor={{ fill: '#f8fafc' }} contentStyle={{ borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 12 }} formatter={(v: any, _n, p: any) => [p.payload.marked ? `${v}%` : 'Register not taken', p.payload.full]} labelFormatter={() => ''} />
                  <Bar dataKey="rate" radius={[0, 4, 4, 0]} barSize={14}>
                    {d.byClass.map((c: any) => {
                      const r = c.marked ? pct(c.present, c.marked)! : 0;
                      return <Cell key={c.id} fill={!c.marked ? '#e2e8f0' : r >= 90 ? '#10b981' : r >= 85 ? '#f59e0b' : '#ef4444'} />;
                    })}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Absent today" subtitle={`${d.students.absent} ${d.students.absent === 1 ? t.learner : t.learners} marked absent`} action={<Link to="/app/attendance" className="text-xs font-medium text-brand">Attendance →</Link>}>
          {d.absentToday.length === 0 ? (
            <EmptyState title="No absences recorded yet" description={`Absences appear as ${t.register}s come in.`} />
          ) : (
            <ul className="divide-y divide-surface-line">
              {d.absentToday.map((s: any) => (
                <li key={s.id}>
                  <Link to={`/app/students/${s.id}`} className="flex items-center justify-between px-5 py-2.5 text-sm hover:bg-surface-sunken">
                    <span>
                      <span className="font-medium">{s.name}</span>
                      {s.note && <span className="block text-xs text-ink-soft">{s.note}</span>}
                    </span>
                    <span className="text-xs text-ink-soft">{s.class}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <FeeSummaryCard compact />
        <MyCalendarCard />

        <Card title="Announcements" action={<Link to="/app/announcements" className="text-xs font-medium text-brand">All →</Link>}>
          {d.announcements.length === 0 ? (
            <EmptyState title="No announcements yet" />
          ) : (
            <ul className="divide-y divide-surface-line">
              {d.announcements.map((a: any) => (
                <li key={a.id} className="px-5 py-3">
                  <p className="text-sm font-medium">{a.title}</p>
                  <p className="mt-0.5 line-clamp-2 text-xs text-ink-soft">{a.body}</p>
                  <p className="mt-1 text-xs text-ink-faint">{timeAgo(a.publishedAt)} · {a.audience.join(', ')}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

const sevIcon = { 3: <AlertOctagon className="h-4 w-4" />, 2: <AlertTriangle className="h-4 w-4" />, 1: <Info className="h-4 w-4" /> };
const sevTone = { 3: 'text-red-600 bg-red-50', 2: 'text-amber-600 bg-amber-50', 1: 'text-sky-600 bg-sky-50' };

function InsightCard({ insight: i, onChange }: { insight: Insight; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const { can } = useAuth();
  const setStatus = async (status: Insight['status']) => {
    setBusy(true);
    try {
      await api.post(`/insights/${i.key}/status`, { status });
      toast(status === 'resolved' ? 'Marked as resolved' : status === 'open' ? 'Reopened' : 'Acknowledged');
      onChange();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className={clsx('card flex flex-col p-4', i.status === 'resolved' && 'opacity-60')}>
      <div className="flex items-start gap-3">
        <span className={clsx('mt-0.5 rounded-lg p-1.5', sevTone[i.severity])}>{sevIcon[i.severity]}</span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold leading-snug">{say(i.title)}</h3>
          <p className="mt-1 text-sm text-ink-soft">{say(i.what)}</p>
        </div>
      </div>
      <p className="mt-3 text-sm"><span className="text-xs font-medium text-ink-faint">Next step · </span>{say(i.action)}</p>
      <div className="mt-2">
        <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 text-xs font-medium text-brand" aria-expanded={open}>
          Why{i.data.length > 0 && ` · ${i.data.length} records`} <ChevronDown className={clsx('h-3.5 w-3.5 transition', open && 'rotate-180')} />
        </button>
        {open && <p className="mt-2 text-sm text-ink-soft">{say(i.why)}</p>}
        {open && i.data.length > 0 && (
            <ul className="mt-2 divide-y divide-surface-line rounded-lg border border-surface-line text-xs">
              {i.data.map((row) => (
                <li key={row.label} className="flex items-center justify-between gap-3 px-3 py-1.5">
                  {row.href ? <Link to={row.href} className="font-medium hover:text-brand">{row.label}</Link> : <span className="font-medium">{row.label}</span>}
                  <span className="text-right text-ink-soft">{row.value}</span>
                </li>
              ))}
            </ul>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-surface-line pt-3 text-xs">
        <span className="text-ink-soft">Owner: <span className="font-medium text-ink">{say(i.responsible)}</span></span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={i.status === 'open' ? 'warn' : i.status === 'acknowledged' ? 'brand' : 'ok'}>{i.status}</Badge>
          {can('insights.manage') && i.status === 'open' && <Button size="sm" variant="secondary" loading={busy} onClick={() => setStatus('acknowledged')}>Acknowledge</Button>}
          {can('insights.manage') && i.status !== 'resolved' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStatus('resolved')}>Resolve</Button>}
          {can('insights.manage') && i.status === 'resolved' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStatus('open')}>Reopen</Button>}
        </div>
      </div>
    </article>
  );
}

/** Every insight, folded behind one line: the AI brief already shows today's top items. */
function AllInsights({ insights, onChange }: { insights: Insight[]; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const open_ = insights.filter((i) => i.status !== 'resolved').length;
  if (!insights.length) return null;
  return (
    <div>
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 text-sm font-medium text-ink-soft hover:text-ink" aria-expanded={open}>
        {open ? 'Hide insights' : `All insights (${open_} open)`} <ChevronDown className={clsx('h-4 w-4 transition', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {insights.map((i) => <InsightCard key={i.key} insight={i} onChange={onChange} />)}
        </div>
      )}
    </div>
  );
}

function MoreInsights({ insights, onChange }: { insights: Insight[]; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 text-sm font-medium text-ink-soft hover:text-ink">
        {open ? 'Hide' : 'Show'} {insights.length} more insight{insights.length > 1 ? 's' : ''} <ArrowUpRight className={clsx('h-3.5 w-3.5 transition', open && 'rotate-90')} />
      </button>
      {open && (
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {insights.map((i) => <InsightCard key={i.key} insight={i} onChange={onChange} />)}
        </div>
      )}
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-10 w-72" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-56" />)}</div>
      <Skeleton className="h-72" />
    </div>
  );
}
