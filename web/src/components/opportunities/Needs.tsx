import { useState } from 'react';
import { clsx } from 'clsx';
import { EnvelopeSimple, HandHeart, Phone, Plus } from '@phosphor-icons/react';
import { Alert, Badge, Button, Checkbox, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Spinner, useToast } from '../ui';
import { NotReady } from '../../pages/departments';
import { amountText, KindIcon, longDay, NeedProgress, pageUrl, shortDay, ShareButton, type T } from './shared';
import { Chips, ConsentFields, LearnerPicker, noConsent, StateBadge, type ConsentInput, type PickedLearner } from './forms';
import { useApi } from '../../lib/hooks';
import { api, fieldError } from '../../lib/api';
import { useT, type Key } from '../../lib/i18n';
import { useAuth } from '../../lib/auth';
import { schoolToday } from '../../lib/format';
import { say } from '../../lib/say';

interface Need {
  id: string; scope: 'learner' | 'school'; kind: string; studentId: string | null; title: string; story: string; unit: string; needed: number; deadline: string | null; status: string; state: string; listed: boolean; who: string | null; learner: string | null; className: string | null;
  consentBy: string | null; consentRelationship: string | null; consentMethod: ConsentInput['method'] | null; consentOn: string | null; thankYou: string | null; takenDownReason: string | null; pledged: number; received: number; newPledges: number; pledgeCount: number;
}
interface Receipt { id: string; amount: number; on: string; paymentId: string | null; receiptNo: string | null; reversed: boolean }
interface Pledge { id: string; reference: string; name: string; phone: string | null; email: string | null; amount: number; message: string | null; hideName: boolean; status: 'new' | 'contacted' | 'cancelled'; received: number; receipts: Receipt[] }
interface Payment { id: string; amount: number; method: string; reference: string | null; payerName: string | null; paidAt: string; receiptNo: string | null }
interface NeedFull extends Need { pledges: Pledge[]; payments: Payment[]; feeAccount: boolean; canRecordFees: boolean }

export function NeedsTab() {
  const t = useT();
  const { data, error, reload } = useApi<{ available: boolean; needs: Need[] }>('/support/needs', { live: true });
  const [form, setForm] = useState<Need | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (!data.available) return <NotReady what="Support" />;
  const add = <Button className="min-h-11" onClick={() => setForm('new')}><Plus className="h-4 w-4" /> Ask for help</Button>;
  return (
    <div>
      {data.needs.length === 0 ? (
        <div className="card"><EmptyState icon={<HandHeart />} title="Is someone falling behind for lack of fees, shoes or meals?" description={say('Post the need without naming the learner. Well-wishers see it and contact the school.')} action={add} /></div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p className="body-6 max-w-xl text-ink-soft">Money goes straight to the school’s paybill or bank account. Never to a personal number.</p>{add}</div>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {data.needs.map((n) => (
              <li key={n.id}>
                <button type="button" onClick={() => setOpen(n.id)} className="card flex h-full w-full flex-col p-4 text-left transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
                  <div className="flex w-full items-start gap-3">
                    <KindIcon kind={n.kind} />
                    <div className="min-w-0 flex-1"><p className="font-semibold leading-snug">{n.title}</p><p className="caption-5 mt-0.5 text-ink-soft">{n.learner ? [n.learner, n.className].filter(Boolean).join(' · ') : t('opp.forSchool')}</p></div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5"><StateBadge state={n.state} />{n.newPledges > 0 && <Badge tone="brand">{n.newPledges} new {n.newPledges === 1 ? 'offer' : 'offers'} of help</Badge>}{n.deadline && n.state === 'open' && <Badge>{t('opp.until', { date: shortDay(n.deadline) })}</Badge>}</div>
                  <div className="mt-auto w-full pt-4"><NeedProgress {...n} t={t as T} compact /></div>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {form && <NeedForm need={form === 'new' ? null : form} onClose={() => setForm(null)} onSaved={(id) => { setForm(null); reload(); setOpen(id); }} />}
      {open && !form && <NeedDetail id={open} onClose={() => setOpen(null)} onChanged={reload} onEdit={setForm} />}
    </div>
  );
}

const LEARNER_KINDS = ['fees', 'uniform', 'shoes', 'books', 'meals', 'sanitary_towels', 'transport', 'boarding', 'other'];
const SCHOOL_KINDS = ['desks', 'books', 'water', 'building', 'equipment', 'meals', 'sanitary_towels', 'other'];
/** Ready titles, so most posts need no typing. */
const START: Record<string, string> = {
  fees: 'School fees', uniform: 'A full school uniform', shoes: 'A pair of school shoes', books: 'Books', meals: 'School lunch', sanitary_towels: 'Sanitary towels', transport: 'Transport to school', boarding: 'Boarding fees', desks: 'New desks', water: 'A water tank', building: 'A new classroom', equipment: 'Learning equipment', other: '',
};
const COUNTED: Record<string, string> = { desks: 'desks', books: 'books' };

function NeedForm({ need: n, onClose, onSaved }: { need: Need | null; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useT();
  const toast = useToast();
  const { me } = useAuth();
  const ccy = 'KSh';
  const [f, setF] = useState({
    scope: n?.scope ?? ('learner' as 'learner' | 'school'), kind: n?.kind ?? '', title: n?.title ?? '', story: n?.story ?? '', needed: n ? String(n.needed) : '', deadline: n?.deadline ?? '', listed: n?.listed ?? true, money: n ? n.unit === 'KES' : true, unit: n && n.unit !== 'KES' ? n.unit : '',
  });
  const [learner, setLearner] = useState<PickedLearner | null>(n?.studentId && n.learner ? { id: n.studentId, name: n.learner, admissionNo: '', className: n.className, who: n.who ?? '', guardians: [] } : null);
  const [consent, setConsent] = useState<ConsentInput>(n?.consentBy ? { by: n.consentBy, relationship: n.consentRelationship ?? '', method: n.consentMethod ?? 'in_person', on: n.consentOn ?? schoolToday() } : noConsent());
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<'' | 'draft' | 'publish'>('');
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const fe = (k: string) => fieldError(err, k);
  const pickKind = (kind: string) => set({ kind, ...(!f.title || Object.values(START).includes(f.title) ? { title: START[kind] ?? '' } : {}), ...(f.scope === 'school' && COUNTED[kind] ? { money: false, unit: COUNTED[kind] } : { money: true }) });
  const isOpen = n?.status === 'open';
  const save = async (publish: boolean) => {
    setBusy(publish ? 'publish' : 'draft');
    setErr(null);
    try {
      const body = {
        scope: f.scope, kind: f.kind, title: f.title, story: f.story, deadline: f.deadline, listed: f.listed, needed: Number(f.needed.replace(/,/g, '')) || 0, unit: f.money ? 'KES' : f.unit,
        studentId: f.scope === 'learner' ? learner?.id : null, consent: f.scope === 'learner' && consent.by.trim() ? consent : null, publish,
      };
      const r = n ? await api.put<{ id: string }>(`/support/needs/${n.id}`, body) : await api.post<{ id: string }>('/support/needs', body);
      toast(publish && !isOpen ? 'Published. Now share it.' : 'Saved');
      onSaved(r.id);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal open onClose={onClose} title={n ? 'Change this post' : 'Ask for help'} wide>
      <div className="space-y-5">
        {!n && <Chips label="Who is it for?" value={f.scope} onChange={(scope) => set({ scope, kind: '', title: '', money: true })} options={[{ value: 'learner', label: say('A learner') }, { value: 'school', label: 'The whole school' }]} />}
        {f.scope === 'learner' && (n ? learner && <p className="body-6 text-ink-soft">For <strong className="text-ink">{learner.name}</strong>. Others see: {learner.who}</p> : <LearnerPicker value={learner} onChange={(l) => { setLearner(l); setConsent(noConsent()); }} error={fe('studentId')} />)}
        <div><span className="label">What is needed?</span><Chips label="What is needed?" value={f.kind} onChange={pickKind} options={(f.scope === 'learner' ? LEARNER_KINDS : SCHOOL_KINDS).map((k) => ({ value: k, label: t(`opp.k.${k}` as Key) }))} />{fe('kind') && <p className="caption-4 mt-1 text-bad">Choose one</p>}</div>
        <Field label="Title" error={fe('title')}><Input className="min-h-11" maxLength={120} value={f.title} onChange={(e) => set({ title: e.target.value })} error={fe('title')} /></Field>
        <div>
          <Field label="A few words about it" error={fe('story')} hint={f.scope === 'learner' ? say('Never write the name, class, home, health or family of the learner.') : 'What will it change for the school?'}>
            <textarea className={clsx('input min-h-[5rem] py-2', fe('story') && 'input-error')} maxLength={800} value={f.story} onChange={(e) => set({ story: e.target.value })} placeholder={f.scope === 'learner' ? 'For example: works hard and loves science. The balance is for this term.' : ''} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Field label={f.money ? `How much? (${ccy})` : 'How many?'} error={fe('needed')}><Input className="min-h-11" inputMode="numeric" value={f.needed} onChange={(e) => set({ needed: e.target.value.replace(/[^\d.,]/g, '') })} error={fe('needed')} /></Field>
            {f.kind !== 'fees' && <button type="button" onClick={() => set({ money: !f.money, unit: f.unit || COUNTED[f.kind] || '' })} className="min-h-9 text-xs font-semibold text-brand">{f.money ? 'Count things instead' : 'Ask for money instead'}</button>}
          </div>
          {!f.money && <Field label="What are you counting?" error={fe('unit')}><Input className="min-h-11" maxLength={40} placeholder="desks, books, pairs" value={f.unit} onChange={(e) => set({ unit: e.target.value })} error={fe('unit')} /></Field>}
          <Field label="Last day (if there is one)" error={fe('deadline')}><Input className="min-h-11" type="date" min={schoolToday()} value={f.deadline} onChange={(e) => set({ deadline: e.target.value })} error={fe('deadline')} /></Field>
        </div>
        {f.scope === 'learner' && <ConsentFields learner={learner} value={consent} onChange={setConsent} err={err} />}
        <Checkbox label="Also show it on the Owlbrain support page" description={`If off, only people with ${me?.institution?.name ?? 'the school'}’s link or website see it.`} checked={f.listed} onChange={(listed) => set({ listed })} />
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          {isOpen ? <Button className="min-h-11" loading={!!busy} onClick={() => save(false)}>Save</Button> : (
            <><Button className="min-h-11" variant="secondary" loading={busy === 'draft'} disabled={!!busy} onClick={() => save(false)}>Save for later</Button><Button className="min-h-11" loading={busy === 'publish'} disabled={!!busy} onClick={() => save(true)}>Publish</Button></>
          )}
        </div>
      </div>
    </Modal>
  );
}

const HOW = { signed_form: 'signed a form', in_person: 'in person', phone: 'by phone' };
function NeedDetail({ id, onClose, onChanged, onEdit }: { id: string; onClose: () => void; onChanged: () => void; onEdit: (n: Need) => void }) {
  const t = useT() as T;
  const toast = useToast();
  const { me } = useAuth();
  const { data: n, error, reload } = useApi<NeedFull>(`/support/needs/${id}`);
  const [sure, setSure] = useState<'close' | 'withdraw' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>, said: string, close = false) => {
    setBusy(true);
    try {
      await fn();
      toast(said);
      setSure(null);
      onChanged();
      close ? onClose() : reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  if (!n) return <Modal open onClose={onClose} title="Support" wide>{error ? <ErrorState error={error} onRetry={reload} /> : <div className="space-y-3"><Skeleton className="h-10" /><Skeleton className="h-32" /></div>}</Modal>;
  const asks = {
    close: { text: 'Close this post? Nobody new can offer help. What you recorded stays.', yes: 'Close it', run: () => act(() => api.post(`/support/needs/${id}/close`), 'Closed') },
    withdraw: { text: 'The family no longer agrees? The post leaves the public page at once.', yes: 'Take it off', run: () => act(() => api.post(`/support/needs/${id}/withdraw-consent`), 'Taken off the public page') },
    delete: { text: 'Delete this draft? It cannot be brought back.', yes: 'Delete', run: () => act(() => api.del(`/support/needs/${id}`), 'Deleted', true) },
  };
  return (
    <Modal open onClose={onClose} title={n.title} wide>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2"><StateBadge state={n.state} /><span className="body-6 text-ink-soft">{n.learner ? [n.learner, n.className].filter(Boolean).join(' · ') : t('opp.forSchool')}</span></div>
        {n.takenDownReason && <Alert tone="bad" title="Owlbrain took this post down">{n.takenDownReason}</Alert>}
        {n.story && <p className="body-5 whitespace-pre-line">{n.story}</p>}
        <NeedProgress {...n} t={t} />
        {n.state === 'open' && <ShareButton t={t} text={t('opp.shareText', { title: n.title, school: me?.institution?.name ?? '', url: pageUrl(`/support/${n.id}`) })} />}
        {n.state === 'draft' && <Alert tone="brand">Nobody outside can see this yet. Open “Change” and press Publish when it is ready.</Alert>}
        <div>
          <h3 className="title-3 font-semibold">Offers of help</h3>
          {n.pledges.length === 0 ? <p className="body-6 mt-1 text-ink-soft">None yet. Share the link with parents, old students and your church or mosque.</p> : <ul className="mt-2 space-y-3">{n.pledges.map((p) => <li key={p.id}><PledgeRow p={p} n={n} act={act} busy={busy} /></li>)}</ul>}
        </div>
        {(n.received > 0 || n.thankYou) && <ThankYou n={n} act={act} busy={busy} />}
        {n.consentBy && <p className="caption-5 text-ink-soft">{n.consentBy}{n.consentRelationship && ` (${n.consentRelationship})`} agreed {n.consentMethod && HOW[n.consentMethod]}{n.consentOn && ` on ${longDay(n.consentOn)}`}. {['open', 'met', 'ended'].includes(n.state) && <button type="button" className="font-semibold text-brand hover:underline" onClick={() => setSure('withdraw')}>The family changed its mind</button>}</p>}
        {sure && <Alert tone="warn"><p>{asks[sure].text}</p><div className="mt-3 flex gap-2"><Button size="sm" variant="danger" className="min-h-10" loading={busy} onClick={asks[sure].run}>{asks[sure].yes}</Button><Button size="sm" variant="secondary" className="min-h-10" onClick={() => setSure(null)}>No, keep it</Button></div></Alert>}
        {n.state !== 'taken_down' && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-surface-line pt-4">
            {n.status === 'draft' && !n.pledgeCount && <Button variant="ghost" className="min-h-11" onClick={() => setSure('delete')}>Delete</Button>}
            {n.status === 'open' && <Button variant="ghost" className="min-h-11" onClick={() => setSure('close')}>Close</Button>}
            <Button variant="secondary" className="min-h-11" onClick={() => onEdit(n)}>{n.status === 'closed' ? 'Change or open again' : 'Change'}</Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

type Act = (fn: () => Promise<unknown>, said: string, close?: boolean) => Promise<void>;
function PledgeRow({ p, n, act, busy }: { p: Pledge; n: NeedFull; act: Act; busy: boolean }) {
  const [receiving, setReceiving] = useState(false);
  const gone = p.status === 'cancelled';
  return (
    <div className={clsx('rounded-xl border border-surface-line p-4', gone && 'opacity-60')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0"><p className="font-semibold">{p.name}</p><p className="caption-5 text-ink-soft">Will give {amountText(p.amount, n.unit)} · {p.reference}{p.hideName && ' · does not want to be named'}</p></div>
        {gone ? <Badge>Removed</Badge> : p.received >= p.amount ? <Badge tone="ok">Received</Badge> : p.received > 0 ? <Badge tone="brand">{amountText(p.received, n.unit)} received</Badge> : p.status === 'new' ? <Badge tone="warn">Call them</Badge> : <Badge>Waiting for it</Badge>}
      </div>
      {p.message && <p className="body-6 mt-2 whitespace-pre-line rounded-lg bg-surface-sunken p-3">{p.message}</p>}
      {p.receipts.map((r) => (
        <p key={r.id} className="caption-5 mt-2 flex flex-wrap items-center gap-x-2 text-ink-soft">
          <span className={clsx(r.reversed && 'line-through')}>{amountText(Number(r.amount), n.unit)} on {shortDay(r.on)}{r.receiptNo && ` · receipt ${r.receiptNo}`}</span>{r.reversed && <span className="text-bad">reversed in Fees</span>}
          <button type="button" disabled={busy} onClick={() => act(() => api.del(`/support/receipts/${r.id}`), r.paymentId ? 'Unlinked here. The payment is still in Fees.' : 'Removed')} className="min-h-9 font-semibold text-brand hover:underline">Undo</button>
        </p>
      ))}
      {receiving ? (
        <ReceiveForm p={p} n={n} onCancel={() => setReceiving(false)} onSave={(b) => act(() => api.post(`/support/pledges/${p.id}/receive`, b).then(() => setReceiving(false)), 'Recorded. Thank you for keeping it clear.')} />
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {p.phone && <a href={`tel:${p.phone}`} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-surface-line px-3 text-sm font-semibold"><Phone className="h-4 w-4" /> {p.phone}</a>}
          {p.email && <a href={`mailto:${p.email}`} className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-surface-line px-3 text-sm font-semibold"><EnvelopeSimple className="h-4 w-4 shrink-0" /> <span className="truncate">{p.email}</span></a>}
          {!gone && p.status === 'new' && <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => act(() => api.post(`/support/pledges/${p.id}/status`, { status: 'contacted' }), 'Saved')}>I have spoken to them</Button>}
          {!gone && p.received < p.amount && <Button className="min-h-11" disabled={busy} onClick={() => setReceiving(true)}>It has arrived</Button>}
          {!p.receipts.length && <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => act(() => api.post(`/support/pledges/${p.id}/status`, { status: gone ? 'contacted' : 'cancelled' }), gone ? 'Back on the list' : 'Removed')}>{gone ? 'Bring back' : 'Not real, or cancelled'}</Button>}
        </div>
      )}
    </div>
  );
}

const METHODS = [['mpesa', 'M-Pesa'], ['bank', 'Bank'], ['cheque', 'Cheque'], ['cash', 'Cash']] as const;
function ReceiveForm({ p, n, onCancel, onSave }: { p: Pledge; n: NeedFull; onCancel: () => void; onSave: (b: object) => Promise<void> }) {
  const places = [
    ...(n.payments.length ? [{ value: 'linked' as const, label: 'Already in Fees' }] : []),
    ...(n.canRecordFees ? [{ value: 'fees' as const, label: say('Put it on the learner’s fees') }] : []),
    { value: 'plain' as const, label: n.feeAccount ? 'Not for fees' : 'Just record it' },
  ];
  const [where, setWhere] = useState<'linked' | 'fees' | 'plain'>(places[0].value);
  const [f, setF] = useState({ amount: String(Math.max(0, p.amount - p.received)), on: schoolToday(), paymentId: '', method: 'mpesa', reference: '' });
  const [busy, setBusy] = useState(false);
  const set = (x: Partial<typeof f>) => setF((y) => ({ ...y, ...x }));
  const amount = Number(f.amount.replace(/,/g, ''));
  const needRef = where === 'fees' && f.method !== 'cash';
  const ok = where === 'linked' ? !!f.paymentId : amount > 0 && (!needRef || !!f.reference.trim());
  const save = async () => {
    setBusy(true);
    await onSave(where === 'linked' ? { on: f.on, paymentId: f.paymentId } : { on: f.on, amount, ...(where === 'fees' ? { fees: { method: f.method, reference: f.reference } } : {}) });
    setBusy(false);
  };
  return (
    <div className="mt-3 space-y-4 rounded-xl bg-surface-sunken p-4">
      {places.length > 1 && <Chips label="Where is the money?" value={where} onChange={setWhere} options={places} />}
      {where === 'linked' ? (
        <Field label="Which payment?" hint="So the same money is never counted twice"><Select className="min-h-11" value={f.paymentId} onChange={(e) => set({ paymentId: e.target.value })}><option value="">Choose</option>{n.payments.map((x) => <option key={x.id} value={x.id}>{amountText(x.amount, 'KES')} · {shortDay(x.paidAt)} · {x.payerName ?? x.reference ?? x.receiptNo}</option>)}</Select></Field>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={n.unit === 'KES' ? 'Amount (KSh)' : `How many ${n.unit}?`}><Input className="min-h-11" inputMode="numeric" value={f.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^\d.,]/g, '') })} /></Field>
          <Field label="Which day?"><Input className="min-h-11" type="date" max={schoolToday()} value={f.on} onChange={(e) => set({ on: e.target.value })} /></Field>
          {where === 'fees' && <Field label="How was it paid?"><Select className="min-h-11" value={f.method} onChange={(e) => set({ method: e.target.value })}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>}
          {needRef && <Field label={f.method === 'mpesa' ? 'M-Pesa code' : 'Slip or cheque number'}><Input className="min-h-11 uppercase" maxLength={40} value={f.reference} onChange={(e) => set({ reference: e.target.value })} /></Field>}
        </div>
      )}
      {n.feeAccount && !n.canRecordFees && where === 'plain' && <p className="caption-5 text-ink-soft">To put it on the fee account, ask the bursar to open this page.</p>}
      <div className="flex justify-end gap-2"><Button variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button><Button className="min-h-11" loading={busy} disabled={!ok} onClick={save}>Save</Button></div>
    </div>
  );
}

function ThankYou({ n, act, busy }: { n: NeedFull; act: Act; busy: boolean }) {
  const [text, setText] = useState(n.thankYou ?? '');
  return (
    <div>
      <Field label="Say thank you" hint={say('Shown on the public page. Do not name the learner.')}><textarea className="input min-h-[4.5rem] py-2" maxLength={600} value={text} onChange={(e) => setText(e.target.value)} placeholder="Thank you. Back in school this Monday, with a smile." /></Field>
      <Button variant="secondary" className="mt-2 min-h-11" disabled={busy || text === (n.thankYou ?? '')} onClick={() => act(() => api.post(`/support/needs/${n.id}/thank-you`, { text }), 'Saved')}>Save the thank-you</Button>
    </div>
  );
}
