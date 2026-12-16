import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Camera, GasPump, MagnifyingGlassPlus, Receipt, Trash, HandCoins } from '@phosphor-icons/react';
import { AlertTriangle, CheckCircle2, ChevronRight } from '../components/icons';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Spinner, useToast, type Tone } from '../components/ui';
import { PhotoPicker } from './finance-slips';
import { useApi } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { api, fieldError, ApiError } from '../lib/api';
import { useT, type Key } from '../lib/i18n';
import { fmtDate, fmtMoney, schoolToday, timeAgo } from '../lib/format';

/**
 * Receipts from anyone on the staff. Take a photo, check what was read, send. The bursar sees the
 * photo beside the details and approves, asks or says no. The photo stays with the expense.
 */
const FUEL = 'Transport & fuel';
const STATUS: Record<string, { key: Key; tone: Tone }> = {
  draft: { key: 'rcp.st.draft', tone: 'neutral' },
  pending: { key: 'rcp.st.pending', tone: 'warn' },
  needs_info: { key: 'rcp.st.needs_info', tone: 'brand' },
  approved: { key: 'rcp.st.approved', tone: 'ok' },
  rejected: { key: 'rcp.st.rejected', tone: 'bad' },
};
const photoUrl = (id: string) => `/api/finance/receipts/${id}/image`;
const message = (e: unknown) => (e instanceof ApiError && e.fields && Object.keys(e.fields).length ? e.message : e ? (e as Error).message : null);

function Photo({ id, className }: { id: string; className?: string }) {
  const t = useT();
  const [zoom, setZoom] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setZoom(true)} aria-label={t('slip.zoom')} className={clsx('relative block overflow-hidden rounded-xl border border-surface-line bg-surface-sunken', className)}>
        <img src={photoUrl(id)} alt={t('rcp.photo')} className="h-full w-full object-contain" />
        <span className="absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-ink shadow-card"><MagnifyingGlassPlus className="h-5 w-5" /></span>
      </button>
      {zoom && (
        <div role="dialog" aria-label={t('rcp.photo')} onClick={() => setZoom(false)} className="fixed inset-0 z-[80] flex items-center justify-center overflow-auto bg-black/85 p-3">
          <img src={photoUrl(id)} alt={t('rcp.photo')} className="max-h-full max-w-full object-contain" />
          <button type="button" className="body-4 absolute right-3 top-3 rounded-full bg-white px-4 py-2">{t('common.close')}</button>
        </div>
      )}
    </>
  );
}

/** Opens the photo behind an expense, from the expenses list. */
export function ReceiptPhotoButton({ id }: { id: string }) {
  return <Photo id={id} className="h-11 w-11" />;
}

type Form = { amount: string; payee: string; spentOn: string; category: string; receiptNo: string; paidFrom: 'own' | 'school'; method: string; vehicleReg: string; litres: string; odometer: string; note: string };
const s = (v: unknown) => (v == null ? '' : String(v));
const toForm = (r: any): Form => ({ amount: s(r?.amount), payee: s(r?.payee), spentOn: s(r?.spentOn), category: s(r?.category), receiptNo: s(r?.receiptNo), paidFrom: r?.paidFrom ?? 'school', method: s(r?.method), vehicleReg: s(r?.vehicleReg), litres: s(r?.litres), odometer: s(r?.odometer), note: s(r?.note) });
const fromForm = (f: Form) => {
  const fuel = f.category === FUEL;
  const n = (v: string) => (v === '' ? null : Number(v));
  return { amount: n(f.amount), payee: f.payee || null, spentOn: f.spentOn || null, category: f.category || null, receiptNo: f.receiptNo || null, paidFrom: f.paidFrom, method: f.method || null, note: f.note || null, vehicleReg: fuel ? f.vehicleReg || null : null, litres: fuel ? n(f.litres) : null, odometer: fuel ? n(f.odometer) : null };
};

function ReceiptForm({ f, setF, err, categories }: { f: Form; setF: (f: Form) => void; err: unknown; categories: string[] }) {
  const t = useT();
  const fe = (k: string) => fieldError(err, k);
  const num = (v: string) => v.replace(/[^\d.]/g, '');
  return (
    <div className="space-y-4">
      <Field label={t('rcp.amount')} error={fe('amount')}><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: num(e.target.value) })} className="h-14 text-2xl font-semibold" placeholder="0" /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('rcp.payee')} error={fe('payee')}><Input value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} placeholder={t('rcp.payeePh')} /></Field>
        <Field label={t('rcp.date')} error={fe('spentOn')}><Input type="date" max={schoolToday()} value={f.spentOn} onChange={(e) => setF({ ...f, spentOn: e.target.value })} /></Field>
      </div>
      <Field label={t('rcp.for')} error={fe('category')}>
        <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">{t('rcp.choose')}</option>{categories.map((c) => <option key={c} value={c}>{t(`rcp.cat.${c}` as Key)}</option>)}</Select>
      </Field>
      {f.category === FUEL && (
        <div className="animate-fade rounded-xl bg-sky-soft p-4">
          <p className="body-4 mb-3 flex items-center gap-2"><GasPump className="h-5 w-5 text-brand" /> {t('rcp.fuel')}</p>
          <div className="grid grid-cols-3 gap-3">
            <Field label={t('rcp.vehicle')}><Input value={f.vehicleReg} onChange={(e) => setF({ ...f, vehicleReg: e.target.value.toUpperCase() })} placeholder="KDA 123A" /></Field>
            <Field label={t('rcp.litres')} error={fe('litres')}><Input inputMode="decimal" value={f.litres} onChange={(e) => setF({ ...f, litres: num(e.target.value) })} /></Field>
            <Field label={t('rcp.odometer')} error={fe('odometer')}><Input inputMode="numeric" value={f.odometer} onChange={(e) => setF({ ...f, odometer: e.target.value.replace(/\D/g, '') })} /></Field>
          </div>
        </div>
      )}
      <div>
        <p className="label">{t('rcp.whose')}</p>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('rcp.whose')}>
          {(['school', 'own'] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={f.paidFrom === k} onClick={() => setF({ ...f, paidFrom: k })} className={clsx('body-5 min-h-[3rem] rounded-xl border px-3 py-2 leading-tight transition duration-300 ease-out', f.paidFrom === k ? 'border-brand bg-brand-soft font-semibold text-brand' : 'border-surface-line bg-white text-ink-soft')}>{t(`rcp.${k}` as Key)}</button>
          ))}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('rcp.no')} error={fe('receiptNo')}><Input value={f.receiptNo} onChange={(e) => setF({ ...f, receiptNo: e.target.value })} maxLength={60} /></Field>
        <Field label={t('rcp.note')}><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={300} placeholder={t('rcp.notePh')} /></Field>
      </div>
    </div>
  );
}

// ═════════════ Send a receipt
function SendModal({ open, receipt, categories, vehicleReg, onClose, onChanged }: { open: boolean; receipt: any | null; categories: string[]; vehicleReg: string | null; onClose: () => void; onChanged: () => void }) {
  const t = useT();
  const [r, setR] = useState<any | null>(null);
  const [f, setF] = useState<Form>(toForm(null));
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'reading' | 'sending' | 'removing'>(null);
  const [err, setErr] = useState<unknown>(null);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!open) return;
    setR(receipt);
    setF(toForm(receipt));
    setPreview(null);
    setErr(null);
    setSent(false);
  }, [open, receipt?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const photo = async (image: string) => {
    setPreview(image);
    setBusy('reading');
    setErr(null);
    try {
      const x = await api.post<any>('/finance/receipts', { image });
      setR(x);
      setF({ ...toForm(x), spentOn: x.spentOn ?? (x.aiUsed ? '' : schoolToday()), vehicleReg: x.vehicleReg ?? vehicleReg ?? '' });
      onChanged();
    } catch (e) {
      setErr(e);
      setPreview(null);
    } finally {
      setBusy(null);
    }
  };
  const send = async () => {
    setBusy('sending');
    setErr(null);
    try {
      await api.post(`/finance/receipts/${r.id}/send`, fromForm(f));
      setSent(true);
      onChanged();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    setBusy('removing');
    try {
      await api.del(`/finance/receipts/${r.id}`);
      onChanged();
      onClose();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={sent ? t('rcp.sentTitle') : r ? t('rcp.check') : t('rcp.add')}>
      {sent ? (
        <div className="space-y-4 py-2 text-center">
          <CheckCircle2 weight="fill" className="mx-auto h-16 w-16 animate-rise text-growth" />
          <p className="body-3 text-ink-soft">{t('rcp.sentBody', { amount: fmtMoney(Number(f.amount)) })}</p>
          <Button size="lg" className="w-full" onClick={onClose}>{t('common.done')}</Button>
        </div>
      ) : !r ? (
        <div className="space-y-4">
          {err ? <Alert tone="bad">{message(err)}</Alert> : null}
          {busy === 'reading' ? (
            <div className="space-y-3 text-center">
              {preview && <img src={preview} alt="" className="mx-auto max-h-64 rounded-xl border border-surface-line object-contain" />}
              <Spinner label={t('rcp.reading')} />
              <p className="body-6 text-ink-soft">{t('rcp.reading')}</p>
            </div>
          ) : (
            <>
              <p className="body-5 text-ink-soft">{t('rcp.intro')}</p>
              <PhotoPicker onPicked={photo} />
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {err ? <Alert tone="bad">{message(err)}</Alert> : null}
          {r.status === 'needs_info' && r.staffNote && <Alert tone="brand" title={t('rcp.asked')}>{r.staffNote}</Alert>}
          <div className="flex items-center gap-4">
            <Photo id={r.id} className="h-28 w-24 shrink-0" />
            <p className="body-5 text-ink-soft">{r.unreadable ? t('rcp.blurred') : r.aiProvider && r.amount != null ? t('rcp.read') : t('rcp.type')}</p>
          </div>
          <ReceiptForm f={f} setF={setF} err={err} categories={categories} />
          <Button size="lg" className="h-14 w-full" loading={busy === 'sending'} disabled={!!busy || !f.amount || !f.payee || !f.spentOn || !f.category} onClick={send}>{t('rcp.send')}</Button>
          {r.status === 'draft' && <Button variant="ghost" className="w-full" loading={busy === 'removing'} disabled={!!busy} onClick={remove}><Trash className="h-4 w-4" /> {t('rcp.discard')}</Button>}
        </div>
      )}
    </Modal>
  );
}

// ═════════════ Look at one receipt (and decide, for the bursar)
function ReviewModal({ id, categories, onClose, onChanged }: { id: string | null; categories: string[]; onClose: () => void; onChanged: () => void }) {
  const t = useT();
  const toast = useToast();
  const { can } = useAuth();
  const { data: r, error, reload } = useApi<any>(id ? `/finance/receipts/${id}` : null);
  const [f, setF] = useState<Form>(toForm(null));
  const [say, setSay] = useState<null | 'ask' | 'reject'>(null);
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    setF(toForm(r));
    setSay(null);
    setWords('');
    setErr(null);
  }, [r]);
  const decides = !!r && can('finance.manage') && !r.mine;
  const open = r && ['pending', 'needs_info'].includes(r.status);
  const act = async (path: string, body: object, done: string, close = true) => {
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/finance/receipts/${id}/${path}`, body);
      toast(done);
      onChanged();
      if (close) onClose();
      else reload();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const rows: [string, ReactNode][] = r
    ? ([
        [t('rcp.payee'), r.payee], [t('rcp.date'), r.spentOn && fmtDate(r.spentOn, { day: 'numeric', month: 'short', year: 'numeric' })], [t('rcp.for'), r.category && t(`rcp.cat.${r.category}` as Key)],
        [t('rcp.vehicle'), r.vehicleReg], [t('rcp.litres'), r.litres], [t('rcp.odometer'), r.odometer], [t('rcp.no'), r.receiptNo], [t('rcp.whose'), t(`rcp.${r.paidFrom}` as Key)], [t('rcp.note'), r.note],
      ] as [string, ReactNode][]).filter(([, v]) => v != null && v !== '')
    : [];
  return (
    <Modal open={!!id} onClose={onClose} wide title={r && r.id === id ? t('rcp.from', { name: r.claimedBy }) : t('rcp.title')}>
      {error ? <ErrorState error={error} onRetry={reload} /> : !r || r.id !== id ? <Skeleton className="h-72" /> : (
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-3">
            <Photo id={r.id} className="h-64 w-full sm:h-[26rem]" />
            <ul className="space-y-1">
              {r.trail.map((x: any, i: number) => <li key={i} className="caption-5 text-ink-soft">{t(`rcp.log.${x.action.replace('receipt.', '')}` as Key)} · {x.by} · {timeAgo(x.at)}</li>)}
            </ul>
          </div>
          <div className="space-y-4">
            {err ? <Alert tone="bad">{message(err)}</Alert> : null}
            <div className="flex items-center justify-between gap-3"><p className="money heading-4">{fmtMoney(r.amount ?? 0)}</p><Badge tone={STATUS[r.status].tone}>{t(decides && r.status === 'pending' ? 'rcp.review' : STATUS[r.status].key)}</Badge></div>
            {r.checks.map((x: any) => <p key={x.code} className="body-6 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-amber-800"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{t(`rcp.chk.${x.code}` as Key, { name: x.detail ?? '' })}</p>)}
            {r.staffNote && <p className="body-6 rounded-xl bg-surface-sunken px-3 py-2 text-ink-soft">“{r.staffNote}”</p>}
            {open && decides && !say ? <ReceiptForm f={f} setF={setF} err={err} categories={categories} /> : (
              <dl className="divide-y divide-surface-line">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2"><dt className="body-6 text-ink-soft">{k}</dt><dd className="body-5 text-right font-semibold">{v}</dd></div>)}</dl>
            )}
            {open && r.mine && can('finance.manage') && <Alert tone="brand">{t('rcp.notOwn')}</Alert>}
            {open && decides && (say ? (
              <div className="space-y-3">
                <Field label={t(say === 'ask' ? 'rcp.askLabel' : 'rcp.rejectLabel')} error={fieldError(err, 'note')}><Input autoFocus value={words} onChange={(e) => setWords(e.target.value)} maxLength={300} /></Field>
                <div className="grid grid-cols-2 gap-2"><Button variant="secondary" size="lg" onClick={() => setSay(null)}>{t('common.cancel')}</Button><Button size="lg" loading={busy} variant={say === 'reject' ? 'danger' : 'primary'} disabled={words.trim().length < 3} onClick={() => act(say, { note: words }, t(say === 'ask' ? 'rcp.askedDone' : 'rcp.rejectedDone'))}>{t('common.send')}</Button></div>
              </div>
            ) : (
              <div className="space-y-2">
                <Button size="lg" className="h-14 w-full" loading={busy} disabled={!f.amount || !f.payee || !f.spentOn || !f.category} onClick={() => act('approve', fromForm(f), t('rcp.approvedDone'))}><CheckCircle2 className="h-5 w-5" /> {t('rcp.approve', { amount: fmtMoney(Number(f.amount) || 0) })}</Button>
                <div className="grid grid-cols-2 gap-2"><Button variant="secondary" size="lg" disabled={busy} onClick={() => setSay('ask')}>{t('rcp.ask')}</Button><Button variant="secondary" size="lg" disabled={busy} onClick={() => setSay('reject')}>{t('rcp.reject')}</Button></div>
              </div>
            ))}
            {r.status === 'approved' && r.paidFrom === 'own' && (r.repaidAt ? <p className="body-5 flex items-center gap-2 text-growth"><CheckCircle2 className="h-5 w-5" /> {t('rcp.repaidOn', { date: fmtDate(r.repaidAt) })}</p> : decides ? <Button size="lg" className="w-full" loading={busy} onClick={() => act('repaid', {}, t('rcp.repaidDone'), false)}><HandCoins className="h-5 w-5" /> {t('rcp.markRepaid', { name: r.claimedBy })}</Button> : <p className="body-5 text-amber-700">{t('rcp.toRepay')}</p>)}
            {r.status === 'approved' && can('finance.view') && <Link to="/app/finance?tab=expenses" className="body-5 inline-block py-1 text-brand">{t('rcp.seeExpense')}</Link>}
          </div>
        </div>
      )}
    </Modal>
  );
}

function List({ rows, onOpen, who }: { rows: any[]; onOpen: (r: any) => void; who?: boolean }) {
  const t = useT();
  return (
    <ul className="divide-y divide-surface-line">
      {rows.map((r) => (
        <li key={r.id}>
          <button onClick={() => onOpen(r)} className="flex w-full items-center gap-3 px-4 py-3 text-left transition duration-300 ease-out hover:bg-surface-sunken sm:px-5">
            <img src={photoUrl(r.id)} alt="" loading="lazy" className="h-14 w-12 shrink-0 rounded-lg border border-surface-line bg-surface-sunken object-cover" />
            <span className="min-w-0 flex-1">
              <span className="body-4 block truncate">{r.payee ?? t('rcp.unfinished')}</span>
              <span className="caption-5 block text-ink-soft">{[who && r.claimedBy, r.category && t(`rcp.cat.${r.category}` as Key), r.spentOn && fmtDate(r.spentOn)].filter(Boolean).join(' · ')}</span>
              <span className="mt-1 flex flex-wrap gap-1"><Badge tone={STATUS[r.status].tone}>{t(who && r.status === 'pending' ? 'rcp.review' : STATUS[r.status].key)}</Badge>{r.status === 'approved' && r.paidFrom === 'own' && <Badge tone={r.repaidAt ? 'ok' : 'warn'}>{t(r.repaidAt ? 'rcp.repaid' : 'rcp.toRepay')}</Badge>}</span>
            </span>
            <span className="money body-4 shrink-0">{r.amount != null ? fmtMoney(r.amount) : ''}</span>
            <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ReceiptsPage() {
  const t = useT();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const reviews = can('finance.manage', 'finance.view');
  const tab = reviews && params.get('tab') === 'review' ? 'review' : 'mine';
  const [status, setStatus] = useState<'open' | 'approved' | 'rejected'>('open');
  const mine = useApi<any>('/finance/receipts/mine', { live: true });
  const all = useApi<any>(reviews ? `/finance/receipts?status=${status}` : null, { live: true });
  const [sending, setSending] = useState<{ receipt: any | null } | null>(params.get('new') ? { receipt: null } : null);
  const [looking, setLooking] = useState<string | null>(null);
  const changed = () => {
    mine.reload();
    all.reload();
  };
  const openMine = (r: any) => (['draft', 'needs_info'].includes(r.status) ? setSending({ receipt: r }) : setLooking(r.id));
  // From Home or the bell: open the receipt the bursar asked about.
  const wanted = params.get('open');
  useEffect(() => {
    const r = wanted && mine.data?.receipts.find((x: any) => x.id === wanted);
    if (!r) return;
    openMine(r);
    params.delete('open');
    setParams(params, { replace: true });
  }, [wanted, mine.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (mine.error) return <ErrorState error={mine.error} onRetry={mine.reload} />;
  if (!mine.data) return <Skeleton className="h-72" />;
  if (!mine.data.available) return <><PageHeader title={t('rcp.title')} /><Card><EmptyState icon={<Receipt />} title={t('rcp.notReady')} description={t('rcp.notReadyBody')} /></Card></>;
  const total = all.data?.waiting ?? 0;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title={t('rcp.title')} description={t('rcp.sub')} />
      {reviews && (
        <div role="tablist" className="flex gap-2">
          {(['mine', 'review'] as const).map((k) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setParams(k === 'review' ? { tab: 'review' } : {}, { replace: true })} className={clsx('body-4 h-11 rounded-full px-4 transition duration-300 ease-out', tab === k ? 'bg-brand text-white' : 'bg-white text-ink-soft shadow-card')}>{t(k === 'mine' ? 'rcp.mine' : 'rcp.review')}{k === 'review' && total > 0 && <span className={clsx('ml-2 rounded-full px-2 py-0.5 text-xs', tab === k ? 'bg-white/20' : 'bg-amber-100 text-amber-800')}>{total}</span>}</button>)}
        </div>
      )}
      {tab === 'mine' ? (
        <>
          <button onClick={() => setSending({ receipt: null })} className="flex w-full items-center gap-4 rounded-3xl bg-navy p-6 text-left text-white transition duration-300 ease-out active:scale-[0.99]">
            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-brand"><Camera weight="fill" className="h-8 w-8" /></span>
            <span><span className="heading-6 block">{t('rcp.add')}</span><span className="body-6 mt-1 block text-white/70">{t('rcp.addSub')}</span></span>
          </button>
          {mine.data.owed > 0 && <div className="flex items-center justify-between gap-3 rounded-card bg-amber-50 px-5 py-4"><span className="body-5 text-amber-900">{t('rcp.owed')}</span><span className="money heading-6 text-amber-900">{fmtMoney(mine.data.owed)}</span></div>}
          <Card title={t('rcp.mine')}>{mine.data.receipts.length ? <List rows={mine.data.receipts} onOpen={openMine} /> : <EmptyState icon={<Receipt />} title={t('rcp.none')} description={t('rcp.noneBody')} />}</Card>
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {(['open', 'approved', 'rejected'] as const).map((k) => <button key={k} aria-pressed={status === k} onClick={() => setStatus(k)} className={clsx('caption-3 h-9 rounded-full px-3.5', status === k ? 'bg-navy text-white' : 'bg-white text-ink-soft shadow-card')}>{t(`rcp.f.${k}` as Key)}</button>)}
          </div>
          {all.data?.toRepay > 0 && <div className="flex items-center justify-between gap-3 rounded-card bg-amber-50 px-5 py-4"><span className="body-5 text-amber-900">{t('rcp.schoolOwes')}</span><span className="money heading-6 text-amber-900">{fmtMoney(all.data.toRepay)}</span></div>}
          <Card>{all.error ? <ErrorState error={all.error} onRetry={all.reload} /> : !all.data ? <Skeleton className="h-48" /> : all.data.receipts.length ? <List who rows={all.data.receipts} onOpen={(r) => setLooking(r.id)} /> : <EmptyState icon={<CheckCircle2 />} title={t('rcp.clear')} description={t('rcp.clearBody')} />}</Card>
        </>
      )}
      <SendModal open={!!sending} receipt={sending?.receipt ?? null} categories={mine.data.categories} vehicleReg={mine.data.vehicleReg} onClose={() => setSending(null)} onChanged={changed} />
      <ReviewModal id={looking} categories={mine.data.categories} onClose={() => setLooking(null)} onChanged={changed} />
    </div>
  );
}
