import { useState } from 'react';
import { clsx } from 'clsx';
import { useApi } from '../lib/hooks';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney, fmtNum } from '../lib/format';
import { Check, Lock, Smartphone, Wallet } from '../components/icons';
import { Alert, Badge, Button, Card, ErrorState, Modal, PageHeader, Progress, Spinner, useToast } from '../components/ui';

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

export function BillingPage() {
  const { data, error, loading, reload } = useApi<any>('/billing');
  const [changing, setChanging] = useState<any>(null);
  const [paying, setPaying] = useState(false);
  if (error) return <div><PageHeader title="Plan & billing" /><ErrorState error={error} onRetry={reload} /></div>;
  if (loading && !data) return <Spinner />;
  const sub = data.subscription;
  const st = sub ? STATUS[sub.status] ?? { label: sub.status, tone: 'brand' as const } : null;
  const usage = (n: number, max: number | null) => (max ? Math.round((100 * n) / max) : 0);

  return (
    <div className="max-w-5xl">
      <PageHeader eyebrow="Settings" title="Plan & billing" description="Your EduOS plan, what it includes and how much of it you use." />
      {!sub ? (
        <Alert tone="warn" title="No subscription found">Contact EduOS support to set up a plan for your school.</Alert>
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
                      <div className="mb-1 flex justify-between text-sm"><span className="text-ink-soft">{label}</span><span className="tabular-nums font-medium">{fmtNum(n as number)}{max ? ` of ${fmtNum(max as number)}` : ' (no limit)'}</span></div>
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
                    <p className="heading-6 mt-2 tabular-nums">{fmtMoney(data.estimate.termly)}<span className="body-6 text-ink-soft"> per term</span></p>
                    {data.estimate.perLearnerTotal != null && <p className="caption-4 mt-1 text-ink-soft">or {fmtMoney(data.estimate.perLearnerTotal)} per term at {fmtMoney(data.estimate.perLearner)} × {fmtNum(data.usage.learners)} learners</p>}
                  </>
                ) : <p className="body-6 mt-2 text-ink-soft">Pricing for this plan is on request.</p>}
                <div className="mt-auto pt-4">
                  <Button variant="secondary" className="w-full" onClick={() => setPaying(true)}><Smartphone className="h-4 w-4" /> Pay with M-Pesa</Button>
                </div>
              </div>
            </Card>
          </div>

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
      <Modal open={paying} onClose={() => setPaying(false)} title="Pay with M-Pesa">
        <div className="space-y-4">
          <div className="flex items-center gap-3 rounded-2xl bg-surface-sunken p-4"><Wallet className="h-6 w-6 text-brand" /><p className="body-6">{data?.payments.mpesa.message}</p></div>
          <p className="body-6 text-ink-soft">When collection goes live you will be able to pay the termly subscription with an M-Pesa STK push to your phone, and receipts will appear here. Until then, your EduOS account manager will send an invoice.</p>
          <div className="flex justify-end"><Button onClick={() => setPaying(false)}>Got it</Button></div>
        </div>
      </Modal>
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
