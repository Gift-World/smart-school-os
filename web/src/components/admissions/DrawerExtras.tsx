import { say } from '../../lib/say';
import { useState, type FormEvent, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { Camera, Trash } from '@phosphor-icons/react';
import { Alert, Badge, Button, Field, Input, Select, Spinner, useToast, type Tone } from '../ui';
import { api, fieldError } from '../../lib/api';
import { fmtDate, fmtMoney, schoolToday } from '../../lib/format';
import { shrinkPhoto } from './photo';
import { useOverPlaces } from './over';

/** The parts of the applicant drawer that came with faster admissions. Hidden on a database without them. */
export interface FasterDetail {
  faster: boolean; replyBy: string | null; offerExpired: boolean; place: { places: number; taken: number; left: number } | null;
  photos: { id: string; kind: string; bytes: number; createdAt: string; uploadedBy: string | null }[];
  deposits: { id: string; amount: number; method: string; channel: string; status: string; reference: string | null; receiptNo: string | null; failure: string | null; at: string; recordedBy: string | null }[];
  depositAmount: number | null; canDeposit: boolean;
  transfer: {
    className: string | null; levelName: string | null; guardians: { fullName: string; phone: string; relationship: string; primary: boolean }[];
    results: { period: string; subjects: { subject: string; level: string; average: number | null }[] } | null;
    attendance: { marked: number; present: number; absent: number; late: number; rate: number | null } | null;
    health: { allergies: string[]; conditions: string | null; diet: string; dietNotes: string | null; severe: boolean } | null; takenOn: string;
  } | null;
}
const KIND: Record<string, string> = { birth_certificate: 'Birth certificate', report_card: 'Report card', passport_photo: 'Passport photo', other: 'Other' };

export function Photos({ appId, photos, onChanged }: { appId: string; photos: FasterDetail['photos']; onChanged: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState('birth_certificate');
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      toast(done);
      setSure(null);
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const add = (f: File | undefined) =>
    f &&
    run(async () => {
      const image = await shrinkPhoto(f).catch((e: Error) => {
        throw new Error(e.message === 'big' ? 'That photo is too large. Try again from a little further away.' : 'That photo could not be opened. Use a JPEG or PNG.');
      });
      await api.post(`/admissions/applications/${appId}/documents`, { kind, image });
    }, 'Photo added');
  return (
    <div className="mt-3 space-y-3">
      {photos.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {photos.map((p) => (
            <li key={p.id} className="overflow-hidden rounded-xl border border-surface-line">
              <a href={`/api/admissions/documents/${p.id}/image`} target="_blank" rel="noopener noreferrer"><img loading="lazy" src={`/api/admissions/documents/${p.id}/image`} alt={KIND[p.kind]} className="h-28 w-full bg-surface-sunken object-cover" /></a>
              {sure === p.id ? (
                <div className="flex">
                  <button disabled={busy} onClick={() => run(() => api.del(`/admissions/documents/${p.id}`), 'Photo deleted')} className="min-h-11 flex-1 text-xs font-semibold text-bad">Delete</button>
                  <button onClick={() => setSure(null)} className="min-h-11 flex-1 text-xs font-semibold text-ink-soft">Keep</button>
                </div>
              ) : (
                <div className="flex items-center justify-between pl-2">
                  <span className="caption-5 leading-snug">{KIND[p.kind]}</span>
                  <button aria-label={`Delete ${KIND[p.kind]}`} onClick={() => setSure(p.id)} className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-ink-faint hover:text-bad"><Trash className="h-4 w-4" /></button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {photos.length < 4 && (
        <div className="flex flex-wrap gap-2">
          <Select aria-label="Kind of document" className="min-h-11 !w-auto" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
          <label className={clsx('relative inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-surface-line px-4 text-sm font-semibold focus-within:ring-2 focus-within:ring-brand/60 hover:bg-surface-sunken', busy && 'pointer-events-none opacity-60')}>
            {busy ? <span className="[&>*]:!py-0"><Spinner /></span> : <><Camera className="h-5 w-5" /> Add photo</>}
            <input type="file" accept="image/*" aria-label="Add photo" disabled={busy} className="absolute inset-0 cursor-pointer opacity-0" onChange={(e) => { void add(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
      )}
    </div>
  );
}

/** Reply-by date on an offer. Moving an ended date forward takes the place again, so the grade can be full. */
export function ReplyBy({ appId, replyBy, expired, onChanged }: { appId: string; replyBy: string | null; expired: boolean; onChanged: () => void }) {
  const toast = useToast();
  const over = useOverPlaces();
  const [date, setDate] = useState(replyBy ?? '');
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await over.attempt(async (overPlaces) => {
        await api.put(`/admissions/applications/${appId}/reply-by`, { replyBy: date || null, overPlaces });
        toast('Reply date saved');
        onChanged();
      });
    } catch (e2) {
      toast((e2 as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      {expired && replyBy && <Alert tone="warn" title="No reply in time">The offer ended on {fmtDate(replyBy)}, so the place is free again. Set a new date to keep it for them.</Alert>}
      <form onSubmit={save} className="flex flex-wrap items-end gap-2">
        <Field label="Reply by"><Input type="date" className="min-h-11" min={schoolToday()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Button type="submit" variant="secondary" className="!h-11" loading={busy} disabled={date === (replyBy ?? '')}>Save date</Button>
      </form>
      {over.notice}
    </div>
  );
}

const PAY: Record<string, { label: string; tone: Tone }> = {
  unmatched: { label: 'Held', tone: 'ok' }, confirmed: { label: 'On their fees', tone: 'ok' }, pending: { label: 'Waiting', tone: 'warn' }, failed: { label: 'Failed', tone: 'bad' }, not_ours: { label: 'Removed by Finance', tone: 'bad' },
};
const METHOD: Record<string, string> = { mpesa: 'M-Pesa', bank: 'Bank', cash: 'Cash', cheque: 'Cheque' };

export function Deposits({ appId, d, status, onChanged }: { appId: string; d: FasterDetail; status: string; onChanged: () => void }) {
  const toast = useToast();
  const over = useOverPlaces();
  const held = d.deposits.filter((p) => ['unmatched', 'confirmed'].includes(p.status)).reduce((n, p) => n + p.amount, 0);
  const due = Math.max(0, (d.depositAmount ?? 0) - held);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ amount: due ? String(due) : '', method: 'mpesa', reference: '', paidOn: schoolToday() });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await over.attempt(async (overPlaces) => {
        await api.post(`/admissions/applications/${appId}/deposit`, { amount: Number(f.amount), method: f.method, reference: f.reference, paidOn: f.paidOn || undefined, overPlaces });
        toast('Deposit recorded');
        setOpen(false);
        setF({ amount: '', method: 'mpesa', reference: '', paidOn: schoolToday() });
        onChanged();
      });
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="body-6 text-ink-soft">
        {d.depositAmount ? (due ? `${fmtMoney(due)} of ${fmtMoney(d.depositAmount)} is still to pay.` : `The ${fmtMoney(d.depositAmount)} deposit is paid. The place is held.`) : 'No deposit amount is set.'}
        {status !== 'enrolled' && held > 0 && ' It moves to their fees when you enrol them.'}
      </p>
      {d.deposits.length > 0 && (
        <ul className="mt-3 divide-y divide-surface-line rounded-xl border border-surface-line">
          {d.deposits.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="body-5 font-semibold">{fmtMoney(p.amount)}</p>
                <p className="caption-5 break-words text-ink-soft">{[METHOD[p.method] ?? p.method, p.reference, p.receiptNo, fmtDate(p.at), p.recordedBy && `recorded by ${p.recordedBy}`].filter(Boolean).join(' · ')}</p>
                {p.failure && <p className="caption-5 text-bad">{p.failure}</p>}
              </div>
              <Badge tone={PAY[p.status]?.tone ?? 'neutral'} className="shrink-0">{PAY[p.status]?.label ?? p.status}</Badge>
            </li>
          ))}
        </ul>
      )}
      {d.canDeposit && !open && ['offered', 'accepted'].includes(status) && <Button className="mt-3 !h-11" variant="secondary" onClick={() => setOpen(true)}>Record a deposit</Button>}
      {open && (
        <form onSubmit={save} noValidate className="mt-3 space-y-3 rounded-xl bg-surface-sunken p-3">
          {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount" error={fieldError(err, 'amount')}><Input inputMode="decimal" className="min-h-11" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
            <Field label="Paid by"><Select className="min-h-11" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{Object.entries(METHOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
            <Field label={f.method === 'cash' ? 'Receipt number' : 'Reference'} error={fieldError(err, 'reference')}><Input className="min-h-11" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
            <Field label="Date paid" error={fieldError(err, 'paidOn')}><Input type="date" className="min-h-11" max={schoolToday()} value={f.paidOn} onChange={(e) => setF({ ...f, paidOn: e.target.value })} /></Field>
          </div>
          {over.notice}
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" className="!h-11" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" className="!h-11" loading={busy} disabled={!(Number(f.amount) > 0)}>Save deposit</Button></div>
        </form>
      )}
    </div>
  );
}

export function TransferSummary({ t }: { t: NonNullable<FasterDetail['transfer']> }) {
  const row = (k: string, v: ReactNode) => (
    <div className="grid grid-cols-[6.5rem_1fr] gap-2"><dt className="caption-5 text-ink-faint">{k}</dt><dd className="body-6 min-w-0 break-words">{v}</dd></div>
  );
  return (
    <div className="space-y-3">
      <dl className="space-y-2">
        {row('Last class', [t.className, t.levelName].filter(Boolean).join(' · ') || 'Not given')}
        {t.attendance && t.attendance.marked > 0 && row('Attendance', `${t.attendance.rate ?? 0}% of ${t.attendance.marked} days, ${t.attendance.absent} absent`)}
        {row('Contacts', t.guardians.map((g) => <span key={g.phone} className="block">{g.fullName} ({g.relationship}), {g.phone}</span>))}
        {t.health && row('Health', [t.health.severe && 'Severe', t.health.allergies.length && `Allergies: ${t.health.allergies.join(', ')}`, t.health.conditions, t.health.dietNotes].filter(Boolean).join('. ') || 'Nothing noted')}
      </dl>
      {t.results && (
        <div>
          <p className="caption-3 mb-1 text-ink-soft">Results, {t.results.period}</p>
          <ul className="grid gap-x-6 sm:grid-cols-2">
            {t.results.subjects.map((s) => <li key={s.subject} className="flex justify-between gap-3 border-b border-surface-line py-1.5 text-sm"><span className="min-w-0">{s.subject}</span><span className="shrink-0 font-semibold tabular-nums">{s.level}{s.average != null ? ` · ${s.average}%` : ''}</span></li>)}
          </ul>
        </div>
      )}
      <p className="caption-5 text-ink-faint">A copy from {fmtDate(t.takenOn, { day: 'numeric', month: 'long', year: 'numeric' })}{say(', shared with the parent’s consent.')}</p>
    </div>
  );
}
