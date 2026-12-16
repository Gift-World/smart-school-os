import { useMemo, useState } from 'react';
import { clsx } from 'clsx';
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { TrendUp, TrendDown, Equals, ChartLineUp } from '@phosphor-icons/react';
import { ChevronDown } from '../components/icons';
import { Card, EmptyState, Skeleton } from '../components/ui';
import { useApi } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { useT, type Key } from '../lib/i18n';
import { fmtDate } from '../lib/format';

type Band = 'EE' | 'ME' | 'AE' | 'BE';
type Trend = 'up' | 'down' | 'steady' | null;
interface Progress {
  learner: { id: string; firstName: string };
  scale: { max: number; levels: { code: string; label: string; points: number; band: Band }[] };
  results: number;
  trend: Trend;
  every: 'week' | 'month';
  line: { date: string; value: number; classAvg?: number }[];
  subjects: { id: string; name: string; avgPoints: number; level: string; band: Band; trend: Trend; results: { id: string; date: string; title: string; value: number; level: string; score: number | null; maxScore: number | null }[] }[];
  terms: { id: string; name: string; isCurrent: boolean; results: number; attendance: number | null; avgPoints: number | null; level: string | null; band: Band | null }[];
}

const CHIP: Record<Band, string> = { EE: 'bg-growth-soft text-growth', ME: 'bg-sky-soft text-brand', AE: 'bg-amber-50 text-amber-700', BE: 'bg-red-50 text-red-700' };
const BAR: Record<Band, string> = { EE: 'bg-growth', ME: 'bg-brand', AE: 'bg-amber-500', BE: 'bg-red-500' };

function TrendMark({ trend, words }: { trend: Trend; words?: boolean }) {
  const t = useT();
  if (!trend) return null;
  const s = { up: { icon: <TrendUp weight="bold" />, cls: 'text-growth' }, down: { icon: <TrendDown weight="bold" />, cls: 'text-red-600' }, steady: { icon: <Equals weight="bold" />, cls: 'text-ink-soft' } }[trend];
  const label = t(`prog.${trend}` as Key);
  return <span className={clsx('caption-3 inline-flex items-center gap-1 whitespace-nowrap [&>svg]:h-4 [&>svg]:w-4', s.cls)} title={label}>{s.icon}{words ? label : <span className="sr-only">{label}</span>}</span>;
}

/** One small bar for each result, oldest to newest: the shape of a learning area at a glance. */
function Bars({ s, max }: { s: Progress['subjects'][number]; max: number }) {
  return (
    <span className="flex h-8 w-20 shrink-0 items-end justify-end gap-[3px]" aria-hidden>
      {s.results.slice(-10).map((r) => <span key={r.id} className={clsx('w-1.5 rounded-sm', BAR[s.band])} style={{ height: `${Math.max(12, (100 * r.value) / max)}%` }} />)}
    </span>
  );
}

/** How a learner has done over time. Used on the staff profile, the parent page and the learner's own page. */
export default function LearnerProgress({ studentId }: { studentId: string }) {
  const { me } = useAuth();
  const t = useT();
  const { data, error } = useApi<Progress>(`/assessments/progress/${studentId}`, { live: true });
  const [subject, setSubject] = useState<string | null>(null);
  const self = me?.activeRole?.dashboard === 'student';
  const chosen = data?.subjects.find((s) => s.id === subject) ?? null;
  const points = useMemo(() => {
    if (!data) return [];
    return (chosen ? chosen.results.map((r) => ({ date: r.date, value: r.value, title: r.title })) : data.line).map((p, i) => ({ ...p, key: `${i}`, label: fmtDate(p.date, !chosen && data.every === 'month' ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' }) }));
  }, [data, chosen]);

  if (error) return null; // not in the plan, or not this person's to see: the rest of the page still works
  if (!data) return <Skeleton className="h-72" />;
  const title = self ? t('prog.mine') : t('prog.title', { name: data.learner.firstName });
  if (!data.results) return <Card title={title}><EmptyState icon={<ChartLineUp />} title={t('prog.none')} description={t('prog.noneBody')} /></Card>;

  // One tick per band, at its lowest level, so the side of the chart reads in school words.
  const ticks = (['BE', 'AE', 'ME', 'EE'] as Band[]).map((b) => Math.min(...data.scale.levels.filter((l) => l.band === b).map((l) => l.points))).filter(Number.isFinite);
  const bandAt = (v: number) => data.scale.levels.find((l) => l.points === Math.max(1, Math.min(data.scale.max, Math.round(v))));
  const best = data.subjects[0];
  const low = data.subjects.at(-1)!;
  const terms = data.terms.filter((x) => x.results);
  const hasClass = !chosen && data.line.some((p) => p.classAvg != null);

  return (
    <Card title={title} subtitle={t('prog.sub', { count: data.results })} action={<TrendMark trend={chosen ? chosen.trend : data.trend} words />}>
      <div className="flex gap-2 overflow-x-auto px-5 pt-4" role="tablist" aria-label={t('prog.pick')}>
        {[{ id: null as string | null, name: t('prog.overall') }, ...data.subjects].map((s) => (
          <button key={s.id ?? 'all'} role="tab" aria-selected={subject === s.id} onClick={() => setSubject(s.id)} className={clsx('caption-3 h-9 shrink-0 rounded-full px-3.5 transition duration-300 ease-out', subject === s.id ? 'bg-brand text-white' : 'bg-surface-sunken text-ink-soft hover:text-ink')}>{s.name}</button>
        ))}
      </div>
      {points.length > 1 ? (
        <div className="h-56 px-2 pt-4">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={points} margin={{ left: -16, right: 16, top: 8 }}>
              <defs><linearGradient id="prog" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="rgb(var(--brand))" stopOpacity={0.22} /><stop offset="100%" stopColor="rgb(var(--brand))" stopOpacity={0} /></linearGradient></defs>
              <CartesianGrid stroke="#eef2f7" vertical={false} />
              <XAxis dataKey="key" tickFormatter={(k) => points[Number(k)]?.label ?? ''} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} minTickGap={22} />
              <YAxis domain={[0, data.scale.max]} ticks={ticks} tickFormatter={(v) => bandAt(v)?.band ?? ''} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} />
              <Tooltip
                content={({ active, payload }) => {
                  const p = active ? (payload?.[0]?.payload as any) : null;
                  return p ? (
                    <div className="max-w-[15rem] rounded-xl border border-surface-line bg-white px-3 py-2 shadow-card">
                      <p className="caption-3">{p.title ?? p.label}</p>
                      <p className="caption-5 text-ink-soft">{p.title ? `${p.label} · ` : ''}{bandAt(p.value)?.label}</p>
                      {p.classAvg != null && <p className="caption-5 text-ink-soft">{t('prog.classAvg')}: {bandAt(p.classAvg)?.label}</p>}
                    </div>
                  ) : null;
                }}
              />
              {hasClass && <Line type="monotone" dataKey="classAvg" stroke="#94A3B8" strokeWidth={1.5} strokeDasharray="4 4" dot={false} connectNulls />}
              <Area type="monotone" dataKey="value" stroke="rgb(var(--brand))" strokeWidth={2.5} fill="url(#prog)" dot={{ r: 3.5, fill: 'rgb(var(--brand))', strokeWidth: 0 }} activeDot={{ r: 6 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      ) : <p className="body-6 px-5 py-5 text-ink-soft">{t('prog.oneOnly')}</p>}
      {hasClass && <p className="caption-5 flex gap-4 px-5 pb-1 text-ink-soft"><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-brand" /> {data.learner.firstName}</span><span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-slate-400" /> {t('prog.classAvg')}</span></p>}

      {!chosen && best && low.id !== best.id && best.avgPoints > low.avgPoints && (
        <div className="grid grid-cols-2 gap-3 px-5 pt-3">
          <div className="rounded-xl bg-growth-soft p-3"><p className="caption-5 text-ink-soft">{t('prog.strongest')}</p><p className="body-4 mt-0.5">{best.name}</p></div>
          <div className="rounded-xl bg-amber-50 p-3"><p className="caption-5 text-ink-soft">{t('prog.help')}</p><p className="body-4 mt-0.5">{low.name}</p></div>
        </div>
      )}

      {terms.length > 1 && !chosen && (
        <div className="px-5 pt-4">
          <p className="caption-3 mb-2 text-ink-soft">{t('prog.byTerm')}</p>
          <ul className="space-y-2.5">
            {terms.map((x) => (
              <li key={x.id} className="flex items-center gap-3">
                <span className="caption-4 w-28 shrink-0 truncate">{x.name}</span>
                <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-navy/5"><span className={clsx('block h-full rounded-full', BAR[x.band!])} style={{ width: `${(100 * x.avgPoints!) / data.scale.max}%` }} /></span>
                <span className={clsx('caption-3 w-12 shrink-0 rounded-lg py-0.5 text-center', CHIP[x.band!])}>{x.level}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="mt-4 divide-y divide-surface-line border-t border-surface-line">
        {(chosen ? [chosen] : data.subjects).map((s) => (
          <li key={s.id}>
            <button onClick={() => setSubject(chosen ? null : s.id)} aria-expanded={!!chosen} className="flex min-h-[3.5rem] w-full items-center gap-3 px-5 py-2.5 text-left hover:bg-surface-sunken">
              <span className="min-w-0 flex-1"><span className="body-5 block font-semibold leading-snug">{s.name}</span><TrendMark trend={s.trend} words /></span>
              <Bars s={s} max={data.scale.max} />
              <span className={clsx('caption-3 w-12 shrink-0 rounded-lg py-1 text-center', CHIP[s.band])}>{s.level}</span>
              <ChevronDown className={clsx('h-4 w-4 shrink-0 text-ink-faint transition-transform', chosen && 'rotate-180')} />
            </button>
            {chosen && (
              <ul className="divide-y divide-surface-line border-t border-surface-line bg-surface-sunken/60">
                {[...s.results].reverse().map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-2.5"><span className="min-w-0"><span className="body-6 block">{r.title}</span><span className="caption-5 text-ink-soft">{fmtDate(r.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span></span><span className="caption-3 shrink-0 text-right">{r.level}{r.score != null && r.maxScore != null && <span className="block font-normal text-ink-soft">{r.score}/{r.maxScore}</span>}</span></li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
