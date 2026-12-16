import { say } from '../lib/say';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { DownloadSimple, Printer, ChartBar, UsersThree, Wallet, Student, Clock as ClockIcon, Lock as LockIcon } from '@phosphor-icons/react';
import { useApi } from '../lib/hooks';
import { useTerms } from '../lib/terms';
import { fmtDate, fmtMoney, fmtNum } from '../lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, Input, PageHeader, Select, Skeleton, Spinner, Stat } from '../components/ui';

type Fmt = 'text' | 'number' | 'percent' | 'money' | 'date';
interface ReportData {
  key: string;
  view: string;
  title: string;
  subtitle: string;
  summary: { label: string; value: number | string | null; format?: Fmt }[];
  chart: { type: 'bar' | 'line' | 'pie'; xKey: string; series: { key: string; label: string; stack?: string }[]; data: any[]; format?: Fmt } | null;
  table: { columns: { key: string; label: string; format?: Fmt }[]; rows: any[] };
  note?: string;
}
interface Catalogue {
  reports: { key: string; title: string; description: string; views: { key: string; label: string }[]; filters: string[]; allowed: boolean }[];
  classes: { id: string; name: string }[];
  periods: { id: string; name: string; year: string; isCurrent: boolean }[];
  defaults: { from: string; to: string; periodId: string | null };
}

const ICON: Record<string, any> = { attendance: UsersThree, punctuality: ClockIcon, fees: Wallet, academics: Student, enrolment: ChartBar };
const COLORS = ['#2563EB', '#16A34A', '#F59E0B', '#DC2626', '#7C3AED', '#0D9488'];

function fmt(v: any, f?: Fmt) {
  if (v === null || v === undefined || v === '') return '—';
  switch (f) {
    case 'money': return fmtMoney(Number(v));
    case 'percent': return `${v}%`;
    case 'number': return fmtNum(Number(v));
    case 'date': return fmtDate(String(v), { day: 'numeric', month: 'short', year: 'numeric' });
    default: return String(v);
  }
}
const axisFmt = (f?: Fmt) => (v: any) => (f === 'money' ? new Intl.NumberFormat('en-KE', { notation: 'compact' }).format(v) : f === 'percent' ? `${v}%` : String(v));
const isNum = (f?: Fmt) => f === 'number' || f === 'money' || f === 'percent';

export function ReportsPage() {
  const t = useTerms();
  const [params, setParams] = useSearchParams();
  const cat = useApi<Catalogue>('/reports');
  const reports = cat.data?.reports.filter((r) => r.allowed) ?? [];
  const key = params.get('r') && reports.some((r) => r.key === params.get('r')) ? params.get('r')! : reports[0]?.key;
  const def = reports.find((r) => r.key === key);
  const view = params.get('view') && def?.views.some((v) => v.key === params.get('view')) ? params.get('view')! : def?.views[0].key;
  const from = params.get('from') ?? cat.data?.defaults.from ?? '';
  const to = params.get('to') ?? cat.data?.defaults.to ?? '';
  const classId = params.get('classId') ?? '';
  const periodId = params.get('periodId') ?? cat.data?.defaults.periodId ?? '';
  const group = params.get('group') ?? 'week';
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) (v == null || v === '' ? next.delete(k) : next.set(k, v));
    setParams(next, { replace: true });
  };
  const qs = useMemo(() => {
    if (!def || !view) return null;
    const q = new URLSearchParams({ view });
    if (def.filters.includes('range')) (q.set('from', from), q.set('to', to));
    if (def.filters.includes('class') && classId) q.set('classId', classId);
    if (def.filters.includes('period') && periodId) q.set('periodId', periodId);
    if (def.filters.includes('group') && view === 'collections') q.set('group', group);
    return q.toString();
  }, [def, view, from, to, classId, periodId, group]);
  const rep = useApi<ReportData>(qs && key ? `/reports/${key}?${qs}` : null);

  if (cat.error) return <ErrorState error={cat.error} onRetry={cat.reload} />;
  if (!cat.data) return <Spinner />;
  if (!reports.length)
    return (
      <>
        <PageHeader eyebrow="Reports" title="Reports centre" />
        <Card><EmptyState icon={<LockIcon />} title="No reports available" description="Your role can open the reports centre but none of its data. Ask an administrator for access to attendance, staff, fees or academics." /></Card>
      </>
    );

  const r = rep.data;
  return (
    <div className="reports-page">
      <style>{`@media print { aside, nav, header[role="banner"], .no-print { display: none !important; } body { background: white !important; } .reports-page .card { box-shadow: none !important; break-inside: avoid; } }`}</style>
      <PageHeader
        eyebrow="Reports"
        title="Reports centre"
        description={`Attendance, staff punctuality, fees, academics and enrolment for your ${t.learners} and staff. Filter, chart, download or print.`}
        actions={
          <div className="no-print flex flex-wrap gap-2">
            <a href={qs ? `/api/reports/${key}?${qs}&format=csv` : undefined} className="inline-flex items-center gap-2 rounded-xl border border-surface-line bg-white px-3 py-1.5 text-sm font-medium text-ink transition duration-300 ease-out hover:bg-surface-sunken">
              <DownloadSimple className="h-4 w-4" /> Download CSV
            </a>
            <button onClick={() => window.print()} className="inline-flex items-center gap-2 rounded-xl border border-surface-line bg-white px-3 py-1.5 text-sm font-medium text-ink transition duration-300 ease-out hover:bg-surface-sunken">
              <Printer className="h-4 w-4" /> Print
            </button>
          </div>
        }
      />

      <div className="no-print mb-4 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Report">
        {reports.map((x) => {
          const Icon = ICON[x.key] ?? ChartBar;
          return (
            <button key={x.key} role="tab" aria-selected={x.key === key} onClick={() => set({ r: x.key, view: null })} className={clsx('flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold transition duration-300 ease-out', x.key === key ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line bg-white text-ink-soft hover:text-ink')}>
              <Icon className="h-4 w-4" /> {x.title}
            </button>
          );
        })}
      </div>

      {def && (
        <div className="no-print card mb-4 space-y-3 p-4">
          <div className="flex flex-wrap gap-1.5">
            {def.views.map((v) => (
              <button key={v.key} onClick={() => set({ view: v.key })} className={clsx('rounded-full px-3 py-1 text-xs font-semibold transition duration-300 ease-out', v.key === view ? 'bg-navy text-white' : 'bg-surface-sunken text-ink-soft hover:text-ink')}>
                {say(v.label)}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {def.filters.includes('range') && (
              <>
                <Field label="From"><Input type="date" value={from} max={to} onChange={(e) => set({ from: e.target.value })} /></Field>
                <Field label="To"><Input type="date" value={to} min={from} onChange={(e) => set({ to: e.target.value })} /></Field>
              </>
            )}
            {def.filters.includes('period') && (
              <Field label={t.Period}>
                <Select value={periodId} onChange={(e) => set({ periodId: e.target.value })}>
                  {cat.data.periods.map((p) => <option key={p.id} value={p.id}>{p.name} {p.year}{p.isCurrent ? ' (current)' : ''}</option>)}
                </Select>
              </Field>
            )}
            {def.filters.includes('class') && view !== 'collections' && (
              <Field label={t.Class}>
                <Select value={classId} onChange={(e) => set({ classId: e.target.value })}>
                  <option value="">All {t.classes}</option>
                  {cat.data.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            )}
            {def.filters.includes('group') && view === 'collections' && (
              <Field label="Group by">
                <Select value={group} onChange={(e) => set({ group: e.target.value })}>
                  <option value="week">Week</option>
                  <option value="month">Month</option>
                </Select>
              </Field>
            )}
          </div>
        </div>
      )}

      {rep.error ? (
        <ErrorState error={rep.error} onRetry={rep.reload} />
      ) : !r ? (
        <div className="space-y-4"><Skeleton className="h-24" /><Skeleton className="h-72" /></div>
      ) : (
        <div className={clsx('space-y-4 transition-opacity duration-300', rep.loading && 'opacity-60')}>
          <div>
            <h2 className="heading-6">{r.title}</h2>
            <p className="body-6 text-ink-soft">{r.subtitle}</p>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {r.summary.map((s) => <Stat key={s.label} label={say(s.label)} value={fmt(s.value, s.format)} />)}
          </div>
          {r.chart && r.chart.data.length > 0 && (
            <Card>
              <div className="h-72 p-3 sm:p-5">
                <ReportChart chart={r.chart} />
              </div>
            </Card>
          )}
          <Card title={`${r.table.rows.length} row${r.table.rows.length === 1 ? '' : 's'}`}>
            {r.table.rows.length === 0 ? (
              <EmptyState icon={<ChartBar />} title="No data for these filters" description={say('Try a wider date range or another class.')} />
            ) : (
              <div className="max-h-[640px] overflow-auto print:max-h-none print:overflow-visible">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 border-b border-surface-line bg-surface-sunken">
                    <tr>{r.table.columns.map((c) => <th key={c.key} className={clsx('th whitespace-nowrap', isNum(c.format) && 'text-right')}>{say(c.label)}</th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-surface-line">
                    {r.table.rows.map((row, i) => (
                      <tr key={i} className="hover:bg-surface-sunken/50">
                        {r.table.columns.map((c, j) => (
                          <td key={c.key} className={clsx('td whitespace-nowrap', isNum(c.format) && 'text-right tabular-nums', j === 0 && 'font-medium')}>{fmt(row[c.key], c.format)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          {r.note && <Alert tone="brand">{r.note}</Alert>}
        </div>
      )}
    </div>
  );
}

function ReportChart({ chart }: { chart: NonNullable<ReportData['chart']> }) {
  const tip = (v: any) => fmt(v, chart.format ?? 'number');
  const tick = { fontSize: 11, fill: '#64748B' };
  const xFmt = (v: any) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmtDate(v) : String(v).length > 14 ? String(v).slice(0, 13) + '…' : v);
  if (chart.type === 'pie')
    return (
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={chart.data} dataKey={chart.series[0].key} nameKey={chart.xKey} innerRadius="50%" outerRadius="80%" paddingAngle={2}>
            {chart.data.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
          </Pie>
          <Tooltip formatter={tip} />
          <Legend />
        </PieChart>
      </ResponsiveContainer>
    );
  if (chart.type === 'line')
    return (
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chart.data} margin={{ left: -10, right: 8 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#E4E9F1" vertical={false} />
          <XAxis dataKey={chart.xKey} tick={tick} tickFormatter={xFmt} minTickGap={16} />
          <YAxis tick={tick} tickFormatter={axisFmt(chart.format)} width={48} domain={chart.format === 'percent' ? [0, 100] : undefined} />
          <Tooltip formatter={tip} labelFormatter={xFmt} />
          {chart.series.map((s, i) => <Line key={s.key} type="monotone" dataKey={s.key} name={say(s.label)} stroke={COLORS[i % COLORS.length]} strokeWidth={2} dot={false} />)}
        </LineChart>
      </ResponsiveContainer>
    );
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={chart.data} margin={{ left: -10, right: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#E4E9F1" vertical={false} />
        <XAxis dataKey={chart.xKey} tick={tick} tickFormatter={xFmt} interval="preserveStartEnd" minTickGap={8} />
        <YAxis tick={tick} tickFormatter={axisFmt(chart.format)} width={48} domain={chart.format === 'percent' ? [0, 100] : undefined} />
        <Tooltip formatter={tip} labelFormatter={xFmt} cursor={{ fill: 'rgba(37,99,235,0.06)' }} />
        {chart.series.length > 1 && <Legend />}
        {chart.series.map((s, i) => <Bar key={s.key} dataKey={s.key} name={say(s.label)} stackId={s.stack} fill={COLORS[i % COLORS.length]} radius={s.stack ? 0 : [4, 4, 0, 0]} maxBarSize={48} />)}
      </BarChart>
    </ResponsiveContainer>
  );
}
