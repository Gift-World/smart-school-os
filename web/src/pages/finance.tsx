import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CaretDown, Receipt, Printer, Trash, PencilSimple, Bank, Money, HandCoins, ArrowCounterClockwise, UploadSimple } from '@phosphor-icons/react';
import { parseTable } from '../components/BulkImport';
import { xlsxToTsv } from '../lib/xlsx';
import { Wallet, Search, Plus, Smartphone, CheckCircle2, AlertTriangle, ArrowLeft, Megaphone, Users, Clock, ChevronRight, Info, TrendUp } from '../components/icons';
import { useApi } from '../lib/hooks';
import { ReceiptPhotoButton } from './receipts';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney, fmtTime, schoolToday } from '../lib/format';
import { tr, useT, type Key } from '../lib/i18n';
import { ParentSlips, SlipAlerts, SlipsTab } from './finance-slips';
import { ChecksTab, FlagChips, PaymentTrailModal, useAttentionFlags } from './finance/trail';
import { MpesaSetupTab } from './finance/mpesa-setup';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Progress, Select, Skeleton, Spinner, Stat, useToast, type Tone } from '../components/ui';

// ═════════════ Shared bits
// Label maps hold translation keys; the words are looked up at render time (tr), never at module load.
const METHOD_KEY: Record<string, Key> = { mpesa: 'method.mpesa', bank: 'method.bank', cash: 'method.cash', cheque: 'method.cheque' };
const METHOD = (m: string): string | undefined => (METHOD_KEY[m] ? tr(METHOD_KEY[m]) : undefined);
const METHODS = Object.keys(METHOD_KEY);
const STATUS_TONE: Record<string, Tone> = { confirmed: 'ok', pending: 'warn', failed: 'bad', unmatched: 'neutral', reversed: 'bad' };
const STATUS_KEY: Record<string, Key> = { confirmed: 'pay.confirmed', pending: 'pay.pending', failed: 'pay.failed', unmatched: 'pay.unmatched', reversed: 'pay.reversed', not_ours: 'fees.status.notOurs' };
const STATUS_LABEL = (s: string): string | undefined => (STATUS_KEY[s] ? tr(STATUS_KEY[s]) : undefined);
const REVERSAL_REASONS: { key: string; label: Key; hint: Key }[] = [
  { key: 'bounced_cheque', label: 'fees.rev.bounced', hint: 'fees.rev.bouncedHint' },
  { key: 'wrong_learner', label: 'fees.rev.wrongLearner', hint: 'fees.rev.wrongLearnerHint' },
  { key: 'duplicate', label: 'fees.rev.duplicate', hint: 'fees.rev.duplicateHint' },
  { key: 'data_entry', label: 'fees.rev.dataEntry', hint: 'fees.rev.dataEntryHint' },
  { key: 'other', label: 'fees.rev.other', hint: 'fees.rev.otherHint' },
];

function BalanceBadge({ balance, billed }: { balance: number; billed?: number }) {
  const t = useT();
  if (billed === 0) return <Badge>{t('fees.badge.noInvoice')}</Badge>;
  if (balance > 0) return <Badge tone="warn">{t('fees.badge.owes', { amount: fmtMoney(balance) })}</Badge>;
  if (balance < 0) return <Badge tone="brand">{t('fees.badge.credit', { amount: fmtMoney(-balance) })}</Badge>;
  return <Badge tone="ok">{t('fees.badge.fullyPaid')}</Badge>;
}

/** DELETE helper (the shared api client has no delete verb). */
async function apiDelete(path: string) {
  const res = await fetch(`/api${path}`, { method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json' } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? tr('fees.couldNotDelete'));
}

function errMsg(e: unknown): string | null {
  if (!(e instanceof Error)) return null;
  const fields = (e as any).fields;
  return fields && Object.keys(fields).length ? null : e.message;
}

/** Search-as-you-type learner picker backed by /finance/learners. */
function LearnerPicker({ value, onChange, error }: { value: any | null; onChange: (l: any | null) => void; error?: string }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const t = useT();
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const { data, loading } = useApi<any[]>(debounced.length >= 2 && !value ? `/finance/learners?q=${encodeURIComponent(debounced)}` : null);
  if (value)
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-surface-line bg-surface-sunken px-3 py-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{value.name}</p>
          <p className="text-xs text-ink-soft">{t('fees.lp.adm', { no: value.admissionNo })} · {value.className ?? t('fees.lp.noClass')} · <span className={value.balance > 0 ? 'text-warn' : 'text-ok'}>{value.balance > 0 ? t('fees.lp.owes', { amount: fmtMoney(value.balance) }) : t('fees.lp.noBalance')}</span></p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => onChange(null)}>{t('fees.lp.change')}</Button>
      </div>
    );
  return (
    <div>
      <div className="relative">
        <Search className="absolute left-3 top-3 h-4 w-4 text-ink-faint" />
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('fees.lp.placeholder')} className="pl-9" error={error} />
      </div>
      {error && <p className="caption-4 mt-1 text-bad">{error}</p>}
      {debounced.length >= 2 && (
        <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-surface-line">
          {loading && !data ? (
            <p className="p-3 text-sm text-ink-soft">{t('fees.lp.searching')}</p>
          ) : !data?.length ? (
            <p className="p-3 text-sm text-ink-soft">{t('fees.lp.noMatch', { q: debounced })}</p>
          ) : (
            data.slice(0, 12).map((l) => (
              <button key={l.id} type="button" onClick={() => onChange(l)} className="flex w-full items-center justify-between gap-3 border-b border-surface-line px-3 py-2 text-left last:border-0 hover:bg-surface-sunken">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{l.name}</span>
                  <span className="text-xs text-ink-soft">{t('fees.lp.adm', { no: l.admissionNo })} · {l.className ?? '—'}</span>
                </span>
                <span className={clsx('text-xs font-semibold money', l.balance > 0 ? 'text-warn' : 'text-ok')}>{l.balance > 0 ? fmtMoney(l.balance) : t('fees.lp.paid')}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ═════════════ Record payment (cash / bank / cheque / M-Pesa code)
function RecordPaymentModal({ open, onClose, learner, onDone }: { open: boolean; onClose: () => void; learner?: any | null; onDone?: (r: any) => void }) {
  const [student, setStudent] = useState<any | null>(null);
  const [f, setF] = useState({ amount: '', method: 'mpesa', reference: '', paidOn: '', payerName: '', note: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any | null>(null);
  const toast = useToast();
  const t = useT();
  useEffect(() => {
    if (!open) return;
    setStudent(learner ?? null);
    setF({ amount: learner?.balance > 0 ? String(Math.round(learner.balance)) : '', method: 'mpesa', reference: '', paidOn: schoolToday(), payerName: '', note: '' });
    setErr(null);
    setDone(null);
  }, [open, learner?.id]); // eslint-disable-line
  useEffect(() => {
    if (student && !learner && open) setF((x) => ({ ...x, amount: student.balance > 0 ? String(Math.round(student.balance)) : x.amount }));
  }, [student]); // eslint-disable-line
  const fe = (k: string) => fieldError(err, k);
  const refLabel = t(({ mpesa: 'fees.rp.refMpesa', bank: 'fees.rp.refBank', cheque: 'fees.rp.refCheque', cash: 'fees.referenceOptional' } as Record<string, Key>)[f.method]!);
  const submit = async () => {
    if (!student) return setErr(Object.assign(new Error(t('fees.rp.chooseLearner')), { fields: { studentId: [t('fees.rp.chooseLearner')] } }));
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>('/finance/payments', { studentId: student.id, amount: Number(f.amount), method: f.method, reference: f.reference || undefined, paidOn: f.paidOn || undefined, payerName: f.payerName || undefined, note: f.note || undefined });
      setDone({ ...r, amount: Number(f.amount), name: student.name });
      toast(t('fees.rp.receiptIssued', { no: r.receiptNo }));
      onDone?.(r);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={done ? t('fees.rp.titleDone') : t('fees.rp.title')}>
      {done ? (
        <div className="space-y-4 text-center">
          <CheckCircle2 weight="fill" className="mx-auto h-12 w-12 text-growth" />
          <div>
            <p className="heading-6">{t('fees.rp.received', { amount: fmtMoney(done.amount) })}</p>
            <p className="body-6 mt-1 text-ink-soft">{t('fees.rp.for', { name: done.name })} <span className="font-semibold text-ink">{done.receiptNo}</span></p>
            <p className="body-6 mt-1">{done.balance > 0 ? <>{t('fees.rp.balanceNow')} <span className="font-semibold text-warn">{fmtMoney(done.balance)}</span></> : done.balance < 0 ? <>{t('fees.rp.creditOf', { amount: fmtMoney(-done.balance) })}</> : <span className="font-semibold text-ok">{t('fees.rp.fullyPaid')}</span>}</p>
          </div>
          <div className="flex justify-center gap-2">
            <ReceiptButton paymentId={done.id} />
            <Button onClick={onClose}>{t('common.done')}</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {errMsg(err) && <Alert tone="bad">{errMsg(err)}</Alert>}
          <Field label={t('fees.learner')} error={undefined}>
            {learner ? <LearnerPicker value={student} onChange={() => {}} /> : <LearnerPicker value={student} onChange={setStudent} error={fe('studentId')} />}
          </Field>
          <div>
            <span className="label">{t('fees.rp.how')}</span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(['mpesa', 'bank', 'cash', 'cheque'] as const).map((m) => (
                <button key={m} type="button" onClick={() => setF({ ...f, method: m })} className={clsx('rounded-xl border px-2 py-2 text-sm font-semibold transition', f.method === m ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line hover:bg-surface-sunken')}>
                  {METHOD(m)}
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('fees.amountKes')} error={fe('amount')} hint={student?.balance > 0 ? t('fees.rp.balanceIs', { amount: fmtMoney(student.balance) }) : undefined}>
              <Input inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} placeholder="0" />
            </Field>
            <Field label={refLabel} error={fe('reference')}>
              <Input value={f.reference} onChange={(e) => setF({ ...f, reference: f.method === 'mpesa' ? e.target.value.toUpperCase() : e.target.value })} placeholder={f.method === 'mpesa' ? 'TLK4H2J9QX' : ''} />
            </Field>
            <Field label={t('fees.rp.dateReceived')} error={fe('paidOn')}>
              <Input type="date" max={schoolToday()} value={f.paidOn} onChange={(e) => setF({ ...f, paidOn: e.target.value })} />
            </Field>
            <Field label={t('fees.rp.paidBy')}>
              <Input value={f.payerName} onChange={(e) => setF({ ...f, payerName: e.target.value })} />
            </Field>
          </div>
          <Field label={t('fees.noteOptional')}>
            <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          <p className="caption-5 text-ink-soft">{t('fees.rp.smsHint')}</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
            <Button loading={busy} onClick={submit} disabled={!f.amount}>{t('fees.rp.save')}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ═════════════ M-Pesa STK Push flow (shared by staff and parents)
type StkState = { phase: 'form' } | { phase: 'waiting'; id: string; phone: string; started: number } | { phase: 'paid'; payment: any } | { phase: 'failed'; reason: string };

function MpesaFlow({ endpoint, extra, defaultAmount, defaultPhone, onPaid, onCancel, simulator }: { endpoint: string; extra?: object; defaultAmount?: number; defaultPhone?: string | null; onPaid?: (p: any) => void; onCancel?: () => void; simulator?: boolean }) {
  const [amount, setAmount] = useState(defaultAmount && defaultAmount > 0 ? String(Math.ceil(defaultAmount)) : '');
  const [phone, setPhone] = useState(defaultPhone ? defaultPhone.replace(/^254/, '0') : '');
  const [state, setState] = useState<StkState>({ phase: 'form' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const t = useT();
  const alive = useRef(true);
  useEffect(() => {
    // Set on every mount: React StrictMode mounts, unmounts and re-mounts in development.
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  useEffect(() => {
    if (state.phase !== 'waiting') return;
    let stop = false;
    const tick = async () => {
      if (stop || !alive.current) return;
      try {
        const p = await api.get<any>(`/finance/payments/${state.id}`);
        if (p.status === 'confirmed') {
          setState({ phase: 'paid', payment: p });
          onPaid?.(p);
          return;
        }
        if (p.status === 'failed') return setState({ phase: 'failed', reason: p.failureReason ?? t('mp.notCompletedReason') });
      } catch {
        /* keep polling through brief network blips */
      }
      if (Date.now() - state.started > 120_000) return setState({ phase: 'failed', reason: t('mp.timeout') });
      setTimeout(tick, 2000);
    };
    const timer = setTimeout(tick, 1500);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [state]); // eslint-disable-line

  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>(endpoint, { ...extra, amount: Number(amount), phone });
      setState({ phase: 'waiting', id: r.id, phone: r.phone, started: Date.now() });
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  if (state.phase === 'waiting')
    return (
      <div className="space-y-4 py-4 text-center" aria-live="polite">
        <div className="relative mx-auto h-16 w-16">
          <span className="absolute inset-0 animate-ping rounded-full bg-growth/20" />
          <span className="relative flex h-16 w-16 items-center justify-center rounded-full bg-growth-soft text-growth"><Smartphone className="h-7 w-7" /></span>
        </div>
        <div>
          <p className="heading-6">{t('mp.check')}</p>
          <p className="body-6 mt-1 text-ink-soft">{t('mp.sentA')} <span className="money font-semibold text-ink">{fmtMoney(Number(amount))}</span> {t('mp.sentB', { phone: state.phone.replace(/^254/, '0') })}</p>
          {simulator && <p className="caption-5 mt-2 text-ink-faint">{t('mp.demo')}</p>}
        </div>
        <p className="caption-5 text-ink-soft">{t('mp.waiting')}</p>
      </div>
    );
  if (state.phase === 'paid')
    return (
      <div className="space-y-4 py-2 text-center">
        <CheckCircle2 weight="fill" className="mx-auto h-14 w-14 text-growth" />
        <div>
          <p className="heading-6">{t('mp.paid')}</p>
          <p className="body-6 mt-1 text-ink-soft">{t('mp.received', { amount: fmtMoney(state.payment.amount), ref: state.payment.reference })}</p>
          <p className="body-6 mt-1">{t('mp.receiptNo')} <span className="font-semibold">{state.payment.receiptNo}</span>{state.payment.balance != null && <> · {state.payment.balance > 0 ? t('mp.balance', { amount: fmtMoney(state.payment.balance) }) : t('mp.fullyPaid')}</>}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <ReceiptButton paymentId={state.payment.id} label={t('mp.receipt')} />
          {onCancel && <Button onClick={onCancel}>{t('common.done')}</Button>}
        </div>
      </div>
    );
  if (state.phase === 'failed')
    return (
      <div className="space-y-4 py-2 text-center">
        <AlertTriangle weight="fill" className="mx-auto h-12 w-12 text-bad" />
        <div>
          <p className="heading-6">{t('mp.notCompleted')}</p>
          <p className="body-6 mt-1 text-ink-soft">{state.reason}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          {onCancel && <Button variant="secondary" onClick={onCancel}>{t('common.close')}</Button>}
          <Button onClick={() => setState({ phase: 'form' })}>{t('common.tryAgain')}</Button>
        </div>
      </div>
    );
  return (
    <div className="space-y-4">
      {errMsg(err) && <Alert tone="bad">{errMsg(err)}</Alert>}
      <Field label={t('mp.amount')} error={fieldError(err, 'amount')} hint={defaultAmount && defaultAmount > 0 ? t('mp.balanceHint', { amount: fmtMoney(defaultAmount) }) : undefined}>
        <Input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} placeholder="0" className="text-lg font-semibold" />
      </Field>
      <Field label={t('mp.phone')} error={fieldError(err, 'phone')} hint={t('mp.phoneHint')}>
        <Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && <Button variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>}
        <Button loading={busy} disabled={!amount || !phone} onClick={send} className="bg-growth hover:bg-growth/90">
          <Smartphone className="h-4 w-4" /> {t('mp.send')}
        </Button>
      </div>
    </div>
  );
}

function MpesaModal({ open, onClose, learner, onDone, simulator }: { open: boolean; onClose: () => void; learner?: any | null; onDone?: () => void; simulator?: boolean }) {
  const [student, setStudent] = useState<any | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const t = useT();
  useEffect(() => {
    if (open) setStudent(learner ?? null);
  }, [open, learner?.id]); // eslint-disable-line
  useEffect(() => {
    if (!student) return setPhone(null);
    if (student.mpesaPhone !== undefined) return setPhone(student.mpesaPhone);
    let off = false;
    api.get<any>(`/finance/learners/${student.id}`).then((r) => !off && setPhone(r.guardian?.mpesaPhone ?? null)).catch(() => {});
    return () => void (off = true);
  }, [student]);
  return (
    <Modal open={open} onClose={onClose} title={t('fees.mm.title')}>
      <div className="space-y-4">
        {!learner && <Field label={t('fees.learner')}><LearnerPicker value={student} onChange={setStudent} /></Field>}
        {learner && <p className="text-sm text-ink-soft">{t('fees.mm.for')} <span className="font-medium text-ink">{learner.name}</span></p>}
        {student && (
          <MpesaFlow
            key={`${student.id}-${phone ?? ''}`}
            endpoint="/finance/mpesa/stk"
            extra={{ studentId: student.id }}
            defaultAmount={student.balance}
            defaultPhone={phone}
            onPaid={() => onDone?.()}
            onCancel={onClose}
            simulator={simulator}
          />
        )}
      </div>
    </Modal>
  );
}

// ═════════════ Receipt
function ReceiptButton({ paymentId, label }: { paymentId: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const t = useT();
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}><Receipt className="h-4 w-4" /> {label ?? t('mp.receipt')}</Button>
      <ReceiptModal id={open ? paymentId : null} onClose={() => setOpen(false)} />
    </>
  );
}

function ReceiptModal({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged?: () => void }) {
  const { data, error, loading, reload } = useApi<any>(id ? `/finance/payments/${id}` : null);
  const [reversing, setReversing] = useState(false);
  const reversed = data?.status === 'reversed';
  const t = useT();
  return (
    <Modal open={!!id} onClose={onClose} title={t('mp.receipt')}>
      {error ? (
        <ErrorState error={error} />
      ) : loading || !data ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="print-area space-y-4">
          <div className="text-center">
            <p className="title-2 font-semibold">{data.school}</p>
            <p className="eyebrow mt-1 text-ink-soft">{t('fees.rc.official')}</p>
          </div>
          <div className="relative overflow-hidden rounded-2xl border border-surface-line p-4">
            {reversed && (
              <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <span className="-rotate-12 select-none rounded-xl border-4 border-bad/40 px-4 py-1 text-4xl font-bold tracking-[0.2em] text-bad/30 sm:text-5xl">{t('fees.rc.stamp')}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-ink-soft">{t('fees.rc.no')}</span>
              <span className="font-mono font-semibold">{data.receiptNo ?? '—'}</span>
            </div>
            <p className={clsx('money my-3 text-center text-3xl font-semibold', reversed && 'text-ink-faint line-through')}>{fmtMoney(data.amount)}</p>
            <dl className="grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-ink-soft">{t('fees.learner')}</dt><dd className="text-right font-medium">{data.studentName ?? '—'}</dd>
              <dt className="text-ink-soft">{t('fees.rc.admNo')}</dt><dd className="text-right">{data.admissionNo ?? '—'}</dd>
              <dt className="text-ink-soft">{t('fees.class')}</dt><dd className="text-right">{data.className ?? '—'}</dd>
              <dt className="text-ink-soft">{t('fees.method')}</dt><dd className="text-right">{data.methodLabel}</dd>
              <dt className="text-ink-soft">{t('fees.reference')}</dt><dd className="text-right font-mono">{data.reference ?? '—'}</dd>
              <dt className="text-ink-soft">{t('fees.date')}</dt><dd className="text-right">{data.paidAt ? `${fmtDate(data.paidAt, { day: 'numeric', month: 'short', year: 'numeric' })} ${fmtTime(data.paidAt)}` : '—'}</dd>
              {data.recordedBy && <><dt className="text-ink-soft">{t('fees.rc.receivedBy')}</dt><dd className="text-right">{data.recordedBy}</dd></>}
              <dt className="text-ink-soft">{t('fees.status')}</dt><dd className="text-right"><Badge tone={STATUS_TONE[data.status]}>{STATUS_LABEL(data.status)}</Badge></dd>
              {data.balance != null && <><dt className="text-ink-soft">{t('fees.rp.balanceNow')}</dt><dd className="money text-right font-semibold">{data.balance > 0 ? fmtMoney(data.balance) : data.balance < 0 ? t('fees.badge.credit', { amount: fmtMoney(-data.balance) }) : t('fees.badge.fullyPaid')}</dd></>}
            </dl>
          </div>
          {data.reversal && (
            <div className={clsx('rounded-2xl px-4 py-3 text-sm', data.reversal.status === 'pending' ? 'bg-amber-50 text-amber-900' : 'bg-red-50 text-red-900')}>
              <p className="font-semibold">
                {data.reversal.status === 'pending' ? t('fees.rc.pendingRev') : `${t('pay.reversed')}${data.reversal.reversalNo ? ` · ${data.reversal.reversalNo}` : ''}`}
                {data.reversal.decidedAt && data.reversal.status === 'approved' && <span className="font-normal"> {t('fees.rc.on', { date: fmtDate(data.reversal.decidedAt, { day: 'numeric', month: 'short', year: 'numeric' }) })}</span>}
              </p>
              <p className="mt-0.5">{data.reversal.reasonLabel}{data.reversal.reason ? `: ${data.reversal.reason}` : ''}</p>
              {data.reversal.requestedBy && <p className="caption-5 mt-1 opacity-80">{t('fees.rc.requestedBy', { name: data.reversal.requestedBy })}{data.reversal.decidedBy && data.reversal.status === 'approved' && data.reversal.decidedBy !== data.reversal.requestedBy ? ` · ${t('fees.rc.approvedBy', { name: data.reversal.decidedBy })}` : ''}</p>}
              {data.reversal.newReceiptNo && <p className="caption-5 mt-1">{t('fees.rc.reRecorded', { name: data.reversal.reassignToName, no: data.reversal.newReceiptNo })}</p>}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2 print:hidden">
            {data.canReverse && <Button variant="ghost" className="mr-auto text-bad" onClick={() => setReversing(true)}><ArrowCounterClockwise className="h-4 w-4" /> {t('fees.rc.reverse')}</Button>}
            <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> {t('fees.print')}</Button>
            <Button onClick={onClose}>{t('common.close')}</Button>
          </div>
          <ReverseModal payment={reversing ? data : null} onClose={() => setReversing(false)} onDone={() => { setReversing(false); reload(); onChanged?.(); }} />
        </div>
      )}
    </Modal>
  );
}

// ═════════════ Reversals & refunds
function ReverseModal({ payment, onClose, onDone }: { payment: any | null; onClose: () => void; onDone: () => void }) {
  const [reasonCode, setReasonCode] = useState('bounced_cheque');
  const [reason, setReason] = useState('');
  const [student, setStudent] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const toast = useToast();
  const t = useT();
  useEffect(() => {
    setReasonCode(payment?.method === 'cheque' ? 'bounced_cheque' : payment?.method === 'mpesa' ? 'duplicate' : 'data_entry');
    setReason('');
    setStudent(null);
    setErr(null);
  }, [payment]);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>(`/finance/payments/${payment.id}/reverse`, { reasonCode, reason, reassignToStudentId: reasonCode === 'wrong_learner' ? student?.id : undefined });
      toast(r.message ?? t('fees.rv.toast'));
      onDone();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const hintKey = REVERSAL_REASONS.find((r) => r.key === reasonCode)?.hint;
  const hint = hintKey ? t(hintKey) : undefined;
  return (
    <Modal open={!!payment} onClose={onClose} title={t('fees.rv.title')}>
      {payment && (
        <div className="space-y-4">
          {errMsg(err) && <Alert tone="bad">{errMsg(err)}</Alert>}
          <div className="flex min-w-0 items-center gap-3 rounded-2xl bg-surface-sunken px-4 py-3">
            <ArrowCounterClockwise className="h-5 w-5 shrink-0 text-bad" />
            <div className="min-w-0 flex-1">
              <p className="money text-sm font-semibold">{fmtMoney(payment.amount)} · {payment.methodLabel}{payment.reference ? ` · ${payment.reference}` : ''}</p>
              <p className="caption-5 truncate text-ink-soft">{payment.receiptNo} · {payment.studentName}</p>
            </div>
          </div>
          <p className="body-6 text-ink-soft">{t('fees.rv.explain')}</p>
          <Field label={t('fees.rv.what')}>
            <div className="grid gap-2 sm:grid-cols-2">
              {REVERSAL_REASONS.map((r) => (
                <button key={r.key} type="button" onClick={() => setReasonCode(r.key)}
                  className={clsx('rounded-xl border px-3 py-2 text-left text-sm transition', reasonCode === r.key ? 'border-brand bg-brand-soft font-semibold text-brand' : 'border-surface-line hover:border-ink/20')}>
                  {t(r.label)}
                </button>
              ))}
            </div>
          </Field>
          {hint && <p className="caption-5 -mt-2 text-ink-soft">{hint}</p>}
          {reasonCode === 'wrong_learner' && (
            <Field label={t('fees.rv.moveTo')} error={fieldError(err, 'reassignToStudentId')}><LearnerPicker value={student} onChange={setStudent} /></Field>
          )}
          <Field label={t('fees.rv.note')} error={fieldError(err, 'reason')}>
            <textarea className="input min-h-[80px] text-sm" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder={reasonCode === 'bounced_cheque' ? t('fees.rv.phCheque') : t('fees.rv.ph')} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="danger" loading={busy} disabled={reason.trim().length < 3 || (reasonCode === 'wrong_learner' && !student)} onClick={submit}>
              {reasonCode === 'wrong_learner' ? t('fees.rv.reassign') : t('fees.rc.reverse')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function RefundModal({ open, learner, credit, onClose, onDone }: { open: boolean; learner: any; credit: number; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ amount: '', method: 'mpesa', reference: '', paidTo: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const toast = useToast();
  const t = useT();
  useEffect(() => {
    if (open) {
      setForm({ amount: String(credit), method: 'mpesa', reference: '', paidTo: '', reason: '' });
      setErr(null);
    }
  }, [open, credit]);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>(`/finance/learners/${learner.id}/refunds`, { ...form, amount: Number(form.amount) });
      toast(t('fees.rf.toast', { no: r.refundNo }));
      onDone();
      onClose();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('fees.rf.title')}>
      <div className="space-y-4">
        {errMsg(err) && <Alert tone="bad">{errMsg(err)}</Alert>}
        <p className="body-6 text-ink-soft">{learner?.name} {t('fees.rf.has')} <span className="money font-semibold text-ink">{fmtMoney(credit)}</span> {t('fees.rf.inCredit')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('fees.amount')} error={fieldError(err, 'amount')}><Input inputMode="decimal" value={form.amount} onChange={set('amount')} /></Field>
          <Field label={t('fees.rf.paidOutBy')}>
            <Select value={form.method} onChange={set('method')}>{METHODS.map((k) => <option key={k} value={k}>{METHOD(k)}</option>)}</Select>
          </Field>
          <Field label={form.method === 'cash' ? t('fees.referenceOptional') : t('fees.reference')} error={fieldError(err, 'reference')}><Input value={form.reference} onChange={set('reference')} placeholder={form.method === 'mpesa' ? t('fees.rp.refMpesa') : form.method === 'cheque' ? t('fees.rp.refCheque') : t('fees.rf.phSlip')} /></Field>
          <Field label={t('fees.rf.paidTo')}><Input value={form.paidTo} onChange={set('paidTo')} placeholder={learner?.guardianName ?? t('fees.rf.phGuardian')} /></Field>
        </div>
        <Field label={t('fees.reason')} error={fieldError(err, 'reason')}><Input value={form.reason} onChange={set('reason')} placeholder={t('fees.rf.phReason')} /></Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={busy} disabled={!(Number(form.amount) > 0) || form.reason.trim().length < 3} onClick={submit}>{t('fees.rf.record')}</Button>
        </div>
      </div>
    </Modal>
  );
}

function AdjustmentsTab() {
  const { data, error, loading, reload } = useApi<any>('/finance/reversals');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const t = useT();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  const pending = data.reversals.filter((r: any) => r.status === 'pending');
  const history = data.reversals.filter((r: any) => r.status !== 'pending');
  const decide = async (id: string, action: 'approve' | 'reject') => {
    setBusy(id + action);
    try {
      await api.post(`/finance/reversals/${id}/${action}`, {});
      toast(action === 'approve' ? t('fees.adj.approved') : t('fees.adj.declined'));
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const toggle = async (v: boolean) => {
    try {
      await api.put('/finance/settings', { reversalNeedsApproval: v });
      toast(v ? t('fees.adj.needOn') : t('fees.adj.needOff'));
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  const row = (r: any) => (
    <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
      <button onClick={() => setReceipt(r.paymentId)} className="min-w-0 flex-1 text-left">
        <p className="text-sm font-medium"><span className="money">{fmtMoney(r.amount)}</span> · {r.studentName}</p>
        <p className="caption-5 truncate text-ink-soft">{r.receiptNo} · {r.reasonLabel}: {r.reason}</p>
        <p className="caption-5 text-ink-faint">
          {r.requestedBy ?? t('fees.adj.someone')} · {fmtDate(r.requestedAt)}
          {r.reassignToName && ` · ${t('fees.adj.to', { name: r.reassignToName })}`}
          {r.status === 'approved' && r.reversalNo && ` · ${r.reversalNo}`}
          {r.status === 'rejected' && r.decidedBy && ` · ${t('fees.adj.declinedBy', { name: r.decidedBy })}`}
        </p>
      </button>
      <div className="flex shrink-0 items-center gap-2">
        {r.status === 'pending' ? (
          r.canDecide ? (
            <>
              <Button size="sm" variant="secondary" loading={busy === r.id + 'reject'} onClick={() => decide(r.id, 'reject')}>{t('fees.adj.decline')}</Button>
              <Button size="sm" loading={busy === r.id + 'approve'} onClick={() => decide(r.id, 'approve')}>{t('fees.adj.approve')}</Button>
            </>
          ) : r.isMine ? (
            <Button size="sm" variant="ghost" loading={busy === r.id + 'reject'} onClick={() => decide(r.id, 'reject')}>{t('fees.adj.withdraw')}</Button>
          ) : <Badge tone="warn">{t('pay.pending')}</Badge>
        ) : <Badge tone={r.status === 'approved' ? 'bad' : 'neutral'}>{r.status === 'approved' ? t('pay.reversed') : t('fees.adj.declinedBadge')}</Badge>}
      </div>
    </li>
  );
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <div className="space-y-5 lg:col-span-2">
        <Card title={t('fees.adj.waitingTitle')} subtitle={data.settings.reversalNeedsApproval ? t('fees.adj.subOn') : t('fees.adj.subOff')}>
          {pending.length === 0 ? <EmptyState icon={<CheckCircle2 />} title={t('fees.adj.nothingWaiting')} description={t('fees.adj.nothingWaitingDesc')} /> : <ul className="divide-y divide-surface-line">{pending.map(row)}</ul>}
        </Card>
        <Card title={t('fees.adj.history')} subtitle={t('fees.adj.historySub')}>
          {history.length === 0 ? <EmptyState icon={<ArrowCounterClockwise />} title={t('fees.adj.none')} description={t('fees.adj.noneDesc')} /> : <ul className="divide-y divide-surface-line">{history.map(row)}</ul>}
        </Card>
      </div>
      <div className="space-y-5">
        {data.canManage && (
          <Card title={t('fees.adj.second')}>
            <label className="flex cursor-pointer items-start gap-3 p-4 sm:p-5">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-brand" checked={data.settings.reversalNeedsApproval} onChange={(e) => toggle(e.target.checked)} />
              <span className="body-6 text-ink-soft"><span className="block font-semibold text-ink">{t('fees.adj.require')}</span>{t('fees.adj.requireHint')}</span>
            </label>
          </Card>
        )}
        <Card title={t('fees.adj.refunds')} subtitle={t('fees.adj.refundsSub')}>
          {data.refunds.length === 0 ? <EmptyState icon={<HandCoins />} title={t('fees.adj.noRefunds')} description={t('fees.adj.noRefundsDesc')} /> : (
            <ul className="divide-y divide-surface-line">
              {data.refunds.map((f: any) => (
                <li key={f.id}>
                  <Link to={`/app/finance/learners/${f.studentId}`} className="flex min-w-0 items-center gap-3 px-4 py-3 hover:bg-surface-sunken/60 sm:px-5">
                    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{f.studentName}</span><span className="caption-5 block truncate text-ink-soft">{f.refundNo} · {METHOD(f.method)}{f.reference ? ` · ${f.reference}` : ''}</span></span>
                    <span className="money shrink-0 text-sm font-semibold">{fmtMoney(f.amount)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <ReceiptModal id={receipt} onClose={() => setReceipt(null)} onChanged={reload} />
    </div>
  );
}

// ═════════════ Finance page
// The first five are the everyday ones; the rest sit under "More" so a phone shows one short row.
const TABS = [
  { key: 'overview', label: 'fees.tab.overview' },
  { key: 'checks', label: 'trail.tab' },
  { key: 'slips', label: 'slip.tab' },
  { key: 'learners', label: 'fees.tab.learners' },
  { key: 'payments', label: 'fees.tab.payments' },
  { key: 'unmatched', label: 'fees.tab.unmatched' },
  { key: 'structures', label: 'fees.tab.structures' },
  { key: 'expenses', label: 'fees.tab.expenses' },
  { key: 'adjustments', label: 'fees.tab.adjustments' },
  { key: 'mpesa', label: 'mpesa.tab' },
] as const satisfies readonly { key: string; label: Key }[];
const MAIN_TABS = 5;
const PHONE_TABS = 2;

export function FinancePage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const canView = can('finance.view');
  const visible = TABS.filter((t) => (canView || !['overview', 'expenses'].includes(t.key)) && (t.key !== 'mpesa' || can('finance.manage')));
  const tab = visible.find((t) => t.key === params.get('tab'))?.key ?? visible[0].key;
  const opts = useApi<any>('/finance/options');
  const [modal, setModal] = useState<null | 'pay' | 'mpesa' | 'remind' | 'bank'>(null);
  const t = useT();
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const simulator = opts.data?.mpesa === 'simulator';
  return (
    <div>
      <PageHeader
        eyebrow={t('fees.eyebrow')}
        title={t('fees.pageTitle')}
        description={t('fees.description')}
        actions={
          <>
            {can('finance.manage', 'finance.collect') && opts.data?.canSms && <Button variant="secondary" onClick={() => setModal('remind')}><Megaphone className="h-4 w-4" /> {t('fees.reminders')}</Button>}
            {can('finance.collect') && <Button variant="secondary" onClick={() => setModal('mpesa')}><Smartphone className="h-4 w-4" /> {t('fees.requestMpesa')}</Button>}
            {can('finance.collect') && <Button variant="secondary" onClick={() => setModal('bank')}><Bank className="h-4 w-4" /> {t('bank.button')}</Button>}
            {can('finance.collect') && <Button onClick={() => setModal('pay')}><Plus className="h-4 w-4" /> {t('fees.recordPayment')}</Button>}
          </>
        }
      />
      {simulator && (
        <div className="mb-4 flex items-start gap-2 rounded-xl bg-sky-soft px-4 py-2.5 text-sm text-ink">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
          <span>{t('fees.demoBanner')}</span>
        </div>
      )}
      <SlipAlerts key={`slip-alerts-${version}`} />
      <FinanceTabs tabs={visible} tab={tab} onPick={(k) => setParams({ tab: k }, { replace: true })} />
      <div key={version}>
        {tab === 'overview' && <OverviewTab onRemind={() => setModal('remind')} />}
        {tab === 'learners' && <LearnersTab classes={opts.data?.classes ?? []} simulator={simulator} />}
        {tab === 'payments' && <PaymentsTab />}
        {tab === 'structures' && <StructuresTab opts={opts.data} />}
        {tab === 'expenses' && <ExpensesTab />}
        {tab === 'unmatched' && <UnmatchedTab />}
        {tab === 'adjustments' && <AdjustmentsTab />}
        {tab === 'slips' && <SlipsTab />}
        {tab === 'checks' && <ChecksTab />}
        {tab === 'mpesa' && <MpesaSetupTab />}
      </div>
      <RecordPaymentModal open={modal === 'pay'} onClose={() => setModal(null)} onDone={bump} />
      <MpesaModal open={modal === 'mpesa'} onClose={() => setModal(null)} onDone={bump} simulator={simulator} />
      <RemindersModal open={modal === 'remind'} onClose={() => setModal(null)} classes={opts.data?.classes ?? []} />
      <BankImportModal open={modal === 'bank'} onClose={() => setModal(null)} onDone={bump} />
    </div>
  );
}

function FinanceTabs({ tabs, tab, onPick }: { tabs: readonly (typeof TABS)[number][]; tab: string; onPick: (key: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  // Phones show the first two tabs (slips waiting are also announced above the tabs); wider screens show MAIN_TABS. Everything else is under "More".
  const main = tabs.slice(0, MAIN_TABS);
  const phoneOnlyMore = tabs.slice(PHONE_TABS, MAIN_TABS);
  const more = tabs.slice(MAIN_TABS);
  const inMore = more.find((x) => x.key === tab);
  const inPhoneMore = phoneOnlyMore.find((x) => x.key === tab) ?? inMore;
  const base = '-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition';
  const on = 'border-brand text-brand';
  const off = 'border-transparent text-ink-soft hover:text-ink';
  const item = (x: (typeof TABS)[number], extra?: string) => (
    <button
      key={x.key}
      role="menuitem"
      onClick={() => {
        onPick(x.key);
        setOpen(false);
      }}
      className={clsx('block w-full rounded-lg px-3 py-2.5 text-left text-sm hover:bg-surface-sunken', tab === x.key ? 'font-semibold text-brand' : 'text-ink', extra)}
    >
      {t(x.label)}
    </button>
  );
  return (
    <div className="relative mb-5 flex items-end gap-1 border-b border-surface-line">
      <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist">
        {main.map((x, i) => (
          <button key={x.key} role="tab" aria-selected={tab === x.key} onClick={() => onPick(x.key)} className={clsx(base, tab === x.key ? on : off, i >= PHONE_TABS && 'hidden sm:block')}>
            {t(x.label)}
          </button>
        ))}
      </div>
      {(more.length > 0 || phoneOnlyMore.length > 0) && (
        <div ref={ref} className={clsx('relative shrink-0', more.length === 0 && 'sm:hidden')}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className={clsx(base, 'flex items-center gap-1', inPhoneMore ? on : off, inMore ? 'sm:border-brand sm:text-brand' : 'sm:border-transparent sm:text-ink-soft')}
          >
            <span className="sm:hidden">{inPhoneMore ? t(inPhoneMore.label) : t('fees.tab.more')}</span>
            <span className="hidden sm:inline">{inMore ? t(inMore.label) : t('fees.tab.more')}</span>
            <CaretDown className="h-3.5 w-3.5" weight="bold" />
          </button>
          {open && (
            <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-56 animate-rise rounded-2xl border border-surface-line bg-white p-1 shadow-pop">
              {phoneOnlyMore.map((x) => item(x, 'sm:hidden'))}
              {more.map((x) => item(x))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ═════════════ Bank statement import
type BankRow = { date: string; amount: number; reference: string; description: string; payerName: string };
const bankNorm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
const BANK_COLS: Record<keyof BankRow | 'credit' | 'debit', string[]> = {
  date: ['date', 'transactiondate', 'transdate', 'txndate', 'valuedate', 'postingdate', 'bookingdate', 'trandate'],
  credit: ['credit', 'credits', 'creditamount', 'moneyin', 'deposit', 'deposits', 'paidin', 'cr'],
  debit: ['debit', 'debits', 'debitamount', 'moneyout', 'withdrawal', 'withdrawals', 'paidout', 'dr'],
  amount: ['amount', 'amountkes', 'transactionamount', 'value'],
  reference: ['reference', 'ref', 'refno', 'referenceno', 'referencenumber', 'transactionid', 'transactionref', 'transactionreference', 'txnid', 'txnref', 'receiptno', 'chequeno', 'bankreference', 'customerreference'],
  description: ['description', 'narration', 'narrative', 'details', 'particulars', 'transactiondetails', 'remarks', 'memo'],
  payerName: ['payer', 'payername', 'name', 'customername', 'depositor', 'depositorname', 'paidby', 'sender', 'sendername'],
};
const bankMoney = (s: string | undefined) => {
  const v = (s ?? '').trim();
  if (!v) return null;
  const n = Number(v.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n)) return null;
  return /^\(|^-|\)$|dr$/i.test(v) ? -n : n;
};

/** Statement text → rows. Skips bank preamble lines above the heading row. */
function parseStatement(text: string): BankRow[] | null {
  const table = parseTable(text);
  for (let h = 0; h < Math.min(table.length, 15); h++) {
    const col: Partial<Record<keyof typeof BANK_COLS, number>> = {};
    table[h].forEach((cell, i) => {
      const n = bankNorm(cell);
      const k = (Object.keys(BANK_COLS) as (keyof typeof BANK_COLS)[]).find((k) => col[k] === undefined && BANK_COLS[k].includes(n));
      if (k) col[k] = i;
    });
    if ((col.amount === undefined && col.credit === undefined) || (col.reference === undefined && col.description === undefined)) continue;
    const cell = (r: string[], k: keyof typeof BANK_COLS) => (col[k] === undefined ? '' : (r[col[k]!] ?? '').trim());
    return table.slice(h + 1).map((r) => {
      const credit = bankMoney(cell(r, 'credit'));
      const debit = bankMoney(cell(r, 'debit'));
      const amount = col.credit !== undefined ? (credit ? Math.abs(credit) : debit ? -Math.abs(debit) : 0) : (bankMoney(cell(r, 'amount')) ?? 0);
      return { date: cell(r, 'date'), amount, reference: cell(r, 'reference'), description: cell(r, 'description'), payerName: cell(r, 'payerName') };
    });
  }
  return null;
}

const BANK_WHY: Record<string, Key> = {
  'Not a credit': 'bank.why.notCredit',
  'No reference': 'bank.why.noRef',
  'Date not recognised': 'bank.why.date',
  'No date': 'bank.why.date',
  'Already recorded': 'bank.why.recorded',
  'Repeated in this file': 'bank.why.repeated',
  'Several admission numbers': 'bank.why.several',
  'Name fits several learners': 'bank.why.several',
  'No admission number or name found': 'bank.why.none',
  'Recorded from a deposit slip': 'slip.bankWhy',
};

function BankImportModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [rows, setRows] = useState<BankRow[]>([]);
  const [check, setCheck] = useState<any | null>(null);
  const [chosen, setChosen] = useState<Record<number, any>>({});
  const [picking, setPicking] = useState<number | null>(null);
  const [result, setResult] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setText(''); setRows([]); setCheck(null); setChosen({}); setPicking(null); setResult(null); setError(null);
  }, [open]);

  const load = async (file: File) => {
    if (/\.xls$/i.test(file.name)) return setError(t('bank.oldExcel'));
    setError(null);
    try {
      setText(/\.xlsx$/i.test(file.name) ? await xlsxToTsv(file) : await file.text());
    } catch {
      setError(t('bank.badExcel'));
    }
  };
  const runCheck = async () => {
    const parsed = parseStatement(text);
    if (!parsed?.length) return setError(t('bank.noColumns'));
    if (parsed.length > 1000) return setError(t('bank.tooMany'));
    setBusy(true); setError(null);
    try {
      setRows(parsed);
      setCheck(await api.post<any>('/finance/bank-import', { rows: parsed }));
      setChosen({}); setPicking(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const toPost = check ? check.rows.filter((r: any) => (r.status === 'matched' || r.status === 'unmatched') && (chosen[r.row] || r.status === 'matched')).length : 0;
  const post = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.post<any>('/finance/bank-import', { dryRun: false, rows: rows.map((x, i) => ({ ...x, studentId: chosen[i + 1]?.id ?? null })) });
      setResult(r);
      toast(t('bank.posted', { n: r.summary.posted }));
      onDone();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const chip = (r: any) =>
    r.status === 'matched' ? <Badge tone="ok">{t('bank.matched')}</Badge>
    : r.status === 'unmatched' ? <Badge tone="warn">{t('bank.needsLearner')}</Badge>
    : r.status === 'duplicate' ? <Badge tone="neutral">{t('bank.duplicate')}</Badge>
    : <Badge tone="neutral">{t('bank.skipped')}</Badge>;

  const s = check?.summary;
  return (
    <Modal open={open} onClose={onClose} title={t('bank.button')} wide>
      {result ? (
        <div className="space-y-4 text-center">
          <CheckCircle2 weight="fill" className="mx-auto h-12 w-12 text-growth" />
          <p className="heading-6">{t('bank.posted', { n: result.summary.posted })}</p>
          {result.summary.unmatched > 0 && <p className="body-6 text-ink-soft">{t('bank.leftOver', { n: result.summary.unmatched })}</p>}
          <div className="flex justify-center gap-2">
            {result.summary.unmatched > 0 && <Button variant="secondary" onClick={() => { setCheck(result); setResult(null); setChosen({}); }}>{t('bank.back')}</Button>}
            <Button onClick={onClose}>{t('common.done')}</Button>
          </div>
        </div>
      ) : !check ? (
        <div className="space-y-3">
          <p className="body-6 text-ink-soft">{t('bank.intro')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => fileRef.current?.click()}><UploadSimple className="h-4 w-4" /> {t('bank.upload')}</Button>
            <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,text/csv,.xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f); e.target.value = ''; }} />
          </div>
          <textarea
            value={text}
            onChange={(e) => { setText(e.target.value); setError(null); }}
            placeholder={t('bank.paste')}
            aria-label={t('bank.paste')}
            rows={6}
            className="w-full rounded-xl border border-surface-line bg-white p-3 font-mono text-xs outline-none focus:border-brand focus:ring-4 focus:ring-brand/15"
          />
          <p className="caption-5 text-ink-faint">{t('bank.columns')}</p>
          {error && <Alert tone="bad">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
            <Button loading={busy} disabled={!text.trim()} onClick={runCheck}>{t('bank.check')}</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            <Badge tone="ok">{t('bank.matched')} {s.matched}</Badge>
            {s.unmatched > 0 && <Badge tone="warn">{t('bank.needsLearner')} {s.unmatched}</Badge>}
            {s.duplicate > 0 && <Badge>{t('bank.duplicate')} {s.duplicate}</Badge>}
            {s.ignored > 0 && <Badge>{t('bank.skipped')} {s.ignored}</Badge>}
          </div>
          <ul className="max-h-[55vh] divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
            {check.rows.map((r: any) => {
              const pick = chosen[r.row];
              const learner = pick ?? r.learner;
              const canPick = !r.posted && (r.status === 'matched' || r.status === 'unmatched');
              return (
                <li key={r.row} className={clsx('px-3 py-2.5', (r.status === 'duplicate' || r.status === 'ignored') && 'opacity-60')}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{r.description || r.payerName || r.reference || '—'}</p>
                      <p className="truncate text-xs text-ink-soft">{[r.date ? fmtDate(r.date) : null, r.reference, r.payerName && r.description ? r.payerName : null].filter(Boolean).join(' · ')}</p>
                    </div>
                    <span className={clsx('money shrink-0 text-sm font-semibold', r.amount > 0 ? 'text-ink' : 'text-ink-faint')}>{fmtMoney(r.amount)}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    {pick ? <Badge tone="ok">{t('bank.matched')}</Badge> : chip(r)}
                    {learner && (r.status === 'matched' || pick) ? (
                      <span className="text-xs">
                        <span className="font-semibold">{learner.name}</span> · {t('fees.lp.adm', { no: learner.admissionNo })}
                        {!pick && r.matchedBy === 'name' && <span className="text-ink-soft"> · {t('bank.byName')}</span>}
                        {!pick && r.confidence === 'medium' && <span className="text-warn"> · {t('bank.check2')}</span>}
                      </span>
                    ) : r.reason ? (
                      <span className="text-xs text-ink-soft">{BANK_WHY[r.reason] ? t(BANK_WHY[r.reason]) : r.reason}</span>
                    ) : null}
                    {canPick && picking !== r.row && (
                      <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPicking(r.row)}>{learner && (r.status === 'matched' || pick) ? t('bank.change') : t('bank.choose')}</Button>
                    )}
                  </div>
                  {picking === r.row && (
                    <div className="mt-2">
                      <LearnerPicker value={null} onChange={(l) => { if (l) setChosen((c) => ({ ...c, [r.row]: l })); setPicking(null); }} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {toPost === 0 && <p className="caption-5 text-ink-soft">{t('bank.nothing')}</p>}
          {error && <Alert tone="bad">{error}</Alert>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => { setCheck(null); setError(null); }}>{t('bank.back')}</Button>
            <Button loading={busy} disabled={toPost === 0} onClick={post}>{toPost === 1 ? t('bank.postOne') : t('bank.post', { n: toPost })}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───── Overview
function OverviewTab({ onRemind }: { onRemind: () => void }) {
  const { data: d, error, loading, reload } = useApi<any>('/finance/summary', { live: true });
  const t = useT();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !d) return <Spinner />;
  if (!d.billed && !d.collected)
    return (
      <Card>
        <EmptyState icon={<Wallet />} title={t('fees.ov.empty')} description={t('fees.ov.emptyDesc')} action={<Link to="?tab=structures"><Button>{t('fees.ov.setUp')}</Button></Link>} />
      </Card>
    );
  const methodTotal = d.byMethod.reduce((a: number, b: any) => a + b.amount, 0);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('fees.billed')} value={fmtMoney(d.billed)} sub={d.term ? t('fees.ov.learnersTerm', { n: d.learnersBilled, term: d.term }) : t('fees.ov.learners', { n: d.learnersBilled })} icon={<Receipt />} />
        <Stat label={t('fees.collected')} value={fmtMoney(d.collected)} sub={t('fees.ov.fullyPaid', { n: d.learnersCleared })} tone="ok" icon={<HandCoins />} />
        <Stat label={t('fees.outstanding')} value={fmtMoney(d.outstanding)} sub={t('fees.ov.owe', { n: d.learnersOwing })} tone={d.outstanding ? 'warn' : undefined} icon={<Clock />} />
        <Stat label={t('fees.ov.rate')} value={d.collectionRate == null ? '—' : `${d.collectionRate}%`} sub={<Progress value={d.collectionRate ?? 0} tone={d.collectionRate >= 80 ? 'ok' : d.collectionRate >= 50 ? 'warn' : 'bad'} />} icon={<TrendUp />} />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MiniStat label={t('fees.ov.today')} value={fmtMoney(d.collectedToday)} sub={t('fees.ov.payments', { count: d.paymentsToday })} />
        <MiniStat label={t('fees.ov.week')} value={fmtMoney(d.collectedThisWeek)} />
        <MiniStat label={t('fees.expenses')} value={fmtMoney(d.expenses.total)} sub={t('fees.ov.last30', { amount: fmtMoney(d.expenses.last30) })} />
        <MiniStat label={t('fees.ov.net')} value={fmtMoney(d.net)} tone={d.net < 0 ? 'bad' : 'ok'} />
      </div>
      {(d.pendingReversals > 0 || d.reversed > 0) && (
        <Link to="?tab=adjustments" className="flex min-w-0 items-center gap-3 rounded-2xl border border-surface-line bg-white px-4 py-3 hover:bg-surface-sunken/60">
          <AlertTriangle className="h-5 w-5 shrink-0 text-warn" />
          <span className="min-w-0 flex-1 text-sm">
            {d.pendingReversals > 0 ? <><span className="font-semibold">{t('fees.ov.pendingRev', { count: d.pendingReversals })}</span> </> : null}
            <span className="text-ink-soft">{t('fees.ov.reversed', { count: d.reversed })} (<span className="money">{fmtMoney(d.reversedAmount)}</span>), {t('fees.ov.notCounted')}</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint" />
        </Link>
      )}
      {d.unmatched > 0 && (
        <Link to="?tab=unmatched" className="block">
          <Alert tone="warn" title={t('fees.ov.unmatchedTitle', { count: d.unmatched })}>
            {t('fees.ov.unmatchedBody', { count: d.unmatched, amount: fmtMoney(d.unmatchedAmount) })}
          </Alert>
        </Link>
      )}
      <div className="grid gap-5 lg:grid-cols-3">
        <Card title={t('fees.ov.trend')} className="lg:col-span-2">
          <div className="h-64 px-2 py-4">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={d.trend.map((x: any) => ({ ...x, label: fmtDate(x.date) }))} margin={{ left: 4, right: 12 }}>
                <defs>
                  <linearGradient id="fin" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="#16A34A" stopOpacity={0.25} />
                    <stop offset="100%" stopColor="#16A34A" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#eef2f7" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={18} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} width={44} tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))} />
                <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 12 }} formatter={(v: any, _n: any, p: any) => [t('fees.ov.tip', { amount: fmtMoney(Number(v)), n: p.payload.count }), t('fees.collected')]} />
                <Area type="monotone" dataKey="amount" stroke="#16A34A" strokeWidth={2} fill="url(#fin)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={t('fees.ov.how')}>
          <div className="space-y-3 p-5">
            {d.byMethod.length === 0 && <p className="text-sm text-ink-soft">{t('fees.ov.noPayments')}</p>}
            {d.byMethod.map((m: any) => (
              <div key={m.method}>
                <div className="mb-1 flex min-w-0 justify-between gap-2 text-sm"><span className="min-w-0 truncate font-medium">{METHOD(m.method)}</span><span className="money shrink-0 text-right text-ink-soft">{fmtMoney(m.amount)} · {m.count}</span></div>
                <Progress value={methodTotal ? (100 * m.amount) / methodTotal : 0} tone={m.method === 'mpesa' ? 'ok' : 'brand'} />
              </div>
            ))}
          </div>
        </Card>
      </div>
      <div className="grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
        <Card title={t('fees.ov.byClass')}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[460px]">
              <thead className="border-b border-surface-line bg-surface-sunken/60"><tr><th className="th">{t('fees.class')}</th><th className="th text-right">{t('fees.collected')}</th><th className="th text-right">{t('fees.outstanding')}</th><th className="th w-32">{t('fees.rate')}</th></tr></thead>
              <tbody className="divide-y divide-surface-line">
                {d.byClass.map((c: any) => (
                  <tr key={c.id}>
                    <td className="td"><Link to={`?tab=learners&classId=${c.id}`} className="font-medium hover:text-brand">{c.name}</Link><p className="text-xs text-ink-soft">{t('fees.ov.ofOwe', { owing: c.owing, learners: c.learners })}</p></td>
                    <td className="td text-right money">{fmtMoney(c.collected)}</td>
                    <td className="td text-right money text-warn">{fmtMoney(c.outstanding)}</td>
                    <td className="td"><div className="flex items-center gap-2"><Progress value={c.rate ?? 0} tone={(c.rate ?? 0) >= 80 ? 'ok' : 'warn'} /><span className="w-9 text-right text-xs money">{c.rate ?? '—'}%</span></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title={t('fees.ov.largest')} action={<Button size="sm" variant="secondary" onClick={onRemind}><Megaphone className="h-3.5 w-3.5" /> {t('fees.ov.remind')}</Button>}>
          {d.arrears.length === 0 ? (
            <EmptyState icon={<CheckCircle2 />} title={t('fees.ov.nobody')} description={t('fees.ov.nobodyDesc')} />
          ) : (
            <ul className="divide-y divide-surface-line">
              {d.arrears.map((a: any) => (
                <li key={a.id}>
                  <Link to={`/app/finance/learners/${a.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-surface-sunken/60">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{a.name}</span>
                      <span className="text-xs text-ink-soft">{a.className} · {a.lastPaymentAt ? t('fees.ov.lastPaid', { date: fmtDate(a.lastPaymentAt) }) : t('fees.ov.noPaymentYet')}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2"><span className="font-semibold money text-warn">{fmtMoney(a.balance)}</span><ChevronRight className="h-4 w-4 text-ink-faint" /></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function MiniStat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'ok' | 'bad' }) {
  return (
    <div className="rounded-2xl border border-surface-line bg-white px-4 py-3">
      <p className="caption-5 text-ink-soft">{label}</p>
      <p className={clsx('money mt-1 text-lg font-semibold', tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok')}>{value}</p>
      {sub && <p className="caption-5 text-ink-faint">{sub}</p>}
    </div>
  );
}

// ───── Learners & balances
function LearnersTab({ classes, simulator }: { classes: any[]; simulator: boolean }) {
  const { can } = useAuth();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [classId, setClassId] = useState(params.get('classId') ?? '');
  const [filter, setFilter] = useState('all');
  const [pay, setPay] = useState<any | null>(null);
  const [stk, setStk] = useState<any | null>(null);
  const t = useT();
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const qs = new URLSearchParams({ filter, sort: filter === 'owing' ? 'balance' : 'name', ...(classId ? { classId } : {}), ...(debounced ? { q: debounced } : {}) });
  const { data, error, loading, reload } = useApi<any[]>(`/finance/learners?${qs}`, { live: true });
  const totals = useMemo(() => (data ?? []).reduce((a, r) => ({ billed: a.billed + r.billed, paid: a.paid + r.paid, owing: a.owing + Math.max(r.balance, 0) }), { billed: 0, paid: 0, owing: 0 }), [data]);
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-line p-3">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="absolute left-3 top-3 h-4 w-4 text-ink-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('fees.ln.search')} className="pl-9" />
        </div>
        <Select value={classId} onChange={(e) => setClassId(e.target.value)} className="w-auto">
          <option value="">{t('fees.allClasses')}</option>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select value={filter} onChange={(e) => setFilter(e.target.value)} className="w-auto">
          <option value="all">{t('fees.ln.everyone')}</option>
          <option value="owing">{t('fees.ln.owing')}</option>
          <option value="cleared">{t('fees.ln.cleared')}</option>
          <option value="credit">{t('fees.ln.credit')}</option>
          <option value="unbilled">{t('fees.ln.unbilled')}</option>
        </Select>
        {data && <p className="ml-auto text-xs text-ink-soft">{t('fees.ln.count', { n: data.length })} <span className="font-semibold text-warn">{fmtMoney(totals.owing)}</span></p>}
      </div>
      {error ? (
        <div className="p-4"><ErrorState error={error} onRetry={reload} /></div>
      ) : loading && !data ? (
        <div className="p-4"><Skeleton className="h-64" /></div>
      ) : !data?.length ? (
        <EmptyState icon={<Users />} title={t('fees.ln.none')} description={t('fees.ln.noneDesc')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead className="border-b border-surface-line bg-surface-sunken/60">
              <tr><th className="th">{t('fees.learner')}</th><th className="th">{t('fees.class')}</th><th className="th text-right">{t('fees.billed')}</th><th className="th text-right">{t('fees.paid')}</th><th className="th text-right">{t('fees.balance')}</th><th className="th">{t('fees.ln.lastPayment')}</th><th className="th" /></tr>
            </thead>
            <tbody className="divide-y divide-surface-line">
              {data.map((r) => (
                <tr key={r.id} className="hover:bg-surface-sunken/50">
                  <td className="td"><Link to={`/app/finance/learners/${r.id}`} className="font-medium hover:text-brand">{r.name}</Link><p className="text-xs text-ink-soft">{t('fees.lp.adm', { no: r.admissionNo })}</p></td>
                  <td className="td text-sm">{r.className ?? '—'}</td>
                  <td className="td text-right money">{fmtMoney(r.billed)}</td>
                  <td className="td text-right money">{fmtMoney(r.paid)}</td>
                  <td className="td text-right"><BalanceBadge balance={r.balance} billed={r.billed} /></td>
                  <td className="td text-xs text-ink-soft">{r.lastPaymentAt ? fmtDate(r.lastPaymentAt) : '—'}</td>
                  <td className="td">
                    {can('finance.collect') && (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setStk({ ...r, mpesaPhone: undefined })} title={t('fees.ln.requestMpesa')}><Smartphone className="h-4 w-4" /></Button>
                        <Button size="sm" variant="secondary" onClick={() => setPay(r)}>{t('fees.ln.pay')}</Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <RecordPaymentModal open={!!pay} learner={pay} onClose={() => setPay(null)} onDone={reload} />
      <MpesaModal open={!!stk} learner={stk} onClose={() => setStk(null)} onDone={reload} simulator={simulator} />
    </Card>
  );
}

// ───── Payments
function PaymentsTab() {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [trail, setTrail] = useState<string | null>(null);
  const tt = useT();
  const attention = useAttentionFlags();
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const qs = new URLSearchParams({ ...(method ? { method } : {}), ...(status && status !== 'attention' ? { status } : {}), ...(debounced ? { q: debounced } : {}) });
  const api0 = useApi<any[]>(`/finance/payments?${qs}`, { live: true });
  const { error, loading } = api0;
  const reload = () => { api0.reload(); attention.reload(); };
  const data = status === 'attention' ? (api0.data ?? []).filter((p) => attention.flags[p.id]) : api0.data;
  const total = (data ?? []).filter((p) => p.status === 'confirmed').reduce((a, p) => a + p.amount, 0);
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-line p-3">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="absolute left-3 top-3 h-4 w-4 text-ink-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tt('fees.pm.search')} className="pl-9" />
        </div>
        <Select value={method} onChange={(e) => setMethod(e.target.value)} className="w-auto">
          <option value="">{tt('fees.pm.allMethods')}</option>
          {METHODS.map((k) => <option key={k} value={k}>{METHOD(k)}</option>)}
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-auto">
          <option value="">{tt('fees.pm.anyStatus')}</option>
          <option value="confirmed">{tt('pay.confirmed')}</option>
          <option value="pending">{tt('fees.pm.waitingMpesa')}</option>
          <option value="failed">{tt('pay.failed')}</option>
          <option value="unmatched">{tt('pay.unmatched')}</option>
          <option value="reversed">{tt('pay.reversed')}</option>
          <option value="attention">{tt('trail.attentionFilter')}</option>
        </Select>
        {data && <p className="ml-auto text-xs text-ink-soft">{tt('fees.pm.shown', { n: data.length, amount: fmtMoney(total) })}</p>}
      </div>
      {error ? (
        <div className="p-4"><ErrorState error={error} onRetry={reload} /></div>
      ) : loading && !data ? (
        <div className="p-4"><Skeleton className="h-64" /></div>
      ) : !data?.length ? (
        <EmptyState icon={<Money />} title={tt('fees.pm.none')} description={tt('fees.pm.noneDesc')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead className="border-b border-surface-line bg-surface-sunken/60">
              <tr><th className="th">{tt('fees.date')}</th><th className="th">{tt('fees.learner')}</th><th className="th">{tt('fees.method')}</th><th className="th">{tt('fees.reference')}</th><th className="th text-right">{tt('fees.amount')}</th><th className="th">{tt('fees.status')}</th></tr>
            </thead>
            <tbody className="divide-y divide-surface-line">
              {data.map((p) => (
                <tr key={p.id} className="cursor-pointer hover:bg-surface-sunken/50" onClick={() => setTrail(p.id)}>
                  <td className="td text-sm">{fmtDate(p.paidAt ?? p.createdAt)}<p className="text-xs text-ink-soft">{fmtTime(p.paidAt ?? p.createdAt)}</p></td>
                  <td className="td">{p.studentName ? <><p className="font-medium">{p.studentName}</p><p className="text-xs text-ink-soft">{p.className}</p></> : <span className="text-sm text-ink-soft">{p.payerName ?? tt('fees.pm.unknownPayer')}</span>}</td>
                  <td className="td text-sm">{METHOD(p.method)}{p.channel === 'stk' && <span className="text-xs text-ink-soft"> · {tt('fees.pm.request')}</span>}{p.channel === 'paybill' && <span className="text-xs text-ink-soft"> · Paybill</span>}</td>
                  <td className="td font-mono text-xs">{p.receiptNo && <p className="font-semibold">{p.receiptNo}</p>}<p className="text-ink-soft">{p.reference ?? '—'}</p></td>
                  <td className={clsx('td money text-right font-semibold', p.status === 'reversed' && 'text-ink-faint line-through')}>{fmtMoney(p.amount)}</td>
                  <td className="td"><Badge tone={STATUS_TONE[p.status] ?? 'neutral'}>{STATUS_LABEL(p.status) ?? p.status}</Badge>{p.failureReason && <p className="mt-1 max-w-[180px] text-xs text-ink-soft">{p.failureReason}</p>}<FlagChips flags={attention.flags[p.id]} className="mt-1 max-w-[220px]" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ReceiptModal id={receipt} onClose={() => setReceipt(null)} onChanged={reload} />
      <PaymentTrailModal id={trail} onClose={() => setTrail(null)} onOpenReceipt={(id) => { setTrail(null); setReceipt(id); }} onChanged={reload} />
    </Card>
  );
}

// ───── Fee structures
function StructuresTab({ opts }: { opts: any }) {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, loading, reload } = useApi<any[]>('/finance/structures');
  const [editing, setEditing] = useState<any | null | 'new'>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const t = useT();
  const invoice = async (s: any) => {
    setBusy(s.id);
    try {
      const r = await api.post<any>(`/finance/structures/${s.id}/invoice`, {});
      toast(r.created ? t('fees.st.issued', { count: r.created, name: s.name }) : t('fees.st.allHave'));
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const remove = async (s: any) => {
    if (!confirm(t('fees.st.confirmDelete', { name: s.name }))) return;
    try {
      await apiDelete(`/finance/structures/${s.id}`);
      toast(t('fees.st.deleted'));
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-4">
      {can('finance.manage') && (
        <div className="flex justify-end"><Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> {t('fees.st.new')}</Button></div>
      )}
      {!data?.length ? (
        <Card><EmptyState icon={<Receipt />} title={t('fees.st.none')} description={t('fees.st.noneDesc')} action={can('finance.manage') && <Button onClick={() => setEditing('new')}>{t('fees.st.createFirst')}</Button>} /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.map((s) => {
            const left = Math.max(s.eligible - s.invoiced, 0);
            return (
              <Card key={s.id} title={s.levelName ?? t('fees.st.wholeSchool')} subtitle={`${s.periodName} ${s.yearName}${s.dueDate ? ` · ${t('fees.st.due', { date: fmtDate(s.dueDate) })}` : ''}`} action={s.isCurrentPeriod ? <Badge tone="brand">{t('fees.st.thisTerm')}</Badge> : null}>
                <ul className="space-y-1.5 px-5 py-4 text-sm">
                  {s.items.map((i: any) => <li key={i.id} className="flex justify-between"><span className="text-ink-soft">{i.name}</span><span className="money">{fmtMoney(i.amount)}</span></li>)}
                  <li className="flex justify-between border-t border-surface-line pt-2 font-semibold"><span>{t('fees.st.totalPer')}</span><span className="money">{fmtMoney(s.total)}</span></li>
                </ul>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-line px-5 py-3">
                  <span className="text-xs text-ink-soft">{t('fees.st.invoicedOf', { invoiced: s.invoiced, eligible: s.eligible })}</span>
                  {can('finance.manage') && (
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(s)} title={t('fees.edit')}><PencilSimple className="h-4 w-4" /></Button>
                      {s.invoiced === 0 && <Button size="sm" variant="ghost" onClick={() => remove(s)} title={t('fees.delete')}><Trash className="h-4 w-4" /></Button>}
                      <Button size="sm" loading={busy === s.id} disabled={left === 0} onClick={() => invoice(s)}>{left ? t('fees.st.invoiceN', { n: left }) : t('fees.st.allInvoiced')}</Button>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <StructureModal open={!!editing} structure={editing === 'new' ? null : editing} opts={opts} onClose={() => setEditing(null)} onSaved={reload} />
    </div>
  );
}

function StructureModal({ open, structure, opts, onClose, onSaved }: { open: boolean; structure: any | null; opts: any; onClose: () => void; onSaved: () => void }) {
  const blank = () => ({ academicPeriodId: opts?.currentPeriodId ?? '', levelId: '', name: '', dueDate: '', items: [{ name: 'Tuition', amount: '' }, { name: 'Lunch programme', amount: '' }, { name: 'Activity & clubs', amount: '' }] as { name: string; amount: string }[] });
  const [f, setF] = useState(blank());
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const t = useT();
  useEffect(() => {
    if (!open) return;
    setErr(null);
    setF(structure ? { academicPeriodId: structure.academicPeriodId, levelId: structure.levelId ?? '', name: structure.name, dueDate: structure.dueDate ?? '', items: structure.items.map((i: any) => ({ name: i.name, amount: String(i.amount) })) } : blank());
  }, [open, structure]); // eslint-disable-line
  const total = f.items.reduce((a, i) => a + (Number(i.amount) || 0), 0);
  const save = async () => {
    setBusy(true);
    setErr(null);
    const payload = { ...f, levelId: f.levelId || null, dueDate: f.dueDate || null, name: f.name || undefined, items: f.items.filter((i) => i.name.trim()).map((i) => ({ name: i.name, amount: Number(i.amount) || 0 })) };
    try {
      if (structure) await api.put(`/finance/structures/${structure.id}`, payload);
      else await api.post('/finance/structures', payload);
      toast(structure ? t('fees.st.updated') : t('fees.st.created'));
      onClose();
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={structure ? t('fees.st.edit') : t('fees.st.new')} wide>
      <div className="space-y-4">
        {errMsg(err) && <Alert tone="bad">{errMsg(err)}</Alert>}
        {structure?.invoiced > 0 && <Alert tone="brand">{t('fees.st.changesNote', { n: structure.invoiced })}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('fees.term')} error={fieldError(err, 'academicPeriodId')}>
            <Select value={f.academicPeriodId} onChange={(e) => setF({ ...f, academicPeriodId: e.target.value })}>
              <option value="">{t('fees.choose')}</option>
              {opts?.periods.map((p: any) => <option key={p.id} value={p.id}>{p.name} {p.yearName}{p.isCurrent ? ` ${t('fees.st.current')}` : ''}</option>)}
            </Select>
          </Field>
          <Field label={t('fees.st.appliesTo')} error={fieldError(err, 'levelId')}>
            <Select value={f.levelId} onChange={(e) => setF({ ...f, levelId: e.target.value })}>
              <option value="">{t('fees.st.wholeSchool')}</option>
              {opts?.levels.map((l: any) => <option key={l.id} value={l.id}>{l.name} ({l.learners})</option>)}
            </Select>
          </Field>
          <Field label={t('fees.dueDate')} error={fieldError(err, 'dueDate')}>
            <Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} />
          </Field>
        </div>
        <Field label={t('fees.st.nameOpt')} hint={t('fees.st.nameHint')}>
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <div>
          <span className="label">{t('fees.st.items')}</span>
          <div className="space-y-2">
            {f.items.map((it, i) => (
              <div key={i} className="flex gap-2">
                <Input value={it.name} onChange={(e) => setF({ ...f, items: f.items.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)) })} placeholder={t('fees.st.itemPh')} />
                <Input inputMode="numeric" value={it.amount} onChange={(e) => setF({ ...f, items: f.items.map((x, k) => (k === i ? { ...x, amount: e.target.value.replace(/[^\d.]/g, '') } : x)) })} placeholder="KES" className="w-36" />
                <Button variant="ghost" onClick={() => setF({ ...f, items: f.items.filter((_, k) => k !== i) })} aria-label={t('fees.st.removeItem')}><Trash className="h-4 w-4" /></Button>
              </div>
            ))}
          </div>
          {fieldError(err, 'items') && <p className="caption-4 mt-1 text-bad">{fieldError(err, 'items')}</p>}
          <div className="mt-2 flex items-center justify-between">
            <Button size="sm" variant="secondary" onClick={() => setF({ ...f, items: [...f.items, { name: '', amount: '' }] })}><Plus className="h-3.5 w-3.5" /> {t('fees.st.addItem')}</Button>
            <p className="text-sm">{t('fees.total')} <span className="font-semibold money">{fmtMoney(total)}</span></p>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={busy} onClick={save}>{t('fees.save')}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───── Expenses
function ExpensesTab() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, loading, reload } = useApi<any>('/finance/expenses', { live: true });
  const [adding, setAdding] = useState(false);
  const t = useT();
  const del = async (e: any) => {
    if (!confirm(t('fees.ex.confirmDelete', { amount: fmtMoney(e.amount), payee: e.payee }))) return;
    try {
      await apiDelete(`/finance/expenses/${e.id}`);
      toast(t('fees.ex.deleted'));
      reload();
    } catch (x) {
      toast((x as Error).message, 'bad');
    }
  };
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Skeleton className="h-64" />;
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <Card title={t('fees.expenses')} subtitle={t('fees.ex.total', { amount: fmtMoney(data.total) })} className="lg:col-span-2" action={<span className="flex gap-2"><Link to="/app/receipts?tab=review"><Button size="sm" variant="secondary">{t('nav.receipts')}</Button></Link>{can('finance.manage') && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-3.5 w-3.5" /> {t('fees.ex.add')}</Button>}</span>}>
        {!data.rows.length ? (
          <EmptyState icon={<Bank />} title={t('fees.ex.none')} description={t('fees.ex.noneDesc')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px]">
              <thead className="border-b border-surface-line bg-surface-sunken/60"><tr><th className="th">{t('fees.date')}</th><th className="th">{t('fees.ex.payee')}</th><th className="th">{t('fees.category')}</th><th className="th text-right">{t('fees.amount')}</th><th className="th" /></tr></thead>
              <tbody className="divide-y divide-surface-line">
                {data.rows.map((e: any) => (
                  <tr key={e.id}>
                    <td className="td text-sm">{fmtDate(e.spentOn)}</td>
                    <td className="td"><p className="font-medium">{e.payee}</p><p className="text-xs text-ink-soft">{METHOD(e.method)}{e.reference ? ` · ${e.reference}` : ''}{e.note ? ` · ${e.note}` : ''}</p></td>
                    <td className="td text-sm">{e.category}</td>
                    <td className="td text-right font-semibold money">{fmtMoney(e.amount)}</td>
                    <td className="td text-right"><span className="flex items-center justify-end gap-1">{e.receiptId && <ReceiptPhotoButton id={e.receiptId} />}{can('finance.manage') && <Button size="sm" variant="ghost" onClick={() => del(e)} aria-label={t('fees.delete')}><Trash className="h-4 w-4" /></Button>}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title={t('fees.ex.byCategory')}>
        <div className="space-y-3 p-5">
          {data.byCategory.length === 0 && <p className="text-sm text-ink-soft">{t('fees.ex.nothing')}</p>}
          {data.byCategory.map((c: any) => (
            <div key={c.category}>
              <div className="mb-1 flex justify-between text-sm"><span>{c.category}</span><span className="money text-ink-soft">{fmtMoney(c.amount)}</span></div>
              <Progress value={data.total ? (100 * c.amount) / data.total : 0} />
            </div>
          ))}
        </div>
      </Card>
      <ExpenseModal open={adding} categories={data.categories} onClose={() => setAdding(false)} onSaved={reload} />
    </div>
  );
}

function ExpenseModal({ open, categories, onClose, onSaved }: { open: boolean; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const blank = { category: categories[0] ?? 'Other', payee: '', amount: '', spentOn: schoolToday(), method: 'bank', reference: '', note: '' };
  const [f, setF] = useState(blank);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const t = useT();
  useEffect(() => {
    if (open) {
      setF(blank);
      setErr(null);
    }
  }, [open]); // eslint-disable-line
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/finance/expenses', { ...f, amount: Number(f.amount), reference: f.reference || undefined, note: f.note || undefined });
      toast(t('fees.ex.recorded'));
      onClose();
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const fe = (k: string) => fieldError(err, k);
  return (
    <Modal open={open} onClose={onClose} title={t('fees.ex.title')}>
      <div className="space-y-4">
        {errMsg(err) && <Alert tone="bad">{errMsg(err)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('fees.category')} error={fe('category')}><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{categories.map((c) => <option key={c}>{c}</option>)}</Select></Field>
          <Field label={t('fees.ex.paidTo')} error={fe('payee')}><Input value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} placeholder={t('fees.ex.payeePh')} /></Field>
          <Field label={t('fees.amountKes')} error={fe('amount')}><Input inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label={t('fees.date')} error={fe('spentOn')}><Input type="date" max={schoolToday()} value={f.spentOn} onChange={(e) => setF({ ...f, spentOn: e.target.value })} /></Field>
          <Field label={t('fees.ex.paidBy')}><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{METHODS.map((k) => <option key={k} value={k}>{METHOD(k)}</option>)}</Select></Field>
          <Field label={t('fees.referenceOptional')}><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        </div>
        <Field label={t('fees.noteOptional')}><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={busy} onClick={save} disabled={!f.amount || !f.payee}>{t('fees.ex.save')}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───── Unmatched Paybill payments
function UnmatchedTab() {
  const { can } = useAuth();
  const { data, error, loading, reload } = useApi<any[]>('/finance/unmatched', { live: true });
  const [assigning, setAssigning] = useState<any | null>(null);
  const t = useT();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Skeleton className="h-48" />;
  return (
    <Card title={t('fees.um.title')} subtitle={t('fees.um.sub')}>
      {!data?.length ? (
        <EmptyState icon={<CheckCircle2 />} title={t('fees.um.done')} description={t('fees.um.doneDesc')} />
      ) : (
        <ul className="divide-y divide-surface-line">
          {data.map((p) => (
            <li key={p.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-semibold money">{fmtMoney(p.amount)} <span className="font-normal text-ink-soft">{t('fees.um.from', { name: p.payerName ?? t('fees.um.unknown') })}</span></p>
                <p className="text-xs text-ink-soft">{t('fees.um.typed')} <span className="font-mono font-semibold text-ink">“{p.accountRef ?? ''}”</span> · {p.reference} · {p.phone} · {fmtDate(p.paidAt)} {fmtTime(p.paidAt)}</p>
                {p.suggestions.length > 0 && <p className="mt-1 text-xs text-ink-soft">{t('fees.um.maybe', { list: p.suggestions.map((s: any) => `${s.name} (${s.className})`).join(', ') })}</p>}
              </div>
              {can('finance.collect') && <Button size="sm" onClick={() => setAssigning(p)}>{t('fees.um.assign')}</Button>}
            </li>
          ))}
        </ul>
      )}
      <AssignModal payment={assigning} onClose={() => setAssigning(null)} onDone={reload} />
    </Card>
  );
}

function AssignModal({ payment, onClose, onDone }: { payment: any | null; onClose: () => void; onDone: () => void }) {
  const [student, setStudent] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const t = useT();
  useEffect(() => {
    setStudent(null);
    setErr(null);
  }, [payment]);
  const assign = async () => {
    if (!student) return;
    setBusy(true);
    try {
      const r = await api.post<any>(`/finance/unmatched/${payment.id}/assign`, { studentId: student.id });
      toast(t('fees.as.toast', { name: student.name, no: r.receiptNo }));
      onClose();
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={!!payment} onClose={onClose} title={t('fees.as.title')}>
      {payment && (
        <div className="space-y-4">
          {err && <Alert tone="bad">{err}</Alert>}
          <p className="text-sm text-ink-soft">{t('fees.as.body', { amount: fmtMoney(payment.amount), name: payment.payerName, acc: payment.accountRef })}</p>
          {payment.suggestions.length > 0 && !student && (
            <div className="space-y-2">
              <span className="label">{t('fees.as.suggested')}</span>
              {payment.suggestions.map((s: any) => (
                <button key={s.id} onClick={() => setStudent({ ...s, balance: 0 })} className="flex w-full items-center justify-between rounded-xl border border-surface-line px-3 py-2 text-left hover:bg-surface-sunken">
                  <span><span className="block text-sm font-medium">{s.name}</span><span className="text-xs text-ink-soft">{t('fees.lp.adm', { no: s.admissionNo })} · {s.className}</span></span>
                  <span className="text-xs text-ink-soft">{s.reason}</span>
                </button>
              ))}
            </div>
          )}
          <Field label={student ? t('fees.learner') : t('fees.as.search')}><LearnerPicker value={student} onChange={setStudent} /></Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
            <Button loading={busy} disabled={!student} onClick={assign}>{t('fees.as.submit')}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───── Reminders
function RemindersModal({ open, onClose, classes }: { open: boolean; onClose: () => void; classes: any[] }) {
  const [f, setF] = useState({ classId: '', minBalance: '1000', note: '' });
  const [preview, setPreview] = useState<any | null>(null);
  const [result, setResult] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const t = useT();
  useEffect(() => {
    if (open) {
      setResult(null);
      setErr(null);
    }
  }, [open]);
  const payload = { classId: f.classId || undefined, minBalance: Number(f.minBalance) || 1, note: f.note || undefined };
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => api.post<any>('/finance/reminders/preview', payload).then(setPreview).catch(() => setPreview(null)), 250);
    return () => clearTimeout(timer);
  }, [open, f.classId, f.minBalance, f.note]); // eslint-disable-line
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      setResult(await api.post<any>('/finance/reminders', payload));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('fees.rm.title')}>
      {result ? (
        <div className="space-y-4 text-center">
          <CheckCircle2 weight="fill" className="mx-auto h-12 w-12 text-growth" />
          <p className="heading-6">{t('fees.rm.sent', { count: result.sent })}</p>
          {result.skipped > 0 && <p className="body-6 text-ink-soft">{t('fees.rm.skipped', { skipped: result.skipped, count: result.noConsent })}{result.noPhone ? `, ${t('fees.rm.noPhone', { n: result.noPhone })}` : ''}.</p>}
          <Button onClick={onClose}>{t('common.done')}</Button>
        </div>
      ) : (
        <div className="space-y-4">
          {err && <Alert tone="bad">{err}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('fees.class')}><Select value={f.classId} onChange={(e) => setF({ ...f, classId: e.target.value })}><option value="">{t('fees.allClasses')}</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label={t('fees.rm.minBalance')}><Input inputMode="numeric" value={f.minBalance} onChange={(e) => setF({ ...f, minBalance: e.target.value.replace(/\D/g, '') })} /></Field>
          </div>
          <Field label={t('fees.rm.extra')} hint={t('fees.rm.extraHint')}><Input maxLength={160} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
          {preview && (
            <div className="rounded-xl bg-surface-sunken p-4 text-sm">
              <p><span className="font-semibold">{preview.willSend}</span> {t('fees.rm.preview', { learners: preview.learners, amount: fmtMoney(preview.totalBalance) })}{preview.noConsent > 0 && ` ${t('fees.rm.noConsent', { n: preview.noConsent })}`}</p>
              {preview.sample && <p className="mt-2 rounded-lg bg-white p-3 text-xs text-ink-soft">{preview.sample}</p>}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
            <Button loading={busy} disabled={!preview?.willSend} onClick={send}><Megaphone className="h-4 w-4" /> {t('fees.rm.send', { n: preview?.willSend ?? '' })}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ═════════════ Learner statement
export function LearnerStatementPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data: d, error, loading, reload } = useApi<any>(`/finance/learners/${id}`, { live: true });
  const [modal, setModal] = useState<null | 'pay' | 'mpesa' | 'invoice' | 'refund'>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const t = useT();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !d) return <Spinner />;
  const l ={ ...d.learner, balance: d.balance, mpesaPhone: d.guardian?.mpesaPhone ?? null };
  return (
    <div className="print-area">
      <Link to="/app/finance?tab=learners" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink print:hidden"><ArrowLeft className="h-4 w-4" /> {t('fees.pageTitle')}</Link>
      <PageHeader
        eyebrow={d.school}
        title={d.learner.name}
        description={`${t('fees.lp.adm', { no: d.learner.admissionNo })} · ${d.learner.className ?? t('fees.lp.noClass')}${d.guardian ? ` · ${d.guardian.name}, ${d.guardian.phone}` : ''}`}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> {t('fees.sm.print')}</Button>
            {can('finance.manage') && d.balance < 0 && <Button variant="secondary" onClick={() => setModal('refund')}><HandCoins className="h-4 w-4" /> {t('fees.sm.refund')}</Button>}
            {can('finance.manage') && <Button variant="secondary" onClick={() => setModal('invoice')}><Plus className="h-4 w-4" /> {t('fees.sm.extra')}</Button>}
            {can('finance.collect') && <Button variant="secondary" onClick={() => setModal('mpesa')}><Smartphone className="h-4 w-4" /> {t('fees.requestMpesa')}</Button>}
            {can('finance.collect') && <Button onClick={() => setModal('pay')}><Plus className="h-4 w-4" /> {t('fees.recordPayment')}</Button>}
          </div>
        }
      />
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3">
        <MiniStat label={t('fees.billed')} value={fmtMoney(d.billed)} />
        <MiniStat label={t('fees.paid')} value={fmtMoney(d.paid)} tone="ok" />
        <MiniStat label={d.balance < 0 ? t('fees.sm.credit') : t('fees.balance')} value={fmtMoney(Math.abs(d.balance))} tone={d.balance > 0 ? 'bad' : 'ok'} />
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        <Card title={t('fees.sm.statement')} className="lg:col-span-2">
          {!d.statement.length ? (
            <EmptyState icon={<Receipt />} title={t('fees.sm.empty')} description={t('fees.sm.emptyDesc')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px]">
                <thead className="border-b border-surface-line bg-surface-sunken/60"><tr><th className="th">{t('fees.date')}</th><th className="th">{t('fees.sm.details')}</th><th className="th text-right">{t('fees.sm.charged')}</th><th className="th text-right">{t('fees.paid')}</th><th className="th text-right">{t('fees.balance')}</th></tr></thead>
                <tbody className="divide-y divide-surface-line">
                  {d.statement.map((r: any) => (
                    <tr key={r.kind + r.id} className={clsx(r.kind === 'reversal' && 'bg-red-50/50', r.kind === 'refund' && 'bg-sky-soft/40')}>
                      <td className="td text-sm">{fmtDate(r.date, { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                      <td className="td">
                        <p className="text-sm font-medium">{r.description}{r.reversed && <span className="ml-2 align-middle"><Badge tone="bad">{t('pay.reversed')}</Badge></span>}</p>
                        <p className="font-mono text-xs text-ink-soft">{r.ref}</p>
                      </td>
                      <td className={clsx('td money text-right', r.kind === 'reversal' && 'text-bad')}>{r.debit ? fmtMoney(r.debit) : ''}</td>
                      <td className={clsx('td money text-right text-ok', r.reversed && 'text-ink-faint line-through')}>{r.credit ? fmtMoney(r.credit) : ''}</td>
                      <td className="td text-right font-semibold money">{fmtMoney(r.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title={t('fees.sm.payments')} className="print:hidden">
          {!d.payments.length ? (
            <EmptyState icon={<Money />} title={t('fees.sm.noPayments')} />
          ) : (
            <ul className="divide-y divide-surface-line">
              {d.payments.map((p: any) => (
                <li key={p.id}>
                  <button onClick={() => setReceipt(p.id)} className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-surface-sunken/60">
                    <span className="min-w-0">
                      <span className={clsx('money block text-sm font-medium', p.status === 'reversed' && 'line-through opacity-60')}>{fmtMoney(p.amount)} · {METHOD(p.method)}</span>
                      <span className="block truncate text-xs text-ink-soft">{fmtDate(p.paidAt ?? p.createdAt)} · {p.receiptNo ?? p.failureReason ?? p.reference ?? ''}</span>
                    </span>
                    <span className="shrink-0"><Badge tone={p.reversal?.status === 'pending' ? 'warn' : STATUS_TONE[p.status]}>{p.reversal?.status === 'pending' ? t('fees.sm.revPending') : STATUS_LABEL(p.status)}</Badge></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <RecordPaymentModal open={modal === 'pay'} learner={l} onClose={() => setModal(null)} onDone={reload} />
      <MpesaModal open={modal === 'mpesa'} learner={l} onClose={() => setModal(null)} onDone={reload} simulator={d.mpesa === 'simulator'} />
      <OneOffInvoiceModal open={modal === 'invoice'} studentId={d.learner.id} onClose={() => setModal(null)} onDone={reload} />
      <RefundModal open={modal === 'refund'} learner={{ ...d.learner, guardianName: d.guardian?.name }} credit={Math.max(0, -d.balance)} onClose={() => setModal(null)} onDone={reload} />
      <ReceiptModal id={receipt} onClose={() => setReceipt(null)} onChanged={reload} />
    </div>
  );
}

function OneOffInvoiceModal({ open, studentId, onClose, onDone }: { open: boolean; studentId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ description: '', amount: '', dueDate: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const t = useT();
  useEffect(() => {
    if (open) {
      setF({ description: '', amount: '', dueDate: '' });
      setErr(null);
    }
  }, [open]);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>('/finance/invoices', { studentId, description: f.description, amount: Number(f.amount), dueDate: f.dueDate || null });
      toast(t('fees.oi.toast', { no: r.invoiceNo }));
      onClose();
      onDone();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('fees.oi.title')}>
      <div className="space-y-4">
        {errMsg(err) && <Alert tone="bad">{errMsg(err)}</Alert>}
        <Field label={t('fees.oi.what')} error={fieldError(err, 'description')}><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder={t('fees.oi.ph')} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('fees.amountKes')} error={fieldError(err, 'amount')}><Input inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label={t('fees.oi.due')}><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button loading={busy} onClick={save} disabled={!f.amount || !f.description}>{t('fees.oi.issue')}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ═════════════ Parent portal card
export function ParentFeesPanel({ studentId, studentName }: { studentId: string; studentName: string }) {
  const { data: d, error, loading, reload } = useApi<any>(`/finance/my/children/${studentId}`, { live: true });
  const [paying, setPaying] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const t = useT();
  // Finance not in the school's plan (402) or not available: stay out of the way.
  if (error && [402, 403, 404].includes((error as any).status)) return null;
  const first = studentName.split(' ')[0];
  const word = (prefix: 'method' | 'pay', v: string, fallback: string | undefined) => {
    const k = `${prefix}.${v}` as Key;
    const s = t(k);
    return s === k ? fallback : s;
  };
  return (
    <Card title={t('fees.pageTitle')} subtitle={d?.school}>
      {error ? (
        <div className="p-4"><ErrorState error={error} onRetry={reload} /></div>
      ) : loading && !d ? (
        <div className="space-y-3 p-5"><Skeleton className="h-16" /><Skeleton className="h-10" /></div>
      ) : (
        <div>
          <div className="px-5 py-4">
            {d.billed === 0 ? (
              <p className="body-6 text-ink-soft">{t('fees.noneInvoiced', { name: first })}</p>
            ) : d.balance > 0 ? (
              <>
                <p className="caption-5 text-ink-soft">{t('fees.balanceOf', { name: first })}</p>
                <p className="money mt-1 break-words text-3xl font-semibold text-ink">{fmtMoney(d.balance)}</p>
                <div className="mt-3"><Progress value={d.billed ? (100 * d.paid) / d.billed : 0} tone="ok" /></div>
                <p className="caption-5 money mt-1 text-ink-soft">{t('fees.paidOf', { paid: fmtMoney(d.paid), billed: fmtMoney(d.billed) })}</p>
              </>
            ) : (
              <div className="flex items-center gap-3">
                <CheckCircle2 weight="fill" className="h-10 w-10 shrink-0 text-growth" />
                <div className="min-w-0">
                  <p className="font-semibold">{t('fees.allPaid')}</p>
                  <p className="caption-5 money text-ink-soft">{d.balance < 0 ? t('fees.credit', { amount: fmtMoney(-d.balance) }) : t('fees.paidTerm', { amount: fmtMoney(d.paid) })}</p>
                </div>
              </div>
            )}
            {d.balance > 0 && (
              <Button size="lg" className="mt-4 w-full bg-growth hover:bg-growth/90" onClick={() => setPaying(true)}>
                <Smartphone className="h-5 w-5" /> {t('fees.payMpesa')}
              </Button>
            )}
            {d.paybill && d.balance > 0 && <p className="caption-5 mt-2 text-center text-ink-soft">{t('fees.paybill', { pb: d.paybill, acc: d.learner.admissionNo })}</p>}
          </div>
          <ParentSlips studentId={studentId} name={first} onChanged={reload} />
          {d.payments.length > 0 && (
            <div className="border-t border-surface-line">
              <p className="eyebrow px-5 pt-3 text-ink-soft">{t('fees.recent')}</p>
              <ul className="divide-y divide-surface-line">
                {(showAll ? d.payments : d.payments.slice(0, 3)).map((p: any) => (
                  <li key={p.id}>
                    <button onClick={() => ['confirmed', 'reversed'].includes(p.status) && setReceipt(p.id)} className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left">
                      <span className="min-w-0">
                        <span className={clsx('money block text-sm font-medium', p.status === 'reversed' && 'line-through opacity-60')}>{fmtMoney(p.amount)}</span>
                        <span className="text-xs text-ink-soft">{fmtDate(p.paidAt ?? p.createdAt)} · {word('method', p.method, METHOD(p.method))}{p.receiptNo ? ` · ${p.receiptNo}` : ''}</span>
                      </span>
                      <Badge tone={STATUS_TONE[p.status]}>{word('pay', p.status, STATUS_LABEL(p.status))}</Badge>
                    </button>
                  </li>
                ))}
              </ul>
              {d.payments.length > 3 && <button onClick={() => setShowAll(!showAll)} className="w-full border-t border-surface-line py-2.5 text-sm font-semibold text-brand">{showAll ? t('fees.showLess') : t('fees.showAll', { n: d.payments.length })}</button>}
            </div>
          )}
        </div>
      )}
      <Modal open={paying} onClose={() => { setPaying(false); reload(); }} title={t('fees.payFor', { name: first })}>
        {d && (
          <MpesaFlow
            endpoint={`/finance/my/children/${studentId}/mpesa`}
            defaultAmount={d.balance}
            defaultPhone={d.phone}
            onCancel={() => { setPaying(false); reload(); }}
            simulator={d.mpesa === 'simulator'}
          />
        )}
      </Modal>
      <ReceiptModal id={receipt} onClose={() => setReceipt(null)} />
    </Card>
  );
}
