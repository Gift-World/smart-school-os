import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  ArrowLeft, Bank, CalendarBlank, Calculator, CaretRight, CheckCircle, DownloadSimple, FileText, IdentificationCard, Money, Plus, Printer,
  Receipt, ShieldWarning, Trash, UsersThree, Warning, ArrowCounterClockwise, Seal,
} from '@phosphor-icons/react';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney } from '../lib/format';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Spinner, Stat, Toggle, useToast, type Tone } from '../components/ui';

// ═════════════ Shared bits
const m2 = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' }, review: { label: 'In review', tone: 'warn' }, approved: { label: 'Approved', tone: 'brand' }, paid: { label: 'Paid', tone: 'ok' },
};
const STEPS = ['draft', 'review', 'approved', 'paid'];
const METHOD: Record<string, string> = { bank: 'Bank', mpesa: 'M-Pesa', cash: 'Cash', cheque: 'Cheque' };
const CONTRACTS: [string, string][] = [['permanent', 'Permanent (school-paid)'], ['contract', 'Contract'], ['bom', 'BOM'], ['casual', 'Casual'], ['intern', 'Intern'], ['tsc', 'TSC (paid by TSC)']];

const PRINT_CSS = `
@media print {
  @page { size: A4; margin: 12mm; }
  body * { visibility: hidden !important; }
  #payslip, #payslip * { visibility: visible !important; }
  #payslip { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none !important; border: 0 !important; }
  #payslip .no-print { display: none !important; }
  #payslip * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

function StatusSteps({ status }: { status: string }) {
  const at = STEPS.indexOf(status);
  return (
    <ol className="flex items-center gap-1.5" aria-label={`Status: ${STATUS[status]?.label}`}>
      {STEPS.map((s, i) => (
        <li key={s} className="flex min-w-0 flex-1 flex-col gap-1">
          <span className={clsx('h-1.5 rounded-full transition-colors duration-300', i <= at ? (status === 'paid' ? 'bg-ok' : 'bg-brand') : 'bg-navy/10')} />
          <span className={clsx('caption-5 truncate', i === at ? 'font-semibold text-ink' : 'text-ink-faint')}>{STATUS[s].label}</span>
        </li>
      ))}
    </ol>
  );
}

function RatesNotice({ text, effectiveFrom, onOpen }: { text: string; effectiveFrom?: string | null; onOpen?: () => void }) {
  return (
    <div className="mb-5 flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
      <ShieldWarning className="mt-0.5 h-5 w-5 shrink-0" weight="duotone" />
      <div className="min-w-0 flex-1">
        <p className="title-4 font-semibold">Verify current KRA, NSSF and SHA rates</p>
        <p className="caption-3 mt-1">{text}{effectiveFrom ? ` Rates in use since ${fmtDate(effectiveFrom, { day: 'numeric', month: 'short', year: 'numeric' })}.` : ' Using built-in defaults.'}</p>
      </div>
      {onOpen && <Button size="sm" variant="secondary" className="shrink-0" onClick={onOpen}>Review rates</Button>}
    </div>
  );
}

function Tabs({ value, onChange, items }: { value: string; onChange: (v: string) => void; items: [string, string, number?][] }) {
  return (
    <div className="-mx-4 mb-5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <div className="inline-flex gap-1 rounded-2xl bg-navy/5 p-1" role="tablist">
        {items.map(([k, label, count]) => (
          <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)}
            className={clsx('whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium transition duration-300 ease-out', value === k ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>
            {label}{count ? <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 text-xs text-amber-800">{count}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

function Row({ label, value, strong, tone }: { label: ReactNode; value: ReactNode; strong?: boolean; tone?: 'bad' | 'ok' }) {
  return (
    <div className={clsx('flex items-baseline justify-between gap-3 py-1.5', strong && 'font-semibold')}>
      <span className="min-w-0 text-ink-soft">{label}</span>
      <span className={clsx('money shrink-0 text-right', tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok')}>{value}</span>
    </div>
  );
}

// ═════════════ Payslip (printable)
export function PayslipView({ id, onClose }: { id: string; onClose?: () => void }) {
  const { data: s, error, loading, reload } = useApi<any>(`/payroll/payslips/${id}`);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !s) return <Spinner label="Loading payslip" />;
  const allowances: { label: string; amount: number }[] = s.allowances ?? [];
  const other: { label: string; amount: number }[] = s.otherDeductions ?? [];
  return (
    <div id="payslip" className="card overflow-hidden">
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-start justify-between gap-3 bg-navy px-5 py-5 text-white">
        <div className="min-w-0">
          <p className="eyebrow text-sky">Payslip · {s.periodLabel}</p>
          <h2 className="title-1 mt-1 font-semibold">{s.institution?.name}</h2>
          {s.institution?.motto && <p className="caption-4 text-white/70">{s.institution.motto}</p>}
        </div>
        <div className="shrink-0 text-right">
          <p className="caption-4 text-white/70">Net pay</p>
          <p className="money text-2xl font-semibold">KES {m2(s.net)}</p>
          {s.runStatus && <Badge tone={STATUS[s.runStatus]?.tone} className="mt-1">{STATUS[s.runStatus]?.label}</Badge>}
        </div>
      </div>
      <div className="grid gap-x-6 gap-y-2 border-b border-surface-line px-5 py-4 text-sm sm:grid-cols-2">
        <div className="min-w-0"><p className="caption-5 text-ink-faint">Employee</p><p className="font-semibold">{s.staffName}</p><p className="caption-4 text-ink-soft">{s.staffNo} · {s.jobTitle}</p></div>
        <div className="grid min-w-0 grid-cols-2 gap-2">
          <div><p className="caption-5 text-ink-faint">KRA PIN</p><p className="font-medium">{s.kraPin ?? '—'}</p></div>
          <div><p className="caption-5 text-ink-faint">NSSF no.</p><p className="font-medium">{s.nssfNo ?? '—'}</p></div>
          <div><p className="caption-5 text-ink-faint">SHA no.</p><p className="font-medium">{s.shaNo ?? '—'}</p></div>
          <div><p className="caption-5 text-ink-faint">Paid by</p><p className="font-medium">{METHOD[s.payMethod]}{s.accountLast4 ? ` ····${s.accountLast4}` : ''}</p></div>
        </div>
      </div>
      <div className="grid gap-6 px-5 py-4 text-sm sm:grid-cols-2">
        <div>
          <p className="eyebrow mb-1 text-ink-faint">Earnings</p>
          <Row label="Basic salary" value={m2(s.basic)} />
          {allowances.map((a, i) => <Row key={i} label={a.label} value={m2(a.amount)} />)}
          <div className="mt-1 border-t border-surface-line pt-1"><Row label="Gross pay" value={m2(s.gross)} strong /></div>
          <p className="eyebrow mb-1 mt-4 text-ink-faint">Tax computation</p>
          <Row label="Taxable pay" value={m2(s.taxable)} />
          <Row label="Tax on taxable pay" value={m2(s.taxBeforeRelief)} />
          <Row label="Less personal relief" value={`(${m2(s.personalRelief)})`} />
        </div>
        <div>
          <p className="eyebrow mb-1 text-ink-faint">Deductions</p>
          <Row label="PAYE" value={m2(s.paye)} />
          <Row label="NSSF" value={m2(s.nssf)} />
          <Row label="SHIF (SHA)" value={m2(s.shif)} />
          <Row label="Housing levy" value={m2(s.housingLevy)} />
          {other.map((d, i) => <Row key={i} label={d.label} value={m2(d.amount)} />)}
          <div className="mt-1 border-t border-surface-line pt-1"><Row label="Total deductions" value={m2(s.totalDeductions)} strong /></div>
          <div className="mt-3 rounded-xl bg-growth-soft px-3 py-2"><Row label={<span className="font-semibold text-growth">Net pay</span>} value={<span className="text-growth">KES {m2(s.net)}</span>} strong /></div>
          <p className="caption-5 mt-3 text-ink-faint">Employer also paid NSSF {m2(s.employerNssf)}, housing levy {m2(s.employerHousingLevy)}{s.nita ? `, NITA ${m2(s.nita)}` : ''}.</p>
        </div>
      </div>
      <div className="no-print flex flex-wrap justify-end gap-2 border-t border-surface-line px-5 py-3">
        {onClose && <Button variant="ghost" onClick={onClose}>Close</Button>}
        <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print or save PDF</Button>
      </div>
    </div>
  );
}

// ═════════════ Staff self-service
interface Mine { staffId: string | null; onPayroll: boolean; contractLabel?: string | null; payMethod?: string | null; accountLast4?: string | null; bankName?: string | null; payslips: { id: string; period: string; label: string; status: string; gross: number; net: number; paye: number; totalDeductions: number }[] }

/** Latest payslip summary for staff on the school payroll; renders nothing otherwise. */
export function MyPayslipsCard() {
  const { data } = useApi<Mine>('/payroll/mine');
  if (!data || !data.payslips.length) return null;
  const p = data.payslips[0];
  return (
    <Card title={<span className="flex items-center gap-2"><Receipt className="h-5 w-5 text-brand" weight="duotone" /> My payslip</span>} subtitle={p.label}
      action={<Link to={`/app/payroll?slip=${p.id}`} className="shrink-0 text-sm font-medium text-brand hover:underline">Open</Link>}>
      <div className="p-5">
        <p className="caption-4 text-ink-soft">Net pay</p>
        <p className="money text-3xl font-semibold tracking-tight">{fmtMoney(p.net)}</p>
        <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
          <div className="min-w-0"><p className="caption-5 text-ink-faint">Gross</p><p className="money font-medium">{fmtMoney(p.gross)}</p></div>
          <div className="min-w-0"><p className="caption-5 text-ink-faint">Deductions</p><p className="money font-medium">{fmtMoney(p.totalDeductions)}</p></div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link to={`/app/payroll?slip=${p.id}`}><Button size="sm" variant="secondary"><DownloadSimple className="h-4 w-4" /> Download payslip</Button></Link>
          {data.payslips.length > 1 && <Link to="/app/payroll"><Button size="sm" variant="ghost">All payslips</Button></Link>}
        </div>
      </div>
    </Card>
  );
}

function MyPayroll() {
  const [params, setParams] = useSearchParams();
  const slip = params.get('slip');
  const { data, error, loading, reload } = useApi<Mine>('/payroll/mine');
  const series = useMemo(() => [...(data?.payslips ?? [])].reverse().slice(-12), [data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Skeleton className="h-64" />;
  if (slip)
    return (
      <div>
        <button onClick={() => setParams({})} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> My payslips</button>
        <PayslipView id={slip} />
      </div>
    );
  const max = Math.max(1, ...series.map((s) => s.gross));
  return (
    <div>
      <PageHeader eyebrow="HR & payroll" title="My payslips" description="Your monthly payslips from the school payroll. Print or save any month as a PDF." />
      {!data.staffId ? (
        <EmptyState icon={<IdentificationCard className="h-6 w-6" />} title="Your account is not linked to a staff record" description="Ask the HR office to link your account." />
      ) : !data.payslips.length ? (
        <EmptyState icon={<Receipt className="h-6 w-6" />} title="No payslips yet" description={data.contractLabel?.startsWith('TSC') ? 'You are paid by TSC. Your payslips are on the TSC payslip portal.' : 'Payslips appear here once a payroll that includes you is approved.'} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
          <Card title="Payslip history">
            <ul className="divide-y divide-surface-line">
              {data.payslips.map((p) => (
                <li key={p.id}>
                  <button onClick={() => setParams({ slip: p.id })} className="flex w-full items-center gap-3 px-5 py-3 text-left transition duration-300 ease-out hover:bg-surface-sunken">
                    <span className="rounded-xl bg-brand-soft p-2 text-brand"><Receipt className="h-5 w-5" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{p.label}</span>
                      <span className="caption-4 money text-ink-soft">Gross {fmtMoney(p.gross)} · PAYE {fmtMoney(p.paye)}</span>
                    </span>
                    <span className="money shrink-0 text-right font-semibold">{fmtMoney(p.net)}</span>
                    <CaretRight className="h-4 w-4 shrink-0 text-ink-faint" />
                  </button>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Net pay by month">
            <div className="flex h-40 items-end gap-2 p-5" aria-label="Net and gross pay by month">
              {series.map((s) => (
                <div key={s.id} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`${s.label}: net ${fmtMoney(s.net)}`}>
                  <div className="relative w-full max-w-[28px] rounded-t-md bg-brand/15" style={{ height: `${(100 * s.gross) / max}%` }}>
                    <div className="absolute bottom-0 w-full rounded-t-md bg-brand" style={{ height: `${(100 * s.net) / s.gross}%` }} />
                  </div>
                  <span className="caption-5 text-ink-faint">{s.label.slice(0, 3)}</span>
                </div>
              ))}
            </div>
            <p className="caption-5 px-5 pb-4 text-ink-soft">Dark: net pay. Light: deductions and taxes.</p>
          </Card>
        </div>
      )}
    </div>
  );
}

// ═════════════ Manager: runs
function RunsTab({ ov, reload, openRun }: { ov: any; reload: () => void; openRun: (id: string) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [period, setPeriod] = useState(ov.suggestedPeriod);
  const latest = ov.runs[0];
  const exists = ov.runs.some((r: any) => r.period === period);
  const create = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ id: string }>('/payroll/runs', { period });
      toast('Draft payroll prepared');
      reload();
      openRun(r.id);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const trend = [...ov.runs].reverse().slice(-6);
  const max = Math.max(1, ...trend.map((r: any) => r.cost));
  return (
    <div className="space-y-5">
      <div className="card flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
        <Field label="Prepare payroll for" className="sm:w-56"><Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
        <Button onClick={create} loading={busy} disabled={exists || !period}><Plus className="h-4 w-4" /> {exists ? 'Already prepared' : 'Prepare draft'}</Button>
        <p className="caption-4 text-ink-soft sm:ml-auto sm:max-w-xs">Pulls everyone marked as on the school payroll, with their allowances, deductions and this month’s statutory rates.</p>
      </div>
      {latest && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label={`Net pay · ${latest.label}`} value={fmtMoney(latest.net)} icon={<Money />} />
          <Stat label="Gross pay" value={fmtMoney(latest.gross)} sub={`${latest.headcount} staff`} />
          <Stat label="PAYE to KRA" value={fmtMoney(latest.paye)} />
          <Stat label="Total cost to school" value={fmtMoney(latest.cost)} sub={`incl. ${fmtMoney(latest.employerCost)} employer`} />
        </div>
      )}
      <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
        <Card title="Payroll runs">
          {!ov.runs.length ? (
            <EmptyState icon={<Receipt className="h-6 w-6" />} title="No payroll yet" description="Add pay records in People, then prepare your first draft." />
          ) : (
            <ul className="divide-y divide-surface-line">
              {ov.runs.map((r: any) => (
                <li key={r.id}>
                  <button onClick={() => openRun(r.id)} className="flex w-full items-center gap-3 px-5 py-3.5 text-left transition duration-300 ease-out hover:bg-surface-sunken">
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2"><span className="font-semibold">{r.label}</span><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge></span>
                      <span className="caption-4 mt-0.5 block text-ink-soft">{r.headcount} staff{r.approvedBy ? ` · approved by ${r.approvedBy}` : r.submittedBy ? ` · submitted by ${r.submittedBy}` : ''}</span>
                    </span>
                    <span className="shrink-0 text-right"><span className="money block font-semibold">{fmtMoney(r.net)}</span><span className="caption-5 text-ink-faint">net</span></span>
                    <CaretRight className="h-4 w-4 shrink-0 text-ink-faint" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="What does payroll cost each month?">
          <div className="space-y-3 p-5">
            {trend.map((r: any) => (
              <div key={r.id}>
                <div className="flex items-baseline justify-between gap-2 text-sm"><span className="min-w-0 truncate">{r.label}</span><span className="money shrink-0 font-medium">{fmtMoney(r.cost)}</span></div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-navy/5"><div className="h-full rounded-full bg-brand" style={{ width: `${(100 * r.cost) / max}%` }} /></div>
              </div>
            ))}
            {!trend.length && <p className="caption-4 text-ink-soft">Appears after your first run.</p>}
          </div>
        </Card>
      </div>
    </div>
  );
}

function RunDetail({ id, back }: { id: string; back: () => void }) {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<any>(`/payroll/runs/${id}`);
  const [slip, setSlip] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'flagged'>('all');
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Skeleton className="h-96" />;
  const { run, previous, lines, left } = data;
  const act = async (a: string, msg: string) => {
    if (a === 'discard' && !confirm('Discard this draft payroll?')) return;
    setBusy(a);
    try {
      await api.post(`/payroll/runs/${id}/${a}`, {});
      toast(msg);
      if (a === 'discard') back();
      else reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const flagged = lines.filter((l: any) => l.flag || l.warnings?.length);
  const shown = filter === 'flagged' ? flagged : lines;
  const diff = previous ? run.net - previous.net : null;
  return (
    <div className="space-y-5">
      <button onClick={back} className="inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> All payroll runs</button>
      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="eyebrow text-brand">Payroll</p>
            <h2 className="heading-6 mt-1">{run.label}</h2>
            <p className="caption-4 mt-1 text-ink-soft">Prepared by {run.preparedBy ?? '—'}{run.submittedBy ? ` · submitted by ${run.submittedBy}` : ''}{run.approvedBy ? ` · approved by ${run.approvedBy}` : ''}</p>
          </div>
          <Badge tone={STATUS[run.status].tone}>{STATUS[run.status].label}</Badge>
        </div>
        <div className="mt-4"><StatusSteps status={run.status} /></div>
        {run.note && run.status === 'draft' && <div className="mt-4"><Alert tone="warn" title="Returned for changes">{run.note}</Alert></div>}
        <div className="mt-4 flex flex-wrap gap-2">
          {run.status === 'draft' && <>
            <Button onClick={() => act('submit', 'Submitted for review')} loading={busy === 'submit'}><Seal className="h-4 w-4" /> Submit for review</Button>
            <Button variant="secondary" onClick={() => act('recalculate', 'Recalculated with the latest pay records')} loading={busy === 'recalculate'}><ArrowCounterClockwise className="h-4 w-4" /> Recalculate</Button>
            <Button variant="ghost" onClick={() => act('discard', 'Draft discarded')} loading={busy === 'discard'}><Trash className="h-4 w-4" /> Discard</Button>
          </>}
          {run.status === 'review' && <>
            {data.canApprove ? (
              <Button onClick={() => act('approve', 'Approved. The salary expense has been posted to finance.')} loading={busy === 'approve'}><CheckCircle className="h-4 w-4" /> Approve payroll</Button>
            ) : (
              <p className="caption-3 flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-amber-800"><UsersThree className="h-4 w-4 shrink-0" /> A second person with payroll access must approve what you submitted.</p>
            )}
            <Button variant="secondary" onClick={() => { const note = prompt('What needs to change?') ?? ''; api.post(`/payroll/runs/${id}/return`, { note }).then(() => { toast('Returned to draft'); reload(); }).catch((e) => toast(e.message, 'bad')); }}>Return to draft</Button>
          </>}
          {run.status === 'approved' && <Button onClick={() => act('mark-paid', 'Marked as paid')} loading={busy === 'mark-paid'}><CheckCircle className="h-4 w-4" /> Mark as paid</Button>}
          {run.status !== 'draft' && <>
            <a href={`/api/payroll/runs/${id}/payment-schedule.csv`}><Button variant="secondary"><DownloadSimple className="h-4 w-4" /> Payment schedule</Button></a>
            <a href={`/api/payroll/runs/${id}/bank-transfers.csv`} title="Staff paid by bank, with bank, branch, masked account and net pay. Enter full account numbers in your bank's portal."><Button variant="secondary"><DownloadSimple className="h-4 w-4" /> Bank transfer list</Button></a>
            <a href={`/api/payroll/runs/${id}/statutory.csv`}><Button variant="secondary"><FileText className="h-4 w-4" /> Statutory returns</Button></a>
          </>}
        </div>
        {run.expenseId && <p className="caption-4 mt-3 flex items-center gap-1.5 text-ok"><CheckCircle className="h-4 w-4" weight="fill" /> Posted to finance as one “Salaries & wages” expense of <span className="money">{fmtMoney(run.cost)}</span>.</p>}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Net pay" value={fmtMoney(run.net)} sub={diff === null ? 'First run' : <span className={clsx('money', diff > 0 ? 'text-warn' : 'text-ok')}>{diff >= 0 ? '+' : '−'}{fmtMoney(Math.abs(diff))} vs {previous.label}</span>} />
        <Stat label="Gross pay" value={fmtMoney(run.gross)} sub={`${run.headcount} staff`} />
        <Stat label="PAYE" value={fmtMoney(run.paye)} sub={<span className="money">NSSF {fmtMoney(run.nssf)}</span>} />
        <Stat label="Cost to school" value={fmtMoney(run.cost)} sub={<span className="money">SHIF {fmtMoney(run.shif)} · levy {fmtMoney(run.housingLevy)}</span>} />
      </div>

      <Card title="Review each payslip" subtitle={previous ? `Changes of 5% or more against ${previous.label} are highlighted.` : 'No earlier month to compare with.'}
        action={<div className="flex shrink-0 gap-1 rounded-xl bg-navy/5 p-1 text-xs">
          {(['all', 'flagged'] as const).map((f) => <button key={f} onClick={() => setFilter(f)} className={clsx('rounded-lg px-2.5 py-1 font-medium', filter === f ? 'bg-white shadow-card' : 'text-ink-soft')}>{f === 'all' ? `All ${lines.length}` : `Check ${flagged.length}`}</button>)}
        </div>}>
        <ul className="divide-y divide-surface-line">
          {shown.map((l: any) => (
            <li key={l.id}>
              <button onClick={() => setSlip(l.id)} className={clsx('flex w-full items-center gap-3 px-5 py-3 text-left transition duration-300 ease-out hover:bg-surface-sunken', (l.flag === 'changed' || l.warnings?.length) && 'bg-amber-50/60')}>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-medium">{l.staffName}</span>
                    {l.flag === 'new' && <Badge tone="brand">New this month</Badge>}
                    {l.flag === 'changed' && <Badge tone="warn"><span className="money">{l.change > 0 ? '+' : '−'}{fmtMoney(Math.abs(l.change))}</span> gross</Badge>}
                    {l.warnings?.map((w: string) => <Badge key={w} tone="bad">{w}</Badge>)}
                  </span>
                  <span className="caption-4 money block text-ink-soft">{l.jobTitle} · gross {fmtMoney(l.gross)} · PAYE {fmtMoney(l.paye)}</span>
                </span>
                <span className="shrink-0 text-right"><span className="money block font-semibold">{fmtMoney(l.net)}</span><span className="caption-5 text-ink-faint">{METHOD[l.payMethod]}</span></span>
              </button>
            </li>
          ))}
          {!shown.length && <li className="p-5 text-sm text-ink-soft">Nothing unusual this month.</li>}
        </ul>
        {left.length > 0 && (
          <div className="border-t border-surface-line px-5 py-3">
            <p className="caption-3 font-semibold text-ink-soft">Paid last month, not on this payroll</p>
            {left.map((x: any) => <p key={x.staffId} className="caption-4 mt-1 flex justify-between gap-2"><span className="min-w-0 truncate">{x.staffName}</span><span className="money shrink-0">{fmtMoney(x.prevNet)} net</span></p>)}
          </div>
        )}
      </Card>
      <Modal open={!!slip} onClose={() => setSlip(null)} title="Payslip" wide>{slip && <PayslipView id={slip} />}</Modal>
    </div>
  );
}

// ═════════════ Manager: people (employment & pay records)
function StaffEditor({ s, onClose, onSaved }: { s: any; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    onPayroll: s.onPayroll ?? s.contractType !== 'tsc', contractType: s.contractType ?? (s.tscNo ? 'tsc' : s.employmentType === 'bom' ? 'bom' : s.employmentType === 'contract' ? 'contract' : 'permanent'),
    basic: s.basic ?? 0, payMethod: s.payMethod ?? 'bank', bankName: s.bankName ?? '', bankBranch: s.bankBranch ?? '', account: '', kraPin: s.kraPin ?? '', nssfNo: s.nssfNo ?? '', shaNo: s.shaNo ?? '',
    contractStart: s.contractStart ?? '', contractEnd: s.contractEnd ?? '', probationEnd: s.probationEnd ?? '',
    nextOfKinName: s.nextOfKinName ?? '', nextOfKinPhone: s.nextOfKinPhone ?? '', nextOfKinRelationship: s.nextOfKinRelationship ?? '',
    documents: (s.documents ?? []) as { label: string; url: string | null; done: boolean }[],
    items: (s.items ?? []).map((i: any) => ({ kind: i.kind, label: i.label, amount: i.amount, endsPeriod: i.endsPeriod ?? '' })) as { kind: string; label: string; amount: number; endsPeriod: string }[],
  }));
  const [err, setErr] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const tsc = f.contractType === 'tsc';
  useEffect(() => {
    if (tsc || !f.basic) return setPreview(null);
    const t = setTimeout(() => {
      api.post('/payroll/calculate', { basic: Number(f.basic), allowances: f.items.filter((i) => i.kind === 'allowance' && i.amount > 0), deductions: f.items.filter((i) => i.kind === 'deduction' && i.amount > 0) }).then(setPreview).catch(() => setPreview(null));
    }, 300);
    return () => clearTimeout(t);
  }, [f.basic, f.items, tsc]);
  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      await api.put(`/payroll/staff/${s.id}`, { ...f, basic: Number(f.basic), account: f.account || undefined, items: f.items.filter((i) => i.label && i.amount > 0).map((i) => ({ ...i, amount: Number(i.amount) })) });
      toast('Pay record saved');
      onSaved();
    } catch (e) {
      setErr(e);
      if (!fieldError(e, 'kraPin') && !fieldError(e, 'account')) toast((e as Error).message, 'bad');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <span className="rounded-xl bg-brand-soft p-2.5 text-brand"><IdentificationCard className="h-5 w-5" /></span>
        <div className="min-w-0"><p className="font-semibold">{s.name}</p><p className="caption-4 text-ink-soft">{s.staffNo} · {s.jobTitle}{s.tscNo ? ` · TSC ${s.tscNo}` : ''}</p></div>
      </div>
      <section className="space-y-3">
        <p className="eyebrow text-ink-faint">Employment</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Contract type"><Select value={f.contractType} onChange={(e) => { set('contractType', e.target.value); if (e.target.value === 'tsc') set('onPayroll', false); }}>{CONTRACTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Basic salary (KES a month)"><Input type="number" min={0} inputMode="numeric" value={f.basic} disabled={tsc} onChange={(e) => set('basic', e.target.value)} /></Field>
          <Field label="Contract start"><Input type="date" value={f.contractStart} onChange={(e) => set('contractStart', e.target.value)} /></Field>
          <Field label="Contract end" hint="Leave empty for permanent staff" error={fieldError(err, 'contractEnd')}><Input type="date" value={f.contractEnd} onChange={(e) => set('contractEnd', e.target.value)} /></Field>
          <Field label="Probation ends"><Input type="date" value={f.probationEnd} onChange={(e) => set('probationEnd', e.target.value)} /></Field>
        </div>
        <Toggle checked={f.onPayroll && !tsc} disabled={tsc} onChange={(v) => set('onPayroll', v)} label="On the school payroll" description={tsc ? 'TSC pays this teacher directly. Keep their HR file here.' : 'Included in monthly payroll runs and payslips.'} />
      </section>

      {!tsc && (
        <section className="space-y-3">
          <p className="eyebrow text-ink-faint">Allowances and deductions (monthly)</p>
          {f.items.map((it, i) => (
            <div key={i} className="grid grid-cols-[1fr_110px_auto] items-end gap-2">
              <Input aria-label="Item" value={it.label} placeholder={it.kind === 'allowance' ? 'e.g. House allowance' : 'e.g. SACCO'} onChange={(e) => set('items', f.items.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
              <Input aria-label="Amount" type="number" min={0} inputMode="numeric" value={it.amount} onChange={(e) => set('items', f.items.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) } : x)))} />
              <button className="rounded-lg p-2.5 text-ink-faint hover:bg-red-50 hover:text-bad" aria-label="Remove" onClick={() => set('items', f.items.filter((_, j) => j !== i))}><Trash className="h-4 w-4" /></button>
              <span className={clsx('caption-5 col-span-3 -mt-1', it.kind === 'allowance' ? 'text-ok' : 'text-warn')}>{it.kind === 'allowance' ? 'Allowance (taxable)' : 'Deduction (after tax)'}{it.endsPeriod ? ` · last month ${it.endsPeriod}` : ''}</span>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => set('items', [...f.items, { kind: 'allowance', label: '', amount: 0, endsPeriod: '' }])}><Plus className="h-4 w-4" /> Allowance</Button>
            <Button size="sm" variant="secondary" onClick={() => set('items', [...f.items, { kind: 'deduction', label: '', amount: 0, endsPeriod: '' }])}><Plus className="h-4 w-4" /> Loan, SACCO or advance</Button>
          </div>
          {preview && (
            <div className="rounded-2xl bg-surface-sunken p-4 text-sm">
              <p className="caption-3 mb-1 flex items-center gap-1.5 font-semibold"><Calculator className="h-4 w-4 text-brand" /> This month’s estimate</p>
              <Row label="Gross pay" value={m2(preview.gross)} />
              <Row label="PAYE" value={m2(preview.paye)} />
              <Row label="NSSF · SHIF · housing levy" value={m2(preview.nssf + preview.shif + preview.housingLevy)} />
              <Row label="Other deductions" value={m2(preview.totalDeductions - preview.statutoryTotal)} />
              <div className="mt-1 border-t border-surface-line pt-1"><Row label="Net pay" value={`KES ${m2(preview.net)}`} strong tone={preview.net < 0 ? 'bad' : 'ok'} /></div>
              {preview.warnings?.map((w: string) => <p key={w} className="caption-4 mt-1 text-bad">{w}</p>)}
            </div>
          )}
        </section>
      )}

      <section className="space-y-3">
        <p className="eyebrow text-ink-faint">Payment and statutory numbers</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Pay by"><Select value={f.payMethod} onChange={(e) => set('payMethod', e.target.value)}>{Object.entries(METHOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          {f.payMethod === 'bank' && <Field label="Bank"><Input value={f.bankName} onChange={(e) => set('bankName', e.target.value)} placeholder="e.g. KCB Bank" /></Field>}
          {f.payMethod === 'bank' && <Field label="Branch"><Input value={f.bankBranch} onChange={(e) => set('bankBranch', e.target.value)} placeholder="e.g. Moi Avenue" /></Field>}
          {(f.payMethod === 'bank' || f.payMethod === 'mpesa') && (
            <Field label={f.payMethod === 'bank' ? 'Account number' : 'M-Pesa number'} hint={s.accountLast4 ? `On file: ····${s.accountLast4}. Only the last 4 digits are kept.` : 'Only the last 4 digits are kept.'} error={fieldError(err, 'account')}>
              <Input value={f.account} inputMode="numeric" autoComplete="off" onChange={(e) => set('account', e.target.value)} placeholder={s.accountLast4 ? 'Enter to replace' : ''} />
            </Field>
          )}
          <Field label="KRA PIN" error={fieldError(err, 'kraPin')}><Input value={f.kraPin} onChange={(e) => set('kraPin', e.target.value.toUpperCase())} placeholder="A012345678B" /></Field>
          <Field label="NSSF number"><Input value={f.nssfNo} onChange={(e) => set('nssfNo', e.target.value)} /></Field>
          <Field label="SHA number"><Input value={f.shaNo} onChange={(e) => set('shaNo', e.target.value)} /></Field>
        </div>
      </section>

      <section className="space-y-3">
        <p className="eyebrow text-ink-faint">Next of kin</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name"><Input value={f.nextOfKinName} onChange={(e) => set('nextOfKinName', e.target.value)} /></Field>
          <Field label="Phone"><Input value={f.nextOfKinPhone} inputMode="tel" onChange={(e) => set('nextOfKinPhone', e.target.value)} /></Field>
          <Field label="Relationship"><Input value={f.nextOfKinRelationship} onChange={(e) => set('nextOfKinRelationship', e.target.value)} /></Field>
        </div>
      </section>

      <section className="space-y-2">
        <p className="eyebrow text-ink-faint">HR file checklist</p>
        {f.documents.map((d, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-xl border border-surface-line p-3 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1"><Checkbox label={d.label} checked={d.done} onChange={(v) => set('documents', f.documents.map((x, j) => (j === i ? { ...x, done: v } : x)))} /></div>
            <Input className="sm:w-56" aria-label={`${d.label} link`} placeholder="Link (Drive, OneDrive…)" value={d.url ?? ''} onChange={(e) => set('documents', f.documents.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
          </div>
        ))}
      </section>

      <div className="sticky bottom-0 -mx-5 -mb-5 flex justify-end gap-2 border-t border-surface-line bg-white px-5 py-3">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={save} loading={saving}>Save pay record</Button>
      </div>
    </div>
  );
}

function PeopleTab() {
  const { data, error, loading, reload } = useApi<any[]>('/payroll/staff');
  const [q, setQ] = useState('');
  const [show, setShow] = useState<'payroll' | 'tsc' | 'all'>('payroll');
  const [edit, setEdit] = useState<any>(null);
  // Deep link from a staff profile: /app/payroll?tab=people&staff=<id>
  const [params] = useSearchParams();
  const deep = params.get('staff');
  useEffect(() => {
    if (deep && data) setEdit(data.find((s) => s.id === deep) ?? null);
  }, [deep, data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Skeleton className="h-96" />;
  const list = data.filter((s) => (show === 'all' || (show === 'tsc' ? s.contractType === 'tsc' : s.onPayroll)) && (!q || `${s.name} ${s.staffNo} ${s.jobTitle}`.toLowerCase().includes(q.toLowerCase())));
  const total = data.filter((s) => s.onPayroll).reduce((t, s) => t + s.gross, 0);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="On school payroll" value={data.filter((s) => s.onPayroll).length} />
        <Stat label="Paid by TSC" value={data.filter((s) => s.contractType === 'tsc').length} />
        <Stat label="Monthly gross" value={fmtMoney(total)} />
        <Stat label="No pay record" value={data.filter((s) => !s.profileId).length} tone={data.some((s) => !s.profileId) ? 'warn' : undefined} />
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search staff" className="sm:max-w-xs" />
        <Select value={show} onChange={(e) => setShow(e.target.value as any)} className="sm:w-56">
          <option value="payroll">On school payroll</option><option value="tsc">Paid by TSC</option><option value="all">Everyone</option>
        </Select>
      </div>
      <Card>
        <ul className="divide-y divide-surface-line">
          {list.map((s) => (
            <li key={s.id}>
              <button onClick={() => setEdit(s)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition duration-300 ease-out hover:bg-surface-sunken">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5"><span className="font-medium">{s.name}</span>{s.contractLabel ? <Badge tone={s.contractType === 'tsc' ? 'neutral' : 'brand'}>{s.contractLabel.replace(' (school-paid)', '')}</Badge> : <Badge tone="warn">No pay record</Badge>}</span>
                  <span className="caption-4 block text-ink-soft">{s.jobTitle}{s.payMethod ? ` · ${METHOD[s.payMethod]}${s.accountLast4 ? ` ····${s.accountLast4}` : ''}` : ''}{s.contractEnd ? ` · ends ${fmtDate(s.contractEnd, { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}</span>
                </span>
                {s.onPayroll && <span className="shrink-0 text-right"><span className="money block font-semibold">{fmtMoney(s.net)}</span><span className="caption-5 money text-ink-faint">of {fmtMoney(s.gross)}</span></span>}
                <CaretRight className="h-4 w-4 shrink-0 text-ink-faint" />
              </button>
            </li>
          ))}
          {!list.length && <li className="p-5 text-sm text-ink-soft">No staff match.</li>}
        </ul>
      </Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} title="Employment & pay" wide>
        {edit && <StaffEditor s={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      </Modal>
    </div>
  );
}

// ═════════════ Manager: HR reminders
const ALERT_ICON: Record<string, ReactNode> = {
  contract: <CalendarBlank className="h-5 w-5" />, probation: <Seal className="h-5 w-5" />, documents: <FileText className="h-5 w-5" />, kra: <Warning className="h-5 w-5" />, next_of_kin: <UsersThree className="h-5 w-5" />,
};
function HrTab({ alerts, openPeople }: { alerts: any[]; openPeople: () => void }) {
  const [all, setAll] = useState(false);
  const urgent = alerts.filter((a) => a.kind === 'contract' || a.kind === 'probation' || a.kind === 'kra');
  const rest = alerts.filter((a) => !urgent.includes(a));
  if (!alerts.length) return <EmptyState icon={<CheckCircle className="h-6 w-6" />} title="HR files are complete" description="No contracts ending, probation reviews or missing documents." />;
  const Item = ({ a }: { a: any }) => (
    <li className="flex items-start gap-3 px-5 py-3">
      <span className={clsx('rounded-xl p-2', a.tone === 'bad' ? 'bg-red-50 text-bad' : a.tone === 'warn' ? 'bg-amber-50 text-amber-700' : 'bg-navy/5 text-ink-soft')}>{ALERT_ICON[a.kind]}</span>
      <span className="min-w-0 flex-1"><span className="block font-medium">{a.name}</span><span className="caption-4 text-ink-soft">{a.text}</span></span>
      {a.date && <span className="caption-4 shrink-0 font-semibold">{fmtDate(a.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
    </li>
  );
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Needs a decision" subtitle="Contracts ending in 60 days, probation reviews and missing KRA PINs">
        <ul className="divide-y divide-surface-line">{urgent.map((a, i) => <Item key={i} a={a} />)}{!urgent.length && <li className="p-5 text-sm text-ink-soft">Nothing due.</li>}</ul>
      </Card>
      <Card title="HR file gaps" subtitle="Documents and next of kin" action={<Button size="sm" variant="ghost" onClick={openPeople}>Update files</Button>}>
        <ul className="divide-y divide-surface-line">{(all ? rest : rest.slice(0, 8)).map((a, i) => <Item key={i} a={a} />)}</ul>
        {rest.length > 8 && <button onClick={() => setAll(!all)} className="w-full border-t border-surface-line py-3 text-sm font-medium text-brand">{all ? 'Show fewer' : `Show all ${rest.length}`}</button>}
      </Card>
    </div>
  );
}

// ═════════════ Manager: statutory rates and calculator
function RatesTab() {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<any>('/payroll/rates');
  const [draft, setDraft] = useState<any>(null);
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [calc, setCalc] = useState({ basic: 50000, allowances: 0, deductions: 0 });
  const [result, setResult] = useState<any>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      api.post('/payroll/calculate', { basic: Number(calc.basic) || 0, allowances: [{ label: 'Allowances', amount: Number(calc.allowances) || 0 }], deductions: [{ label: 'Other deductions', amount: Number(calc.deductions) || 0 }] }).then(setResult).catch(() => setResult(null));
    }, 250);
    return () => clearTimeout(t);
  }, [calc]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Skeleton className="h-96" />;
  const r = draft ?? data.current;
  const pct = (x: number) => `${+(x * 100).toFixed(3)}%`;
  const upd = (fn: (x: any) => void) => { const c = structuredClone(r); fn(c); setDraft(c); };
  const save = async () => {
    setSaving(true);
    try {
      await api.put('/payroll/rates', { effectiveFrom, note, rates: r });
      toast('New rates saved');
      setDraft(null);
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setSaving(false);
    }
  };
  const num = (v: number, on: (n: number) => void, step = 'any') => <Input type="number" step={step} value={v} onChange={(e) => on(Number(e.target.value))} className="money" />;
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
      <div className="space-y-5">
        <Card title="Statutory rates" subtitle={data.effectiveFrom ? `In force since ${fmtDate(data.effectiveFrom, { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Built-in defaults'}
          action={draft ? <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button> : undefined}>
          <div className="space-y-5 p-5 text-sm">
            <div>
              <p className="title-4 mb-2 font-semibold">PAYE monthly bands</p>
              <div className="space-y-2">
                {r.paye.bands.map((b: any, i: number) => (
                  <div key={i} className="grid grid-cols-[1fr_1fr] items-center gap-2 sm:grid-cols-[1fr_1fr_1fr]">
                    <span className="caption-3 text-ink-soft max-sm:col-span-2">{i === 0 ? 'First' : 'Next, up to'}{b.upTo === null ? ' (above)' : ''}</span>
                    {b.upTo === null ? <span className="caption-3 text-ink-soft">no limit</span> : num(b.upTo, (n) => upd((c) => (c.paye.bands[i].upTo = n)))}
                    <div className="flex items-center gap-1">{num(+(b.rate * 100).toFixed(3), (n) => upd((c) => (c.paye.bands[i].rate = n / 100)))}<span className="text-ink-soft">%</span></div>
                  </div>
                ))}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2"><span className="caption-3 self-center text-ink-soft">Personal relief / month</span>{num(r.paye.personalRelief, (n) => upd((c) => (c.paye.personalRelief = n)))}</div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <p className="title-4 font-semibold">NSSF</p>
                <Field label="Lower earnings limit (tier I)">{num(r.nssf.tier1Limit, (n) => upd((c) => (c.nssf.tier1Limit = n)))}</Field>
                <Field label="Upper earnings limit (tier II)">{num(r.nssf.tier2Limit, (n) => upd((c) => (c.nssf.tier2Limit = n)))}</Field>
                <Field label="Employee and employer rate (%)">{num(+(r.nssf.employeeRate * 100).toFixed(3), (n) => upd((c) => { c.nssf.employeeRate = n / 100; c.nssf.employerRate = n / 100; }))}</Field>
              </div>
              <div className="space-y-2">
                <p className="title-4 font-semibold">SHIF, housing levy, NITA</p>
                <Field label="SHIF rate (%)">{num(+(r.shif.rate * 100).toFixed(3), (n) => upd((c) => (c.shif.rate = n / 100)))}</Field>
                <Field label="SHIF minimum (KES)">{num(r.shif.minimum, (n) => upd((c) => (c.shif.minimum = n)))}</Field>
                <Field label="Housing levy, each side (%)">{num(+(r.housingLevy.employeeRate * 100).toFixed(3), (n) => upd((c) => { c.housingLevy.employeeRate = n / 100; c.housingLevy.employerRate = n / 100; }))}</Field>
                <Field label="NITA per employee (KES)">{num(r.nitaPerEmployee, (n) => upd((c) => (c.nitaPerEmployee = n)))}</Field>
              </div>
            </div>
            <div className="space-y-2">
              <p className="title-4 font-semibold">Deducted before PAYE</p>
              <Checkbox label="NSSF contributions" checked={r.deductible.nssf} onChange={(v) => upd((c) => (c.deductible.nssf = v))} />
              <Checkbox label="SHIF contributions" checked={r.deductible.shif} onChange={(v) => upd((c) => (c.deductible.shif = v))} />
              <Checkbox label="Housing levy" checked={r.deductible.housingLevy} onChange={(v) => upd((c) => (c.deductible.housingLevy = v))} />
            </div>
            {draft && (
              <div className="grid gap-3 rounded-2xl bg-brand-soft/60 p-4 sm:grid-cols-[180px_1fr_auto] sm:items-end">
                <Field label="Effective from"><Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} /></Field>
                <Field label="Source (gazette, KRA notice…)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
                <Button onClick={save} loading={saving} disabled={!effectiveFrom}>Save rates</Button>
              </div>
            )}
            <p className="caption-4 text-ink-soft">Current values summarised: PAYE {r.paye.bands.map((b: any) => pct(b.rate)).join(' / ')}, NSSF {pct(r.nssf.employeeRate)} up to KES {r.nssf.tier2Limit.toLocaleString()}, SHIF {pct(r.shif.rate)} (min KES {r.shif.minimum}), housing levy {pct(r.housingLevy.employeeRate)}.</p>
          </div>
        </Card>
        {data.history.length > 0 && (
          <Card title="Rate history">
            <ul className="divide-y divide-surface-line">{data.history.map((h: any) => <li key={h.id} className="px-5 py-3 text-sm"><span className="font-medium">{fmtDate(h.effectiveFrom, { day: 'numeric', month: 'short', year: 'numeric' })}</span><span className="caption-4 block text-ink-soft">{h.note ?? 'No source noted'}{h.createdBy ? ` · ${h.createdBy}` : ''}</span></li>)}</ul>
          </Card>
        )}
      </div>
      <Card title={<span className="flex items-center gap-2"><Calculator className="h-5 w-5 text-brand" /> Net pay calculator</span>} subtitle="Uses the rates in force today" className="self-start lg:sticky lg:top-4">
        <div className="space-y-3 p-5">
          <Field label="Basic salary">{num(calc.basic, (n) => setCalc({ ...calc, basic: n }))}</Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Allowances">{num(calc.allowances, (n) => setCalc({ ...calc, allowances: n }))}</Field>
            <Field label="Other deductions">{num(calc.deductions, (n) => setCalc({ ...calc, deductions: n }))}</Field>
          </div>
          {result && (
            <div className="text-sm">
              <Row label="Gross" value={m2(result.gross)} />
              <Row label={`NSSF (tier I ${m2(result.nssfTier1)})`} value={m2(result.nssf)} />
              <Row label="SHIF" value={m2(result.shif)} />
              <Row label="Housing levy" value={m2(result.housingLevy)} />
              <Row label="Taxable pay" value={m2(result.taxable)} />
              <Row label="PAYE after relief" value={m2(result.paye)} />
              <div className="mt-2 rounded-xl bg-growth-soft px-3 py-2"><Row label={<span className="font-semibold text-growth">Net pay</span>} value={<span className="text-growth">KES {m2(result.net)}</span>} strong /></div>
              <Row label="Cost to school" value={m2(result.cost)} />
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

// ═════════════ Page
export function PayrollPage() {
  const { can } = useAuth();
  if (!can('payroll.manage')) return <MyPayroll />;
  return <PayrollManager />;
}

function PayrollManager() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'runs';
  const runId = params.get('run');
  const slip = params.get('slip');
  const { data: ov, error, loading, reload } = useApi<any>('/payroll/overview');
  const go = (p: Record<string, string>) => setParams(p);
  const urgent = ov?.alerts?.filter((a: any) => a.kind === 'contract' || a.kind === 'probation' || a.kind === 'kra').length ?? 0;
  return (
    <div className="animate-fade">
      <PageHeader eyebrow="HR & payroll" title="Pay your people, correctly" description="Employment records, statutory deductions, monthly payroll with a second approver, payslips and returns." />
      {ov && <RatesNotice text={ov.ratesNotice} effectiveFrom={ov.ratesEffectiveFrom} onOpen={() => go({ tab: 'rates' })} />}
      {slip ? (
        <div>
          <button onClick={() => go({})} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Payroll</button>
          <PayslipView id={slip} />
        </div>
      ) : runId ? (
        <RunDetail id={runId} back={() => { go({}); reload(); }} />
      ) : (
        <>
          <Tabs value={tab} onChange={(t) => go({ tab: t })} items={[['runs', 'Payroll runs'], ['people', 'People & pay'], ['hr', 'HR reminders', urgent], ['rates', 'Rates & calculator']]} />
          {error ? <ErrorState error={error} onRetry={reload} /> : loading || !ov ? <Skeleton className="h-96" /> : (
            <>
              {tab === 'runs' && <RunsTab ov={ov} reload={reload} openRun={(id) => go({ run: id })} />}
              {tab === 'people' && <PeopleTab />}
              {tab === 'hr' && <HrTab alerts={ov.alerts} openPeople={() => go({ tab: 'people' })} />}
              {tab === 'rates' && <RatesTab />}
            </>
          )}
          {ov && !ov.secondApprover && tab === 'runs' && (
            <p className="caption-4 mt-4 flex items-center gap-1.5 text-ink-soft"><Bank className="h-4 w-4" /> You are the only person with payroll access, so you can approve your own runs. Give the HR or finance role to a colleague for a second approver.</p>
          )}
        </>
      )}
    </div>
  );
}
