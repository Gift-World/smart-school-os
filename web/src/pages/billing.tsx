import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { useApi } from '../lib/hooks';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney, fmtNum } from '../lib/format';
import { AlertTriangle, Check, CheckCircle2, Clock, Lock, Smartphone, X } from '../components/icons';
import { Receipt, Printer } from '@phosphor-icons/react';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Progress, Spinner, useToast } from '../components/ui';

const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'brand' }> = {
  trialing: { label: 'Free trial', tone: 'brand' },
  active: { label: 'Active', tone: 'ok' },
  past_due: { label: 'Payment overdue', tone: 'bad' },
  grace: { label: 'Grace period', tone: 'warn' },
  cancelled: { label: 'Cancelled', tone: 'bad' },
};
const MODEL: Record<string, string> = { termly: 'per term', per_learner_term: 'per learner per term', monthly: 'per month', annual: 'per year' };

function priceLine(prices: any[]) {
  if (!prices.length) return 'Price not set yet';
  if (prices.some((p) => p.billingModel === 'quote')) return 'Priced on request';
  return prices.map((p) => `${p.currency} ${fmtNum(p.amount)} ${MODEL[p.billingModel] ?? p.billingModel}`).join(' or ');
}

/**
 * App-wide subscription banner: grace period (overdue up to 14 days) and, beyond that, a
 * read-only warning. Never blocks anything, and always points at data export. Dismissible
 * for the day. Mount once in the app shell.
 */
export function BillingStatusBanner() {
  const { data } = useApi<any>('/billing/status');
  const key = `eduos.billingBanner.${new Date().toISOString().slice(0, 10)}`;
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(key) === '1'; } catch { return false; }
  });
  if (!data || hidden || !['grace', 'restricted'].includes(data.state)) return null;
  const restricted = data.state === 'restricted';
  const dismiss = () => {
    try { localStorage.setItem(key, '1'); } catch { /* private mode */ }
    setHidden(true);
  };
  return (
    <div role="status" className={clsx('mb-4 flex min-w-0 items-start gap-3 rounded-2xl px-4 py-3 text-sm print:hidden', restricted ? 'bg-red-50 text-red-900' : 'bg-amber-50 text-amber-900')}>
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{restricted ? 'Subscription overdue: read-only warning' : `Grace period: ${data.graceDaysLeft} day${data.graceDaysLeft === 1 ? '' : 's'} left`}</p>
        <p className="mt-0.5 opacity-90">{data.message}</p>
        <div className="mt-2 flex flex-wrap gap-3 font-semibold">
          {data.canManage ? <Link to="/app/billing" className="underline underline-offset-2">Pay by M-Pesa</Link> : <span className="font-normal opacity-80">Ask the principal or owner to settle it.</span>}
          {restricted && <span className="font-normal opacity-80">Reports and CSV exports keep working.</span>}
        </div>
      </div>
      <button onClick={dismiss} aria-label="Hide for today" className="shrink-0 rounded-lg p-1 opacity-70 hover:opacity-100"><X className="h-4 w-4" /></button>
    </div>
  );
}

const INV_STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
  open: { label: 'To pay', tone: 'warn' },
  paid: { label: 'Paid', tone: 'ok' },
  void: { label: 'Cancelled', tone: 'neutral' },
};

export function BillingPage() {
  const { data, error, loading, reload } = useApi<any>('/billing');
  const [changing, setChanging] = useState<any>(null);
  const [paying, setPaying] = useState<null | { invoiceId?: string }>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  if (error) return <div><PageHeader title="Plan & billing" /><ErrorState error={error} onRetry={reload} /></div>;
  if (loading && !data) return <Spinner />;
  const sub = data.subscription;
  const st = sub ? STATUS[sub.status] ?? { label: sub.status, tone: 'brand' as const } : null;
  const usage = (n: number, max: number | null) => (max ? Math.round((100 * n) / max) : 0);

  return (
    <div className="max-w-5xl">
      <PageHeader eyebrow="Settings" title="Plan & billing" description="Your Owlbrain plan, what it includes and how much of it you use." />
      {data.billingState && ['grace', 'restricted', 'due'].includes(data.billingState.state) && (
        <div className={clsx('mb-5 flex min-w-0 flex-wrap items-center gap-3 rounded-2xl px-4 py-3', data.billingState.state === 'restricted' ? 'bg-red-50 text-red-900' : data.billingState.state === 'grace' ? 'bg-amber-50 text-amber-900' : 'bg-sky-soft text-ink')}>
          {data.billingState.state === 'due' ? <Clock className="h-5 w-5 shrink-0 text-brand" /> : <AlertTriangle className="h-5 w-5 shrink-0" />}
          <p className="min-w-0 flex-1 text-sm">{data.billingState.message}</p>
          {data.canManage && <Button size="sm" className="shrink-0" onClick={() => setPaying({})}><Smartphone className="h-4 w-4" /> Pay now</Button>}
        </div>
      )}
      {!sub ? (
        <Alert tone="warn" title="No subscription found">Contact Owlbrain support to set up a plan for your school.</Alert>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <div className="p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="heading-6">{sub.planName}</h2>
                  <Badge tone={st!.tone}>{st!.label}</Badge>
                </div>
                {sub.status === 'trialing' && <p className="body-6 mt-2 text-ink-soft">{sub.trialDaysLeft === 0 ? 'Your trial ends today.' : `${sub.trialDaysLeft} day${sub.trialDaysLeft === 1 ? '' : 's'} left in your free trial`}{sub.trialEndsAt && ` (ends ${fmtDate(sub.trialEndsAt, { day: 'numeric', month: 'long', year: 'numeric' })})`}. Everything in the plan is unlocked while you try it.</p>}
                {['grace', 'past_due'].includes(sub.status) && <p className="body-6 mt-2 text-bad">{sub.graceDaysLeft != null ? `${sub.graceDaysLeft} day${sub.graceDaysLeft === 1 ? '' : 's'} left before features are limited.` : 'Please settle the subscription to keep full access.'}</p>}
                {sub.status === 'active' && sub.currentPeriodEnd && <p className="body-6 mt-2 text-ink-soft">Current period ends {fmtDate(sub.currentPeriodEnd, { day: 'numeric', month: 'long', year: 'numeric' })}.</p>}
                <div className="mt-5 grid gap-4 sm:grid-cols-2">
                  {[['Active learners', data.usage.learners, data.usage.maxLearners], ['Staff', data.usage.staff, data.usage.maxStaff]].map(([label, n, max]) => (
                    <div key={label as string}>
                      <div className="mb-1 flex min-w-0 justify-between gap-2 text-sm"><span className="min-w-0 text-ink-soft">{label}</span><span className="money shrink-0 text-right font-medium">{fmtNum(n as number)}{max ? ` of ${fmtNum(max as number)}` : ' (no limit)'}</span></div>
                      <Progress value={usage(n as number, max as number | null)} tone={usage(n as number, max as number | null) >= 90 ? 'bad' : usage(n as number, max as number | null) >= 75 ? 'warn' : 'brand'} />
                    </div>
                  ))}
                </div>
              </div>
            </Card>
            <Card>
              <div className="flex h-full flex-col p-5">
                <p className="eyebrow text-ink-soft">Estimated cost</p>
                {data.estimate.termly != null ? (
                  <>
                    <p className="heading-6 money mt-2">{fmtMoney(data.estimate.termly)}<span className="body-6 text-ink-soft"> per term</span></p>
                    {data.estimate.perLearnerTotal != null && <p className="caption-4 mt-1 text-ink-soft">or {fmtMoney(data.estimate.perLearnerTotal)} per term at {fmtMoney(data.estimate.perLearner)} × {fmtNum(data.usage.learners)} learners</p>}
                  </>
                ) : <p className="body-6 mt-2 text-ink-soft">Pricing for this plan is on request.</p>}
                <div className="mt-auto pt-4">
                  {data.canManage ? (
                    <Button variant={['grace', 'restricted', 'due'].includes(data.billingState?.state) ? 'primary' : 'secondary'} className="w-full" disabled={data.estimate.termly == null && data.estimate.perLearnerTotal == null} onClick={() => setPaying({})}>
                      <Smartphone className="h-4 w-4" /> Pay this term with M-Pesa
                    </Button>
                  ) : <p className="caption-5 text-ink-soft">The owner or principal pays the subscription.</p>}
                  <p className="caption-5 mt-2 text-center text-ink-faint">{data.payments.mpesa.message}</p>
                </div>
              </div>
            </Card>
          </div>

          <Card title="Invoices & receipts" subtitle="Your Owlbrain subscription, one invoice per term">
            {data.invoices.length === 0 ? (
              <EmptyState icon={<Receipt />} title="No invoices yet" description={data.canManage ? 'Your first invoice is created when you pay for the term.' : 'Invoices appear here once the term is billed.'} />
            ) : (
              <ul className="divide-y divide-surface-line">
                {data.invoices.map((i: any) => (
                  <li key={i.id} className="flex min-w-0 flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                    <button onClick={() => setViewing(i.id)} className="min-w-0 flex-1 text-left">
                      <p className="text-sm font-medium">{i.periodLabel} <span className="font-mono text-xs text-ink-soft">· {i.invoiceNo}</span></p>
                      <p className="caption-5 text-ink-soft">{i.status === 'paid' && i.receipt ? `Paid ${fmtDate(i.receipt.paidAt, { day: 'numeric', month: 'short', year: 'numeric' })} · ${i.receipt.receiptNo}` : `Due ${fmtDate(i.dueOn, { day: 'numeric', month: 'short', year: 'numeric' })}`}</p>
                    </button>
                    <span className="money shrink-0 text-sm font-semibold">{fmtMoney(i.amount)}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      <Badge tone={INV_STATUS[i.status]?.tone ?? 'neutral'}>{INV_STATUS[i.status]?.label ?? i.status}</Badge>
                      {i.status === 'open' && data.canManage && <Button size="sm" onClick={() => setPaying({ invoiceId: i.id })}>Pay</Button>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="What your plan includes">
            <ul className="grid gap-x-6 gap-y-2 p-5 sm:grid-cols-2">
              {data.modules.map((m: any) => (
                <li key={m.key} className={clsx('flex items-center gap-2 text-sm', !m.included && 'text-ink-faint')}>
                  {m.included ? <Check className="h-4 w-4 text-growth" weight="bold" /> : <Lock className="h-4 w-4" />}
                  {m.name}
                  {!m.included && <span className="caption-5">(higher plan)</span>}
                </li>
              ))}
            </ul>
          </Card>

          <div>
            <h2 className="heading-6 mb-3">Compare plans</h2>
            {!data.canManage && <div className="mb-3"><Alert tone="brand">Only the school owner or principal can change the plan.</Alert></div>}
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              {data.plans.map((p: any) => (
                <div key={p.code} className={clsx('card flex flex-col p-5', p.current && 'ring-2 ring-brand')}>
                  <div className="flex items-center justify-between gap-2"><h3 className="title-1 font-semibold">{p.name}</h3>{p.current && <Badge tone="brand">Current</Badge>}</div>
                  <p className="caption-4 mt-1 text-ink-soft">{p.description}</p>
                  <p className="body-5 mt-3 font-semibold">{priceLine(p.prices)}</p>
                  <p className="caption-5 mt-1 text-ink-soft">{p.limits.maxLearners ? `Up to ${fmtNum(p.limits.maxLearners)} learners, ${fmtNum(p.limits.maxStaff)} staff` : 'No learner or staff limit'}</p>
                  <ul className="mt-3 flex-1 space-y-1">
                    {p.modules.map((m: any) => <li key={m.key} className="caption-4 flex gap-1.5"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-growth" />{m.name}</li>)}
                  </ul>
                  {!p.current && data.canManage && (
                    <Button className="mt-4" variant={p.change?.direction === 'upgrade' ? 'primary' : 'secondary'} onClick={() => setChanging(p)}>
                      {p.change?.direction === 'upgrade' ? `Upgrade to ${p.name}` : `Move to ${p.name}`}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {changing && <ChangePlan plan={changing} onClose={() => setChanging(null)} onDone={() => { setChanging(null); reload(); }} />}
      {paying && <PaySubscription invoiceId={paying.invoiceId} simulator={data.payments.mpesa.status === 'simulator'} onClose={() => { setPaying(null); reload(); }} onView={(id) => { setPaying(null); reload(); setViewing(id); }} />}
      <InvoiceModal id={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

function ChangePlan({ plan, onClose, onDone }: { plan: any; onClose: () => void; onDone: () => void }) {
  const { refresh } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error | null>(null);
  const c = plan.change ?? { direction: 'upgrade', lockedModules: [], gainedModules: [], overLimits: [] };
  const confirm = async () => {
    setBusy(true); setErr(null);
    try {
      await api.post('/billing/plan', { planCode: plan.code, acknowledgeLockedModules: c.lockedModules.length > 0 });
      await refresh();
      toast(`Your school is now on ${plan.name}`);
      onDone();
    } catch (e) { setErr(e as ApiError); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={c.direction === 'upgrade' ? `Upgrade to ${plan.name}` : `Move to ${plan.name}`}>
      <div className="space-y-4">
        {c.overLimits.length > 0 && <Alert tone="bad" title="This plan is too small">{c.overLimits.join('. ')}.</Alert>}
        {c.lockedModules.length > 0 && (
          <Alert tone="warn" title="These features will be locked">
            <ul className="list-disc pl-5">{c.lockedModules.map((m: any) => <li key={m.key}>{m.name}</li>)}</ul>
            <p className="mt-2">Your data is kept. It becomes available again if you move back.</p>
          </Alert>
        )}
        {c.gainedModules.length > 0 && (
          <div><p className="body-5 font-semibold">You gain</p><ul className="mt-1 space-y-1">{c.gainedModules.map((m: any) => <li key={m.key} className="caption-3 flex gap-1.5"><Check className="h-4 w-4 text-growth" />{m.name}</li>)}</ul></div>
        )}
        <p className="body-6 text-ink-soft">The change applies immediately. Price: {priceLine(plan.prices)}. This change is recorded in the audit log.</p>
        {err && <Alert tone="bad">{err.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant={c.lockedModules.length ? 'danger' : 'primary'} loading={busy} disabled={c.overLimits.length > 0} onClick={confirm}>{c.lockedModules.length ? 'Lock features and switch' : 'Confirm change'}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Creates (once) the term invoice, sends the STK push and follows it to a receipt. */
function PaySubscription({ invoiceId, simulator, onClose, onView }: { invoiceId?: string; simulator: boolean; onClose: () => void; onView: (invoiceId: string) => void }) {
  const { me } = useAuth();
  const [invoice, setInvoice] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [phone, setPhone] = useState<string>((me as any)?.user?.phone ?? '');
  const [state, setState] = useState<{ step: 'form' | 'waiting' | 'paid' | 'failed'; payment?: any; message?: string }>({ step: 'form' });
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        if (invoiceId) {
          const inv = await api.get<any>(`/billing/invoices/${invoiceId}`);
          if (live) setInvoice(inv);
        } else {
          const r = await api.post<any>('/billing/invoices/current', {});
          if (live) setInvoice(r.invoice);
        }
      } catch (e) {
        if (live) setErr((e as Error).message);
      }
    })();
    return () => {
      live = false;
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [invoiceId]);

  const poll = (id: string, tries = 0) => {
    timer.current = window.setTimeout(async () => {
      try {
        const p = await api.get<any>(`/billing/payments/${id}`);
        if (p.status === 'confirmed') return setState({ step: 'paid', payment: p });
        if (p.status === 'failed') return setState({ step: 'failed', message: p.failureReason ?? 'The payment was not completed' });
      } catch { /* keep polling: the phone may still be in the customer's hand */ }
      if (tries < 40) poll(id, tries + 1);
      else setState({ step: 'failed', message: 'We did not hear back from M-Pesa. If money left the phone, the receipt will appear here shortly.' });
    }, 2500);
  };
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>(`/billing/invoices/${invoice.id}/pay`, { phone });
      setState({ step: 'waiting', message: r.message });
      poll(r.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Pay Owlbrain by M-Pesa">
      <div className="space-y-4">
        {err && <Alert tone="bad">{err}</Alert>}
        {!invoice && !err && <Spinner />}
        {invoice && (
          <div className="rounded-2xl border border-surface-line p-4">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="caption-5 text-ink-soft">Invoice {invoice.invoiceNo}</p>
                <p className="text-sm font-semibold">{invoice.periodLabel} · {invoice.planCode.replace(/^./, (c: string) => c.toUpperCase())} plan</p>
                <p className="caption-5 text-ink-soft">{invoice.billingModel === 'per_learner_term' ? `${fmtNum(invoice.learners)} learners × per-learner price` : 'Termly subscription'} · due {fmtDate(invoice.dueOn, { day: 'numeric', month: 'short', year: 'numeric' })}</p>
              </div>
              <p className="money shrink-0 text-right text-xl font-semibold">{fmtMoney(invoice.amount)}</p>
            </div>
          </div>
        )}
        {invoice && state.step === 'form' && (
          invoice.status === 'paid' ? (
            <Alert tone="ok">This invoice is already paid.</Alert>
          ) : (
            <>
              <Field label="M-Pesa phone number" hint="The phone that will enter the M-Pesa PIN">
                <Input inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" />
              </Field>
              {simulator && <p className="caption-5 text-ink-soft">Demo mode: no money moves. A number ending in 000 simulates a cancelled request.</p>}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={onClose}>Cancel</Button>
                <Button loading={busy} disabled={phone.replace(/\D/g, '').length < 9} onClick={send}><Smartphone className="h-4 w-4" /> Send payment request</Button>
              </div>
            </>
          )
        )}
        {state.step === 'waiting' && (
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <span className="relative flex h-14 w-14 items-center justify-center rounded-full bg-growth-soft text-growth">
              <span className="absolute inset-0 animate-ping rounded-full bg-growth/20 motion-reduce:animate-none" />
              <Smartphone className="h-6 w-6" />
            </span>
            <p className="body-5 font-semibold">Check your phone</p>
            <p className="body-6 max-w-xs text-ink-soft">{state.message}</p>
          </div>
        )}
        {state.step === 'paid' && (
          <div className="flex flex-col items-center gap-2 py-3 text-center">
            <CheckCircle2 weight="fill" className="h-12 w-12 text-growth" />
            <p className="body-4 font-semibold">Paid. Thank you!</p>
            <p className="body-6 text-ink-soft">Receipt <span className="font-mono font-semibold text-ink">{state.payment.receiptNo}</span> · M-Pesa {state.payment.reference}</p>
            <p className="caption-5 text-ink-soft">Your subscription is active.</p>
            <div className="mt-2 flex gap-2">
              <Button variant="secondary" onClick={() => onView(invoice.id)}><Receipt className="h-4 w-4" /> View receipt</Button>
              <Button onClick={onClose}>Done</Button>
            </div>
          </div>
        )}
        {state.step === 'failed' && (
          <div className="space-y-3">
            <Alert tone="bad" title="Payment not completed">{state.message}</Alert>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={onClose}>Close</Button>
              <Button onClick={() => setState({ step: 'form' })}>Try again</Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Printable invoice / receipt for an Owlbrain subscription term. */
function InvoiceModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, error, loading } = useApi<any>(id ? `/billing/invoices/${id}` : null);
  const paid = data?.payments.find((p: any) => p.status === 'confirmed');
  return (
    <Modal open={!!id} onClose={onClose} title={paid ? 'Receipt' : 'Invoice'}>
      {error ? <ErrorState error={error} /> : loading || !data ? <Spinner /> : (
        <div className="print-area space-y-4">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="title-2 font-semibold">Owlbrain</p>
              <p className="caption-5 text-ink-soft">The intelligence behind better education</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="eyebrow text-ink-soft">{paid ? 'Official receipt' : 'Invoice'}</p>
              <p className="font-mono text-sm font-semibold">{paid ? paid.receiptNo : data.invoiceNo}</p>
            </div>
          </div>
          <div className="rounded-2xl border border-surface-line p-4">
            <p className="caption-5 text-ink-soft">Billed to</p>
            <p className="text-sm font-semibold">{data.school?.name}</p>
            {data.school?.region && <p className="caption-5 text-ink-soft">{data.school.region}</p>}
            <dl className="mt-3 grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-ink-soft">Invoice</dt><dd className="text-right font-mono">{data.invoiceNo}</dd>
              <dt className="text-ink-soft">Term</dt><dd className="text-right">{data.periodLabel}</dd>
              <dt className="text-ink-soft">Period</dt><dd className="text-right">{fmtDate(data.periodStart, { day: 'numeric', month: 'short' })} to {fmtDate(data.periodEnd, { day: 'numeric', month: 'short', year: 'numeric' })}</dd>
              <dt className="text-ink-soft">Plan</dt><dd className="text-right capitalize">{data.planCode}</dd>
              {data.learners != null && <><dt className="text-ink-soft">Learners</dt><dd className="money text-right">{fmtNum(data.learners)}</dd></>}
              {paid && <><dt className="text-ink-soft">M-Pesa code</dt><dd className="text-right font-mono">{paid.reference}</dd><dt className="text-ink-soft">Paid on</dt><dd className="text-right">{fmtDate(paid.paidAt, { day: 'numeric', month: 'short', year: 'numeric' })}</dd></>}
              {!paid && <><dt className="text-ink-soft">Due</dt><dd className="text-right">{fmtDate(data.dueOn, { day: 'numeric', month: 'short', year: 'numeric' })}</dd></>}
            </dl>
            <div className="mt-3 flex min-w-0 items-center justify-between gap-3 border-t border-surface-line pt-3">
              <span className="text-sm font-semibold">{paid ? 'Amount paid' : 'Amount due'}</span>
              <span className="money shrink-0 text-xl font-semibold">{fmtMoney(data.amount)}</span>
            </div>
          </div>
          <div className="flex justify-end gap-2 print:hidden">
            <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
            <Button onClick={onClose}>Close</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
