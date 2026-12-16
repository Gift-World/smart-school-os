import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Camera, UploadSimple, Receipt, Bank, Trash, MagnifyingGlassPlus } from '@phosphor-icons/react';
import { AlertTriangle, CheckCircle2, ChevronRight, Clock, Plus, Search } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, fieldError, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney, schoolToday, timeAgo } from '../lib/format';
import { tr, useT, type Key } from '../lib/i18n';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, Skeleton, Spinner, useToast, type Tone } from '../components/ui';

/**
 * Deposit slips: parents send a photo of a bank slip / bank-app transfer / M-Pesa message; the
 * bursar checks what Owlbrain read and confirms it into a payment, rejects it or asks the parent.
 * Mounted from finance.tsx (Slips tab, alerts banner) and the parent fees card.
 */

// ═════════════ Photo: shrink in the browser before upload
const MAX_SIDE = 1600;
const MAX_URL = 1_900_000; // data URL characters (about 1.4 MB of JPEG)

function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error(tr('slip.badFile')));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      let q = 0.85;
      let out = canvas.toDataURL('image/jpeg', q);
      while (out.length > MAX_URL && q > 0.4) out = canvas.toDataURL('image/jpeg', (q -= 0.15));
      if (out.length > MAX_URL) return reject(new Error(tr('slip.tooBig')));
      resolve(out);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(tr('slip.badFile')));
    };
    img.src = url;
  });
}

/** "Take photo" (rear camera on phones) and "Upload" buttons. */
export function PhotoPicker({ onPicked, busy }: { onPicked: (dataUrl: string) => void; busy?: boolean }) {
  const t = useT();
  const cam = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    try {
      onPicked(await shrink(f));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="space-y-3">
      {err && <Alert tone="bad">{err}</Alert>}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button size="lg" onClick={() => cam.current?.click()} disabled={busy}><Camera className="h-5 w-5" /> {t('slip.takePhoto')}</Button>
        <Button size="lg" variant="secondary" onClick={() => file.current?.click()} disabled={busy}><UploadSimple className="h-5 w-5" /> {t('slip.upload')}</Button>
      </div>
      <p className="caption-5 text-center text-ink-soft">{t('slip.pickHint')}</p>
      <input ref={cam} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,image/*" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}

// ═════════════ Shared bits
type Flag = { code: string; tone: 'bad' | 'warn'; message: string };
const FLAG_KEY: Record<string, Key> = {
  duplicate: 'slip.flag.duplicate', amount: 'slip.flag.amount', account: 'slip.flag.account', no_school_account: 'slip.flag.noAccount',
  date_future: 'slip.flag.dateFuture', date_old: 'slip.flag.dateOld', date_missing: 'slip.flag.dateMissing', number_missing: 'slip.flag.numberMissing',
  currency: 'slip.flag.currency', other_learner: 'slip.flag.otherLearner', edited: 'slip.flag.edited', unreadable: 'slip.flag.unreadable',
  low_confidence: 'slip.flag.lowConfidence', not_in_bank: 'slip.flag.notInBank',
};

function Flags({ flags, compact, plain }: { flags: Flag[]; compact?: boolean; plain?: boolean }) {
  const t = useT();
  if (!flags?.length) return null;
  if (compact)
    return (
      <div className="flex flex-wrap gap-1">
        {flags.map((f) => <Badge key={f.code} tone={f.tone === 'bad' ? 'bad' : 'warn'}>{t(FLAG_KEY[f.code] ?? 'slip.flag.check')}</Badge>)}
      </div>
    );
  return (
    <ul className="space-y-1.5">
      {flags.map((f) => (
        <li key={f.code} className={clsx('flex items-start gap-2 rounded-xl px-3 py-2 text-sm', f.tone === 'bad' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800')}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span><span className="font-semibold">{t(FLAG_KEY[f.code] ?? 'slip.flag.check')}{plain ? '' : '.'}</span>{plain ? null : ` ${f.message}`}</span>
        </li>
      ))}
    </ul>
  );
}

const STATUS: Record<string, { key: Key; tone: Tone }> = {
  draft: { key: 'slip.st.draft', tone: 'neutral' },
  pending: { key: 'slip.st.pending', tone: 'warn' },
  needs_info: { key: 'slip.st.needsInfo', tone: 'brand' },
  confirmed: { key: 'slip.st.confirmed', tone: 'ok' },
  rejected: { key: 'slip.st.rejected', tone: 'bad' },
};
function StatusBadge({ status }: { status: string }) {
  const t = useT();
  const s = STATUS[status] ?? STATUS.pending;
  return <Badge tone={s.tone}>{t(s.key)}</Badge>;
}

const imageUrl = (id: string, v?: string) => `/api/finance/slips/${id}/image${v ? `?v=${encodeURIComponent(v)}` : ''}`;

/** Photo that opens full size when tapped. */
function SlipPhoto({ id, className }: { id: string; className?: string }) {
  const t = useT();
  const [zoom, setZoom] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setZoom(true)} className={clsx('group relative block overflow-hidden rounded-xl border border-surface-line bg-surface-sunken', className)} aria-label={t('slip.zoom')}>
        <img src={imageUrl(id)} alt={t('slip.photoAlt')} className="h-full w-full object-contain" loading="lazy" />
        <span className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-ink shadow-card"><MagnifyingGlassPlus className="h-4 w-4" /></span>
      </button>
      {zoom && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/85 p-3" onClick={() => setZoom(false)} role="dialog" aria-label={t('slip.photoAlt')}>
          <img src={imageUrl(id)} alt={t('slip.photoAlt')} className="max-h-full max-w-full object-contain" />
          <button type="button" className="absolute right-3 top-3 rounded-full bg-white px-3 py-1.5 text-sm font-semibold text-ink">{t('common.close')}</button>
        </div>
      )}
    </>
  );
}

type FormState = { amount: string; date: string; slipNo: string; bankName: string; branch: string; accountNo: string; accountName: string; depositorName: string; narration: string };
const toForm = (s: any): FormState => ({
  amount: s?.amount != null ? String(s.amount) : '', date: s?.date ?? '', slipNo: s?.slipNo ?? '', bankName: s?.bankName ?? '', branch: s?.branch ?? '',
  accountNo: s?.accountNo ?? '', accountName: s?.accountName ?? '', depositorName: s?.depositorName ?? '', narration: s?.narration ?? '',
});
const fromForm = (f: FormState) => ({
  amount: f.amount === '' ? null : Number(f.amount), date: f.date || null, slipNo: f.slipNo || null, bankName: f.bankName || null, branch: f.branch || null,
  accountNo: f.accountNo || null, accountName: f.accountName || null, depositorName: f.depositorName || null, narration: f.narration || null,
});

function SlipForm({ f, setF, err, full }: { f: FormState; setF: (f: FormState) => void; err: unknown; full?: boolean }) {
  const t = useT();
  const [more, setMore] = useState(!!full);
  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: k === 'amount' ? e.target.value.replace(/[^\d.]/g, '') : e.target.value });
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('slip.amount')} error={fieldError(err, 'amount')}><Input inputMode="decimal" value={f.amount} onChange={set('amount')} placeholder="0" /></Field>
        <Field label={t('slip.date')} error={fieldError(err, 'date')}><Input type="date" max={schoolToday()} value={f.date} onChange={set('date')} /></Field>
        <Field label={t('slip.number')} error={fieldError(err, 'slipNo')} hint={t('slip.numberHint')}><Input value={f.slipNo} onChange={(e) => setF({ ...f, slipNo: e.target.value.toUpperCase() })} /></Field>
        <Field label={t('slip.bank')}><Input value={f.bankName} onChange={set('bankName')} placeholder="Equity, KCB, M-Pesa…" /></Field>
        <Field label={t('slip.reference')} hint={t('slip.referenceHint')} className="sm:col-span-2"><Input value={f.narration} onChange={set('narration')} /></Field>
      </div>
      {more ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('slip.depositor')}><Input value={f.depositorName} onChange={set('depositorName')} /></Field>
          <Field label={t('slip.branch')}><Input value={f.branch} onChange={set('branch')} /></Field>
          <Field label={t('slip.accountNo')}><Input value={f.accountNo} onChange={set('accountNo')} /></Field>
          <Field label={t('slip.accountName')}><Input value={f.accountName} onChange={set('accountName')} /></Field>
        </div>
      ) : (
        <button type="button" onClick={() => setMore(true)} className="text-sm font-semibold text-brand">{t('slip.moreDetails')}</button>
      )}
    </div>
  );
}

const errText = (e: unknown) => (e instanceof Error ? e.message : null);

// ═════════════ Parent: "Send deposit slip" on a child's fees card
export function ParentSlips({ studentId, name, onChanged }: { studentId: string; name: string; onChanged?: () => void }) {
  const t = useT();
  const { data, reload } = useApi<{ slips: any[]; available: boolean }>(`/finance/my/children/${studentId}/slips`, { live: true });
  const [open, setOpen] = useState<null | { slip: any | null }>(null);
  if (data && !data.available) return null;
  const slips = data?.slips ?? [];
  const visible = slips.slice(0, 4);
  return (
    <div className="border-t border-surface-line px-5 py-4">
      <Button variant="secondary" className="w-full" onClick={() => setOpen({ slip: null })}><Receipt className="h-5 w-5" /> {t('slip.send')}</Button>
      <p className="caption-5 mt-1.5 text-center text-ink-soft">{t('slip.sendHint')}</p>
      {visible.length > 0 && (
        <ul className="mt-3 divide-y divide-surface-line rounded-xl border border-surface-line">
          {visible.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => ['draft', 'needs_info'].includes(s.status) && setOpen({ slip: s })} className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left">
                <span className="min-w-0">
                  <span className="money block text-sm font-medium">{s.amount != null ? fmtMoney(s.amount) : t('slip.noAmount')}{s.slipNo ? <span className="font-normal text-ink-soft"> · {s.slipNo}</span> : null}</span>
                  <span className="block text-xs text-ink-soft">
                    {s.status === 'confirmed' && s.receiptNo ? t('slip.receiptIs', { no: s.receiptNo }) : s.status === 'rejected' ? t('slip.whyRejected', { reason: s.staffNote ?? '' }) : s.status === 'needs_info' ? t('slip.schoolAsks', { note: s.staffNote ?? '' }) : s.status === 'draft' ? t('slip.notSent') : t('slip.sentAgo', { when: timeAgo(s.submittedAt ?? s.createdAt) })}
                  </span>
                </span>
                <StatusBadge status={s.status} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <ParentSlipModal
        open={!!open}
        slip={open?.slip ?? null}
        studentId={studentId}
        name={name}
        onClose={() => { setOpen(null); reload(); }}
        onSent={() => { reload(); onChanged?.(); }}
      />
    </div>
  );
}

function ParentSlipModal({ open, slip: initial, studentId, name, onClose, onSent }: { open: boolean; slip: any | null; studentId: string; name: string; onClose: () => void; onSent: () => void }) {
  const t = useT();
  const [slip, setSlip] = useState<any | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [f, setF] = useState<FormState>(toForm(null));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<null | 'reading' | 'sending' | 'removing'>(null);
  const [err, setErr] = useState<unknown>(null);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!open) return;
    setSlip(initial);
    setF(toForm(initial));
    setNote(initial?.parentNote ?? '');
    setPreview(null);
    setErr(null);
    setSent(false);
  }, [open, initial?.id]); // eslint-disable-line
  const upload = async (dataUrl: string) => {
    setPreview(dataUrl);
    setBusy('reading');
    setErr(null);
    try {
      const s = await api.post<any>(`/finance/my/children/${studentId}/slips`, { image: dataUrl });
      setSlip(s);
      setF(toForm(s));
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
      await api.post(`/finance/my/slips/${slip.id}/submit`, { ...fromForm(f), note: note || null });
      setSent(true);
      onSent();
    } catch (e) {
      setErr(e);
      if (e instanceof ApiError && e.status !== 422) {
        // Show the latest checks (e.g. duplicate) under the form.
        api.get<any>(`/finance/my/children/${studentId}/slips`).then((r) => setSlip(r.slips.find((x: any) => x.id === slip.id) ?? slip)).catch(() => undefined);
      }
    } finally {
      setBusy(null);
    }
  };
  const discard = async () => {
    if (!slip) return onClose();
    setBusy('removing');
    try {
      await api.del(`/finance/my/slips/${slip.id}`);
    } catch {
      /* already gone */
    }
    setBusy(null);
    onClose();
  };
  return (
    <Modal open={open} onClose={onClose} title={sent ? t('slip.sentTitle') : t('slip.sendFor', { name })}>
      {sent ? (
        <div className="space-y-4 text-center">
          <CheckCircle2 weight="fill" className="mx-auto h-12 w-12 text-growth" />
          <p className="body-6 text-ink-soft">{t('slip.sentBody')}</p>
          <Button className="w-full" onClick={onClose}>{t('common.done')}</Button>
        </div>
      ) : !slip ? (
        <div className="space-y-4">
          {errText(err) && <Alert tone="bad">{errText(err)}</Alert>}
          {busy === 'reading' ? (
            <div className="space-y-3 text-center">
              {preview && <img src={preview} alt="" className="mx-auto max-h-56 rounded-xl border border-surface-line object-contain" />}
              <Spinner label={t('slip.reading')} />
              <p className="body-6 text-ink-soft">{t('slip.reading')}</p>
            </div>
          ) : (
            <>
              <p className="body-6 text-ink-soft">{t('slip.intro')}</p>
              <PhotoPicker onPicked={upload} />
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {errText(err) && <Alert tone="bad">{errText(err)}</Alert>}
          {slip.status === 'needs_info' && slip.staffNote && <Alert tone="brand" title={t('slip.schoolAsked')}>{slip.staffNote}</Alert>}
          <div className="flex items-start gap-3">
            <SlipPhoto id={slip.id} className="h-24 w-20 shrink-0" />
            <p className="caption-5 text-ink-soft">{slip.aiProvider && slip.amount != null ? t('slip.checkRead') : t('slip.typeIt')}</p>
          </div>
          <Flags flags={(slip.flags ?? []).filter((x: Flag) => !['amount', 'number_missing', 'date_missing'].includes(x.code))} plain />
          <SlipForm f={f} setF={setF} err={err} />
          <Field label={t('slip.note')}><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            {slip.status === 'draft' ? <Button variant="ghost" onClick={discard} loading={busy === 'removing'}><Trash className="h-4 w-4" /> {t('slip.discard')}</Button> : <span />}
            <Button size="lg" onClick={send} loading={busy === 'sending'} disabled={!f.amount || !f.slipNo || !f.date}>{t('slip.sendToSchool')}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ═════════════ Finance page: alert banner + "Slips to confirm" tab
export function SlipAlerts() {
  const t = useT();
  const { can } = useAuth();
  const { data } = useApi<any>(can('finance.collect', 'finance.view', 'finance.manage') ? '/finance/slips' : null, { live: true });
  if (!data?.available || (!data.counts.waiting && !data.counts.notInBank)) return null;
  return (
    <div className="mb-4 grid gap-2 sm:grid-cols-2">
      {data.counts.waiting > 0 && (
        <Link to="?tab=slips" className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <Clock className="h-5 w-5 shrink-0" />
          <span className="flex-1">{t('slip.waitingBanner', { n: data.counts.waiting, count: data.counts.waiting })}</span>
          <ChevronRight className="h-4 w-4" />
        </Link>
      )}
      {data.counts.notInBank > 0 && (
        <Link to="?tab=slips&view=confirmed" className="flex items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <span className="flex-1">{t('slip.notInBankBanner', { n: data.counts.notInBank, count: data.counts.notInBank })}</span>
          <ChevronRight className="h-4 w-4" />
        </Link>
      )}
    </div>
  );
}

export function SlipsTab() {
  const t = useT();
  const { can } = useAuth();
  const initial = new URLSearchParams(window.location.search).get('view');
  const [view, setView] = useState<'open' | 'confirmed' | 'rejected'>(initial === 'confirmed' || initial === 'rejected' ? initial : 'open');
  const { data, error, loading, reload } = useApi<any>(`/finance/slips?status=${view}`, { live: true });
  const [review, setReview] = useState<string | null>(null);
  const [office, setOffice] = useState(false);
  const views: { key: typeof view; label: Key }[] = [
    { key: 'open', label: 'slip.view.open' },
    { key: 'confirmed', label: 'slip.view.confirmed' },
    { key: 'rejected', label: 'slip.view.rejected' },
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 rounded-xl bg-surface-sunken p-1">
          {views.map((v) => (
            <button key={v.key} type="button" onClick={() => setView(v.key)} className={clsx('rounded-lg px-3 py-1.5 text-sm font-semibold transition', view === v.key ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>
              {t(v.label)}{v.key === 'open' && data?.counts?.waiting ? ` (${data.counts.waiting})` : ''}
            </button>
          ))}
        </div>
        {can('finance.collect') && <Button onClick={() => setOffice(true)}><Camera className="h-4 w-4" /> {t('slip.fromPhoto')}</Button>}
      </div>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="space-y-2"><Skeleton className="h-20" /><Skeleton className="h-20" /></div>
      ) : !data.available ? (
        <Alert tone="warn">{t('slip.needsUpdate')}</Alert>
      ) : (
        <>
          {data.notInBank.length > 0 && (
            <Card title={<span className="flex items-center gap-2 text-red-700"><AlertTriangle className="h-4 w-4" /> {t('slip.notInBankTitle')}</span>} subtitle={t('slip.notInBankHint')}>
              <SlipList slips={data.notInBank} onOpen={setReview} />
            </Card>
          )}
          {data.slips.length === 0 ? (
            <EmptyState icon={<Receipt />} title={t(view === 'open' ? 'slip.emptyOpen' : 'slip.emptyOther')} description={view === 'open' ? t('slip.emptyOpenHint') : undefined} />
          ) : (
            <Card title={t(views.find((v) => v.key === view)!.label)}>
              <SlipList slips={data.slips} onOpen={setReview} />
            </Card>
          )}
          <SchoolAccounts />
        </>
      )}
      <SlipReviewModal id={review} onClose={() => setReview(null)} onChanged={reload} />
      <OfficeSlipModal open={office} onClose={() => setOffice(false)} onCreated={(id) => { setOffice(false); reload(); setReview(id); }} />
    </div>
  );
}

function SlipList({ slips, onOpen }: { slips: any[]; onOpen: (id: string) => void }) {
  const t = useT();
  return (
    <ul className="divide-y divide-surface-line">
      {slips.map((s) => (
        <li key={s.id}>
          <button type="button" onClick={() => onOpen(s.id)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-surface-sunken/60">
            <img src={imageUrl(s.id)} alt="" loading="lazy" className="h-14 w-12 shrink-0 rounded-lg border border-surface-line bg-surface-sunken object-cover" />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2">
                <span className="truncate font-medium">{s.studentName}</span>
                <span className="text-xs text-ink-soft">{t('common.adm', { no: s.admissionNo })}{s.className ? ` · ${s.className}` : ''}</span>
              </span>
              <span className="money block text-sm">{s.amount != null ? fmtMoney(s.amount) : t('slip.noAmount')}<span className="text-ink-soft">{s.slipNo ? ` · ${s.slipNo}` : ''}{s.date ? ` · ${fmtDate(s.date)}` : ''}{s.bankName ? ` · ${s.bankName}` : ''}</span></span>
              <span className="mt-1 block text-xs text-ink-soft">{s.source === 'office' ? t('slip.fromOffice') : t('slip.fromParent', { name: s.uploadedBy ?? '' })} · {timeAgo(s.submittedAt ?? s.createdAt)}{s.receiptNo ? ` · ${s.receiptNo}` : ''}{s.seenInBankAt ? ` · ${t('slip.seenInBank')}` : ''}</span>
              {s.status !== 'confirmed' && s.flags?.length > 0 && <span className="mt-1 block"><Flags flags={s.flags} compact /></span>}
            </span>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <StatusBadge status={s.status} />
              {s.notInBank && <Badge tone="bad">{t('slip.flag.notInBank')}</Badge>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function SlipReviewModal({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const t = useT();
  const toast = useToast();
  const { can } = useAuth();
  const { data: s, error, loading, reload } = useApi<any>(id ? `/finance/slips/${id}` : null);
  const [f, setF] = useState<FormState>(toForm(null));
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<null | 'confirm' | 'reject' | 'ask' | 'save'>(null);
  const [mode, setMode] = useState<null | 'reject' | 'ask'>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    if (s && s.id === id) setF(toForm(s));
    setErr(null);
    setMode(null);
    setText('');
  }, [s?.id, s?.updatedAt]); // eslint-disable-line
  const open = s && ['draft', 'pending', 'needs_info'].includes(s.status);
  const act = async (kind: 'confirm' | 'reject' | 'ask' | 'save') => {
    setBusy(kind);
    setErr(null);
    try {
      if (kind === 'confirm') {
        const r = await api.post<any>(`/finance/slips/${id}/confirm`, fromForm(f));
        toast(t('slip.confirmedToast', { no: r.receiptNo }));
      } else if (kind === 'save') {
        await api.patch(`/finance/slips/${id}`, fromForm(f));
      } else {
        await api.post(`/finance/slips/${id}/${kind}`, kind === 'reject' ? { reason: text } : { note: text });
        toast(t(kind === 'reject' ? 'slip.rejectedToast' : 'slip.askedToast'));
      }
      onChanged();
      reload();
    } catch (e) {
      setErr(e);
      if (kind === 'confirm') reload();
    } finally {
      setBusy(null);
    }
  };
  const blocked = (s?.flags ?? []).some((x: Flag) => x.tone === 'bad');
  return (
    <Modal open={!!id} onClose={onClose} title={t('slip.reviewTitle')} wide>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !s ? (
        <Skeleton className="h-64" />
      ) : s ? (
        <div className="grid gap-5 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div className="space-y-3">
            <SlipPhoto id={s.id} className="h-72 w-full md:h-96" />
            <div className="rounded-xl bg-surface-sunken px-3 py-2 text-sm">
              <p className="font-semibold">{s.studentName}</p>
              <p className="text-xs text-ink-soft">{t('common.adm', { no: s.admissionNo })}{s.className ? ` · ${s.className}` : ''} · {s.balance > 0 ? t('slip.owes', { amount: fmtMoney(s.balance) }) : t('slip.noBalance')}</p>
              <p className="mt-1 text-xs text-ink-soft">{s.source === 'office' ? t('slip.fromOffice') : t('slip.fromParent', { name: s.uploadedBy ?? '' })}</p>
              {s.parentNote && <p className="mt-1 text-xs">“{s.parentNote}”</p>}
            </div>
          </div>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={s.status} />
              {s.aiProvider ? <Badge tone="brand">{t('slip.readBy', { pct: s.aiConfidence != null ? Math.round(s.aiConfidence * 100) : '—' })}</Badge> : <Badge>{t('slip.typed')}</Badge>}
              {s.seenInBankAt && <Badge tone="ok"><Bank className="h-3 w-3" /> {t('slip.seenInBank')}</Badge>}
              {s.notInBank && <Badge tone="bad">{t('slip.flag.notInBank')}</Badge>}
            </div>
            {errText(err) && <Alert tone="bad">{errText(err)}</Alert>}
            {s.status === 'confirmed' && (
              <Alert tone="ok" title={t('slip.confirmedTitle', { no: s.receiptNo ?? '' })}>{t('slip.confirmedBy', { name: s.decidedBy ?? '', when: timeAgo(s.decidedAt) })}</Alert>
            )}
            {s.status === 'rejected' && <Alert tone="bad" title={t('slip.st.rejected')}>{s.staffNote}</Alert>}
            {s.status === 'needs_info' && <Alert tone="brand" title={t('slip.askedParent')}>{s.staffNote}</Alert>}
            {(s.aiWarnings ?? []).length > 0 && open && <p className="caption-5 text-ink-soft">{t('slip.readerNotes')}: {(s.aiWarnings as string[]).join(' · ')}</p>}
            {open && <Flags flags={s.flags ?? []} />}
            {open ? (
              <SlipForm f={f} setF={setF} err={err} full />
            ) : (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                {([['slip.amount', s.amount != null ? fmtMoney(s.amount) : '—'], ['slip.date', s.date ? fmtDate(s.date, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'], ['slip.number', s.slipNo ?? '—'], ['slip.bank', s.bankName ?? '—'], ['slip.reference', s.narration ?? '—'], ['slip.depositor', s.depositorName ?? '—'], ['slip.accountNo', s.accountNo ?? '—']] as [Key, string][]).map(([k, v]) => (
                  <div key={k}><dt className="text-xs text-ink-soft">{t(k)}</dt><dd className="font-medium">{v}</dd></div>
                ))}
              </dl>
            )}
            {open && can('finance.collect') && (
              mode ? (
                <div className="space-y-2 rounded-xl border border-surface-line p-3">
                  <Field label={t(mode === 'reject' ? 'slip.rejectReason' : 'slip.askNote')} error={fieldError(err, 'reason') ?? fieldError(err, 'note')}>
                    <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder={t(mode === 'reject' ? 'slip.rejectPlaceholder' : 'slip.askPlaceholder')} />
                  </Field>
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={() => setMode(null)}>{t('common.cancel')}</Button>
                    <Button variant={mode === 'reject' ? 'danger' : 'primary'} loading={busy === mode} disabled={text.trim().length < 3} onClick={() => act(mode)}>{t(mode === 'reject' ? 'slip.reject' : 'slip.askSend')}</Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="ghost" onClick={() => act('save')} loading={busy === 'save'}>{t('slip.save')}</Button>
                  {s.source === 'parent' && <Button variant="secondary" onClick={() => setMode('ask')}>{t('slip.ask')}</Button>}
                  <Button variant="secondary" onClick={() => setMode('reject')}>{t('slip.reject')}</Button>
                  <Button onClick={() => act('confirm')} loading={busy === 'confirm'} disabled={!f.amount || !f.slipNo || !f.date}>
                    <CheckCircle2 className="h-4 w-4" /> {t('slip.confirm')}
                  </Button>
                </div>
              )
            )}
            {open && blocked && <p className="caption-5 text-red-700">{t('slip.blockedHint')}</p>}
            {s.trail?.length > 0 && (
              <details className="rounded-xl border border-surface-line px-3 py-2 text-sm">
                <summary className="cursor-pointer font-semibold">{t('slip.trail')}</summary>
                <ul className="mt-2 space-y-1 text-xs text-ink-soft">
                  {s.trail.map((a: any, i: number) => (
                    <li key={i}><span className="font-medium text-ink">{trailLabel(a.action)}</span> · {a.by ?? '—'} · {fmtDate(a.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{a.data?.changes ? ` · ${Object.keys(a.data.changes).join(', ')}` : ''}{a.data?.reason ? ` · ${a.data.reason}` : ''}{a.data?.note ? ` · ${a.data.note}` : ''}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

const TRAIL: Record<string, Key> = {
  'slip.uploaded': 'slip.tr.uploaded', 'slip.read': 'slip.tr.read', 'slip.edited': 'slip.tr.edited', 'slip.submitted': 'slip.tr.submitted',
  'slip.confirmed': 'slip.tr.confirmed', 'slip.rejected': 'slip.tr.rejected', 'slip.asked': 'slip.tr.asked', 'slip.seen_in_bank': 'slip.tr.seen',
  'payment.recorded': 'slip.tr.payment', 'payment.confirmed': 'slip.tr.receipt',
};
const trailLabel = (a: string) => (TRAIL[a] ? tr(TRAIL[a]) : a);

function OfficeSlipModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const t = useT();
  const [learner, setLearner] = useState<any | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const { data: found, loading } = useApi<any[]>(q.trim().length >= 2 && !learner ? `/finance/learners?q=${encodeURIComponent(q.trim())}` : null);
  useEffect(() => {
    if (!open) return;
    setLearner(null);
    setQ('');
    setErr(null);
    setPreview(null);
  }, [open]);
  const upload = async (dataUrl: string) => {
    setPreview(dataUrl);
    setBusy(true);
    setErr(null);
    try {
      const s = await api.post<any>('/finance/slips', { studentId: learner.id, image: dataUrl });
      onCreated(s.id);
    } catch (e) {
      setErr(e);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('slip.fromPhoto')}>
      <div className="space-y-4">
        {errText(err) && <Alert tone="bad">{errText(err)}</Alert>}
        <Field label={t('slip.learner')}>
          {learner ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-surface-line bg-surface-sunken px-3 py-2">
              <span className="min-w-0"><span className="block truncate font-medium">{learner.name}</span><span className="text-xs text-ink-soft">{t('common.adm', { no: learner.admissionNo })}{learner.balance > 0 ? ` · ${t('slip.owes', { amount: fmtMoney(learner.balance) })}` : ''}</span></span>
              <Button size="sm" variant="ghost" onClick={() => setLearner(null)} disabled={busy}>{t('slip.change')}</Button>
            </div>
          ) : (
            <div>
              <div className="relative">
                <Search className="absolute left-3 top-3 h-4 w-4 text-ink-faint" />
                <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('slip.searchLearner')} className="pl-9" />
              </div>
              {q.trim().length >= 2 && (
                <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-surface-line">
                  {loading && !found ? <p className="p-3 text-sm text-ink-soft">…</p> : !found?.length ? <p className="p-3 text-sm text-ink-soft">{t('slip.noLearner')}</p> : found.slice(0, 10).map((l) => (
                    <button key={l.id} type="button" onClick={() => setLearner(l)} className="flex w-full items-center justify-between gap-3 border-b border-surface-line px-3 py-2 text-left last:border-0 hover:bg-surface-sunken">
                      <span className="min-w-0"><span className="block truncate text-sm font-medium">{l.name}</span><span className="text-xs text-ink-soft">{t('common.adm', { no: l.admissionNo })} · {l.className ?? '—'}</span></span>
                      <Plus className="h-4 w-4 text-ink-soft" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </Field>
        {learner && (busy ? (
          <div className="space-y-3 text-center">
            {preview && <img src={preview} alt="" className="mx-auto max-h-56 rounded-xl border border-surface-line object-contain" />}
            <Spinner label={t('slip.reading')} />
            <p className="body-6 text-ink-soft">{t('slip.reading')}</p>
          </div>
        ) : (
          <PhotoPicker onPicked={upload} />
        ))}
      </div>
    </Modal>
  );
}

/** The school's bank accounts: every slip's account number is checked against these. */
function SchoolAccounts() {
  const t = useT();
  const { can } = useAuth();
  const { data, reload } = useApi<any[]>('/finance/bank-accounts');
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ bankName: '', branch: '', accountNumber: '', accountName: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const manage = can('finance.manage');
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/finance/bank-accounts', { ...f, branch: f.branch || null, accountName: f.accountName || null });
      setAdding(false);
      setF({ bankName: '', branch: '', accountNumber: '', accountName: '' });
      reload();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={<span className="flex items-center gap-2"><Bank className="h-4 w-4" /> {t('slip.accountsTitle')}</span>} subtitle={t('slip.accountsHint')} action={manage && !adding ? <Button size="sm" variant="secondary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t('slip.addAccount')}</Button> : undefined}>
      <div className="px-4 pb-4">
        {!data?.length && !adding && <p className="body-6 text-ink-soft">{t('slip.noAccounts')}</p>}
        {!!data?.length && (
          <ul className="divide-y divide-surface-line">
            {data.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0"><span className="font-medium">{a.bankName}</span>{a.branch ? <span className="text-ink-soft"> · {a.branch}</span> : null}<span className="block text-xs text-ink-soft">{a.accountNumber}{a.accountName ? ` · ${a.accountName}` : ''}</span></span>
                {manage && <Button size="sm" variant="ghost" onClick={async () => { await api.del(`/finance/bank-accounts/${a.id}`); reload(); }} aria-label={t('slip.remove')}><Trash className="h-4 w-4" /></Button>}
              </li>
            ))}
          </ul>
        )}
        {adding && (
          <div className="mt-2 space-y-3">
            {errText(err) && <Alert tone="bad">{errText(err)}</Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('slip.bank')} error={fieldError(err, 'bankName')}><Input value={f.bankName} onChange={(e) => setF({ ...f, bankName: e.target.value })} /></Field>
              <Field label={t('slip.branch')}><Input value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })} /></Field>
              <Field label={t('slip.accountNo')} error={fieldError(err, 'accountNumber')}><Input value={f.accountNumber} onChange={(e) => setF({ ...f, accountNumber: e.target.value })} /></Field>
              <Field label={t('slip.accountName')}><Input value={f.accountName} onChange={(e) => setF({ ...f, accountName: e.target.value })} /></Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setAdding(false)}>{t('common.cancel')}</Button>
              <Button onClick={save} loading={busy} disabled={!f.bankName || !f.accountNumber}>{t('slip.save')}</Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
