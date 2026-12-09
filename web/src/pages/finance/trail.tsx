import { useEffect, useMemo, useState } from 'react';
import { clsx } from 'clsx';
import { Money } from '@phosphor-icons/react';
import { CheckCircle2, AlertTriangle, Search, Users } from '../../components/icons';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Skeleton, Spinner, useToast } from '../../components/ui';
import { useApi } from '../../lib/hooks';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtMoney, fmtTime, schoolToday } from '../../lib/format';
import { useT, type Key } from '../../lib/i18n';
import { MpesaReconcileModal } from './mpesa-reconcile';

/**
 * The payment trail and the bursar's checks: every payment can be opened to see where the money
 * came from, how it was matched, who recorded and checked it, and which receipt went out.
 */

export interface Flag {
  code: string;
  tone: 'bad' | 'warn';
  data?: Record<string, any>;
}

type T = ReturnType<typeof useT>;
const has = (t: T, key: string) => t(key as Key) !== key;

export function FlagChips({ flags, className }: { flags?: Flag[] | null; className?: string }) {
  const t = useT();
  if (!flags?.length) return null;
  return (
    <span className={clsx('flex flex-wrap gap-1', className)}>
      {flags.map((f) => (
        <Badge key={f.code} tone={f.tone === 'bad' ? 'bad' : 'warn'}>
          <AlertTriangle className="h-3 w-3" /> {t(`trail.flag.${f.code}` as Key)}
        </Badge>
      ))}
    </span>
  );
}

/** id → flags for every payment that needs attention (used to show chips on the payments list). */
export function useAttentionFlags(version = 0) {
  const { data, reload } = useApi<any>(`/finance/checks?view=attention&v=${version}`);
  const map = useMemo(() => Object.fromEntries((data?.rows ?? []).map((r: any) => [r.id, r.flags as Flag[]])) as Record<string, Flag[]>, [data]);
  return { flags: map, reload };
}

function channelLabel(t: T, ch: string | null | undefined) {
  return ch && has(t, `trail.ch.${ch}`) ? t(`trail.ch.${ch}` as Key) : ch ?? '';
}

function eventText(t: T, e: any): string {
  const d = e.data ?? {};
  switch (e.kind) {
    case 'stk_sent':
      return t('trail.ev.stk_sent', { phone: d.phone ? String(d.phone).replace(/^254/, '0') : '' });
    case 'received':
      return t('trail.ev.received', { channel: channelLabel(t, d.channel) });
    case 'matched_auto':
      return t('trail.ev.matched_auto', { rule: has(t, `trail.rule.${d.rule}`) ? t(`trail.rule.${d.rule}` as Key) : d.rule, confidence: t(`trail.conf.${d.confidence === 'medium' ? 'medium' : 'high'}` as Key) });
    case 'matched_by_user':
      return t('trail.ev.matched_by_user', { name: d.learner ?? '' });
    case 'confirmed':
      return t('trail.ev.confirmed', { receipt: d.receiptNo ?? '' });
    case 'duplicate_blocked':
      return t('trail.ev.duplicate_blocked', { code: d.reference ?? '' });
    case 'message':
      return `${t('trail.ev.message', { channel: channelLabel(t, d.channel), to: d.to ?? '' })} · ${has(t, `trail.msg.${d.status}`) ? t(`trail.msg.${d.status}` as Key) : d.status}`;
    case 'statement':
      return `${t('trail.ev.statement')}: ${has(t, `trail.stmt.${d.result}`) ? t(`trail.stmt.${d.result}` as Key) : d.result}${d.result === 'amount_mismatch' && d.statementAmount != null ? ` (${fmtMoney(d.statementAmount)})` : ''}`;
    default:
      return has(t, `trail.ev.${e.kind}`) ? t(`trail.ev.${e.kind}` as Key) : t('trail.ev.other', { action: e.kind });
  }
}

function eventDetail(t: T, e: any): string | null {
  const d = e.data ?? {};
  if (e.kind === 'not_ours' && d.reason) return d.reason;
  if (e.kind === 'mpesa_failed' && d.reason) return d.reason;
  if ((e.kind === 'reversal_requested' || e.kind === 'reversed') && d.reason) return d.reason;
  if (e.kind === 'message' && d.error) return d.error;
  if ((e.kind === 'matched_auto' || e.kind === 'not_matched') && d.account) return t('trail.accountTyped', { account: d.account });
  return null;
}

const TONE: Record<string, string> = {
  received: 'bg-growth', matched_auto: 'bg-brand', matched_by_user: 'bg-brand', matched_stk: 'bg-brand', matched_manual: 'bg-brand', matched_import: 'bg-brand',
  confirmed: 'bg-growth', checked: 'bg-growth', duplicate_blocked: 'bg-red-500', reversed: 'bg-red-500', not_matched: 'bg-amber-500', not_ours: 'bg-navy/40', mpesa_failed: 'bg-red-500',
};

/** The trail of one payment, with "Mark as checked". */
export function PaymentTrailModal({ id, onClose, onOpenReceipt, onChanged }: { id: string | null; onClose: () => void; onOpenReceipt?: (id: string) => void; onChanged?: () => void }) {
  const t = useT();
  const toast = useToast();
  const { data, error, loading, reload } = useApi<any>(id ? `/finance/payments/${id}/trail` : null);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      await api.post(`/finance/payments/${id}/check`, {});
      toast(t('trail.checkedToast'));
      reload();
      onChanged?.();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const p = data?.payment;
  const payload = p?.payload;
  return (
    <Modal open={!!id} onClose={onClose} title={t('trail.title')} wide>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading || !data ? (
        <Spinner />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="heading-5 money">{fmtMoney(p.amount)}</p>
              <p className="body-6 text-ink-soft">
                {p.studentName ? `${p.studentName} · ${p.admissionNo}` : p.payerName ?? t('trail.unknownPayer')}
                {p.receiptNo && ` · ${p.receiptNo}`}
              </p>
              {payload?.Simulated && <Badge className="mt-1">{t('trail.demo')}</Badge>}
            </div>
            {data.flags.length ? <FlagChips flags={data.flags} /> : <Badge tone="ok"><CheckCircle2 className="h-3 w-3" /> {t('trail.noFlags')}</Badge>}
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl bg-surface-sunken/60 p-4 text-sm sm:grid-cols-3">
            {[
              ['trail.f.code', p.reference],
              ['trail.f.payer', p.payerName],
              ['trail.f.phone', p.phone],
              ['trail.f.account', p.accountRef],
              ['trail.f.time', p.transTime ?? (payload?.time as string | undefined)],
              ['trail.f.balance', payload?.OrgAccountBalance],
            ]
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="caption-5 text-ink-soft">{t(k as Key)}</dt>
                  <dd className="truncate font-mono text-xs font-semibold" title={String(v)}>{String(v)}</dd>
                </div>
              ))}
          </dl>

          <ol className="relative space-y-4 border-l-2 border-surface-line pl-5">
            {data.events.map((e: any, i: number) => {
              const detail = eventDetail(t, e);
              return (
                <li key={i} className="relative">
                  <span className={clsx('absolute -left-[27px] top-1 h-3 w-3 rounded-full ring-4 ring-white', TONE[e.kind] ?? 'bg-navy/30')} />
                  <p className="text-sm font-medium">{eventText(t, e)}</p>
                  <p className="caption-5 text-ink-soft">
                    {fmtDate(e.at, { day: 'numeric', month: 'short', year: 'numeric' })} · {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    {' · '}
                    {e.by ? t('trail.by', { name: e.by }) : t('trail.bySystem')}
                  </p>
                  {detail && <p className="caption-5 text-ink-soft">{detail}</p>}
                </li>
              );
            })}
          </ol>

          {payload && (
            <details className="rounded-xl border border-surface-line px-4 py-2 text-sm">
              <summary className="cursor-pointer font-semibold">{t('trail.payload')}</summary>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-ink-soft">{JSON.stringify(payload, null, 2)}</pre>
            </details>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-line pt-4">
            <p className="caption-5 text-ink-soft">
              {p.checkedAt ? t('trail.checkedBy', { name: p.checkedBy ?? '—', when: `${fmtDate(p.checkedAt)} ${fmtTime(p.checkedAt)}` }) : t('trail.notChecked')}
            </p>
            <div className="flex gap-2">
              {onOpenReceipt && p.receiptNo && <Button variant="secondary" size="sm" onClick={() => onOpenReceipt(p.id)}>{t('trail.openReceipt')}</Button>}
              {data.canCheck && !p.checkedAt && ['confirmed', 'reversed', 'not_ours'].includes(p.status) && (
                <Button size="sm" loading={busy} onClick={check}><CheckCircle2 className="h-4 w-4" /> {t('trail.markChecked')}</Button>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───── Assign a learner (with suggestions) or mark "not ours"
function LearnerSearch({ onPick }: { onPick: (l: any) => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const { data, loading } = useApi<any[]>(debounced.length >= 2 ? `/finance/learners?q=${encodeURIComponent(debounced)}` : null);
  return (
    <div>
      <div className="relative">
        <Search className="absolute left-3 top-3 h-4 w-4 text-ink-faint" />
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('trail.search')} className="pl-9" />
      </div>
      {debounced.length >= 2 && (
        <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-surface-line">
          {loading && !data ? (
            <Spinner />
          ) : !data?.length ? (
            <p className="p-3 text-sm text-ink-soft">{t('trail.noMatch', { q: debounced })}</p>
          ) : (
            data.slice(0, 12).map((l) => (
              <button key={l.id} type="button" onClick={() => onPick(l)} className="flex w-full items-center justify-between gap-3 border-b border-surface-line px-3 py-2 text-left last:border-0 hover:bg-surface-sunken">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{l.name}</span>
                  <span className="text-xs text-ink-soft">{l.admissionNo} · {l.className ?? '—'}</span>
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function AssignLearnerModal({ payment, onClose, onDone }: { payment: any | null; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setErr(null), [payment]);
  const assign = async (l: any) => {
    setBusy(l.id);
    try {
      const r = await api.post<any>(`/finance/unmatched/${payment.id}/assign`, { studentId: l.id });
      toast(t('trail.assigned', { receipt: r.receiptNo }));
      onClose();
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal open={!!payment} onClose={onClose} title={t('trail.assignTitle')}>
      {payment && (
        <div className="space-y-4">
          {err && <Alert tone="bad">{err}</Alert>}
          <p className="text-sm text-ink-soft">
            <span className="money font-semibold text-ink">{fmtMoney(payment.amount)}</span> · {payment.payerName ?? t('trail.unknownPayer')} · {t('trail.accountTyped', { account: payment.accountRef ?? '' })}
          </p>
          {payment.suggestions?.length > 0 && (
            <div className="space-y-2">
              <p className="label">{t('trail.maybe')}</p>
              {payment.suggestions.map((s: any) => (
                <button key={s.id} disabled={!!busy} onClick={() => assign(s)} className="flex w-full items-center justify-between rounded-xl border border-surface-line px-3 py-2.5 text-left hover:bg-surface-sunken">
                  <span><span className="block text-sm font-medium">{s.name}</span><span className="text-xs text-ink-soft">{s.admissionNo} · {s.className}</span></span>
                  {busy === s.id ? <Spinner /> : <span className="text-xs text-ink-soft">{s.reason}</span>}
                </button>
              ))}
            </div>
          )}
          <LearnerSearch onPick={assign} />
        </div>
      )}
    </Modal>
  );
}

// ───── The "Check payments" tab: three short lists
type View = 'auto' | 'learner' | 'attention';

export function ChecksTab() {
  const t = useT();
  const toast = useToast();
  const { can } = useAuth();
  const [view, setView] = useState<View>('auto');
  const [date, setDate] = useState(schoolToday());
  const [trail, setTrail] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<any | null>(null);
  const [reconcile, setReconcile] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const list = useApi<any>(`/finance/checks?view=${view}&date=${date}`);
  // Suggestions for the needs-a-learner list come from the existing reconciliation endpoint.
  const unmatched = useApi<any[]>(view === 'learner' ? '/finance/unmatched' : null);
  const suggestions = useMemo(() => Object.fromEntries((unmatched.data ?? []).map((u) => [u.id, u.suggestions])), [unmatched.data]);
  const reload = () => {
    list.reload();
    if (view === 'learner') unmatched.reload();
  };
  const rows: any[] = list.data?.rows ?? [];
  const uncheckedIds = rows.filter((r) => !r.checkedAt && r.status === 'confirmed').map((r) => r.id);
  const checkAll = async () => {
    setBusy('all');
    try {
      const r = await api.post<any>('/finance/checks/check-all', { ids: uncheckedIds.slice(0, 500), date: view === 'auto' ? date : undefined });
      toast(t('trail.checkedAll', { n: r.checked }));
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const notOurs = async (id: string) => {
    if (!window.confirm(t('trail.notOursConfirm'))) return;
    setBusy(id);
    try {
      await api.post(`/finance/unmatched/${id}/not-ours`, {});
      toast(t('trail.notOursDone'));
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const counts = list.data?.counts;
  const tabs: { key: View; label: string; n?: number; tone: string }[] = [
    { key: 'auto', label: t('trail.auto'), n: counts?.auto, tone: 'text-growth' },
    { key: 'learner', label: t('trail.needsLearner'), n: counts?.learner, tone: 'text-amber-700' },
    { key: 'attention', label: t('trail.attention'), n: counts?.attention, tone: 'text-red-700' },
  ];
  const hint = view === 'auto' ? t('trail.autoHint') : view === 'learner' ? t('trail.learnerHint') : t('trail.attentionHint');
  const canAct = can('finance.collect', 'finance.manage');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2">
        {tabs.map((x) => (
          <button
            key={x.key}
            onClick={() => setView(x.key)}
            className={clsx('rounded-2xl border px-3 py-3 text-left transition', view === x.key ? 'border-brand bg-brand-soft' : 'border-surface-line bg-white hover:bg-surface-sunken')}
          >
            <span className={clsx('block text-xl font-bold', x.n ? x.tone : 'text-ink-faint')}>{x.n ?? '·'}</span>
            <span className="block text-xs font-semibold leading-tight sm:text-sm">{x.label}</span>
          </button>
        ))}
      </div>
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-surface-line p-3">
          {view === 'auto' && (
            <Input type="date" aria-label={t('trail.date')} value={date} max={schoolToday()} onChange={(e) => setDate(e.target.value || schoolToday())} className="w-auto" />
          )}
          <p className="caption-5 min-w-0 flex-1 basis-full text-ink-soft sm:basis-0">{hint}</p>
          {canAct && (
            <Button size="sm" variant="secondary" onClick={() => setReconcile(true)}>
              <Money className="h-4 w-4" /> {t('trail.compare')}
            </Button>
          )}
          {canAct && view !== 'learner' && uncheckedIds.length > 0 && (
            <Button size="sm" loading={busy === 'all'} onClick={checkAll}>
              <CheckCircle2 className="h-4 w-4" /> {t('trail.checkAll', { n: Math.min(uncheckedIds.length, 500) })}
            </Button>
          )}
        </div>
        {list.error ? (
          <div className="p-4"><ErrorState error={list.error} onRetry={reload} /></div>
        ) : list.loading && !list.data ? (
          <div className="p-4"><Skeleton className="h-40" /></div>
        ) : !rows.length ? (
          <EmptyState
            icon={view === 'learner' ? <Users /> : <CheckCircle2 />}
            title={view === 'auto' ? t('trail.emptyAuto') : view === 'learner' ? t('trail.emptyLearner') : t('trail.emptyAttention')}
          />
        ) : (
          <ul className="divide-y divide-surface-line">
            {rows.map((p) => (
              <li key={p.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:px-5">
                <button onClick={() => setTrail(p.id)} className="min-w-0 flex-1 text-left">
                  <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
                    <span className={clsx('money font-semibold', p.status === 'reversed' && 'text-ink-faint line-through')}>{fmtMoney(p.amount)}</span>
                    <span className="truncate">{p.studentName ?? p.payerName ?? t('trail.unknownPayer')}</span>
                    {p.checkedAt && <CheckCircle2 className="h-4 w-4 text-growth" aria-label={t('trail.checkedBy', { name: p.checkedBy ?? '', when: '' })} />}
                  </p>
                  <p className="caption-5 truncate text-ink-soft">
                    {fmtDate(p.paidAt ?? p.createdAt)} {fmtTime(p.paidAt ?? p.createdAt)} · {p.reference ?? '—'}
                    {p.studentName && p.payerName ? ` · ${p.payerName}` : ''}
                    {view === 'learner' && p.accountRef != null ? ` · ${t('trail.accountTyped', { account: p.accountRef })}` : ''}
                  </p>
                  <FlagChips flags={view === 'learner' ? p.flags.filter((f: Flag) => f.code !== 'no_learner') : p.flags} className="mt-1" />
                </button>
                {view === 'learner' && canAct && (
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" variant="ghost" loading={busy === p.id} onClick={() => notOurs(p.id)}>{t('trail.notOurs')}</Button>
                    <Button size="sm" onClick={() => setAssigning({ ...p, suggestions: suggestions[p.id] ?? [] })}>{t('trail.assign')}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {rows.length > 0 && <p className="caption-5 border-t border-surface-line px-4 py-2 text-right text-ink-soft">{t('trail.shownTotal', { n: rows.length, amount: fmtMoney(list.data.total) })}</p>}
      </Card>
      <PaymentTrailModal id={trail} onClose={() => setTrail(null)} onChanged={reload} />
      <AssignLearnerModal payment={assigning} onClose={() => setAssigning(null)} onDone={reload} />
      <MpesaReconcileModal open={reconcile} onClose={() => setReconcile(false)} onDone={reload} />
    </div>
  );
}
