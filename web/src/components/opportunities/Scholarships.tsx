import { useState } from 'react';
import { GraduationCap, Plus } from '@phosphor-icons/react';
import { Alert, Badge, Button, Checkbox, EmptyState, ErrorState, Field, Input, Modal, Skeleton, Spinner, useToast, type Tone } from '../ui';
import { NotReady } from '../../pages/departments';
import { longDay, pageUrl, ShareButton, shortDay, type PublicOffer, type T } from './shared';
import { anyError, Chips, ConsentFields, LearnerPicker, LinesEditor, noConsent, Section, StateBadge, type PickedLearner } from './forms';
import { useApi } from '../../lib/hooks';
import { api, fieldError } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useAuth } from '../../lib/auth';
import { schoolToday } from '../../lib/format';
import { say } from '../../lib/say';

type Giver = 'school' | 'person' | 'company' | 'church' | 'ngo' | 'alumni';
interface Mine extends Omit<PublicOffer, 'schoolName' | 'county' | 'sponsorKind'> { sponsorKind: Giver; status: string; state: string; listed: boolean; waiting: number; accepted: number; contactName: string | null; contactPhone: string | null; contactEmail: string | null; takenDownReason: string | null }
interface Nominated { id: string; offerId: string; status: string; reason: string; learner: string; className: string | null; offerTitle: string; schoolName: string }
interface Nomination { id: string; who: string; county: string | null; reason: string; status: string; createdAt: string; shared: { learner: string; level: string | null; school: string; schoolPhone: string | null } | null }

const MINE: Record<string, { label: string; tone: Tone }> = {
  sent: { label: 'Waiting for an answer', tone: 'neutral' },
  accepted: { label: 'Accepted: ask the family', tone: 'warn' },
  agreed: { label: 'Accepted', tone: 'ok' },
  declined: { label: 'Not this time', tone: 'neutral' },
  withdrawn: { label: 'Taken back', tone: 'neutral' },
};

export function ScholarshipsTab() {
  const t = useT() as T;
  const { data, error, reload } = useApi<{ available: boolean; mine: Mine[]; others: PublicOffer[]; nominated: Nominated[] }>('/support/offers', { live: true });
  const [form, setForm] = useState<Mine | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [put, setPut] = useState<{ id: string; title: string } | null>(null);
  const [tell, setTell] = useState<Nominated | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (!data.available) return <NotReady what="Scholarships" />;
  const mine = data.mine.find((o) => o.id === open);
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p className="body-6 max-w-xl text-ink-soft">{say('Find a scholarship for a learner, or run one at your school.')}</p><Button className="min-h-11" onClick={() => setForm('new')}><Plus className="h-4 w-4" /> Add a scholarship</Button></div>
      {data.nominated.length > 0 && (
        <Section title={say('Learners you put forward')}>
          <ul className="card divide-y divide-surface-line">
            {data.nominated.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 basis-48"><p className="text-sm font-semibold">{n.learner} <span className="font-normal text-ink-soft">{n.className}</span></p><p className="caption-5 text-ink-soft">{n.offerTitle} · {n.schoolName}</p></div>
                <Badge tone={MINE[n.status]?.tone}>{MINE[n.status]?.label ?? n.status}</Badge>
                {['sent', 'accepted', 'agreed'].includes(n.status) && <Button size="sm" variant={n.status === 'accepted' ? 'primary' : 'ghost'} className="min-h-10" onClick={() => setTell(n)}>{n.status === 'accepted' ? 'The family agreed' : 'Take back'}</Button>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title={say('Open to your learners')} hint={say('Put a learner forward. No name is shared until the other school says yes and the family agrees.')}>
        {data.others.length === 0 ? <div className="card"><EmptyState icon={<GraduationCap />} title="No open scholarships right now" description="New ones appear here as soon as they are posted." /></div> : (
          <ul className="grid gap-4 md:grid-cols-2">
            {data.others.map((o) => (
              <li key={o.id} className="card flex flex-col p-5">
                <p className="title-3 font-semibold">{o.title}</p>
                <p className="caption-5 mt-0.5 text-ink-soft">{t('opp.o.by', { name: o.sponsorName })} · {o.schoolName}{o.county && `, ${o.county}`}</p>
                <p className="body-5 mt-3">{o.value}</p>
                <p className="body-6 mt-1 text-ink-soft">{o.whoCanGet}</p>
                {o.requirements.length > 0 && <ul className="body-6 mt-2 list-disc space-y-0.5 pl-5 text-ink-soft">{o.requirements.map((r) => <li key={r}>{r}</li>)}</ul>}
                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4"><span className="caption-5 text-ink-soft">{[o.places && t('opp.o.places', { count: o.places }), o.deadline && t('opp.until', { date: shortDay(o.deadline) })].filter(Boolean).join(' · ')}</span><Button variant="secondary" className="min-h-11" onClick={() => setPut(o)}>{say('Put a learner forward')}</Button></div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Run by your school">
        {data.mine.length === 0 ? <div className="card"><EmptyState icon={<GraduationCap />} title="None yet" description="Does an old student, a church or a company want to help? Add it here and other schools can apply." action={<Button variant="secondary" className="min-h-11" onClick={() => setForm('new')}>Add a scholarship</Button>} /></div> : (
          <ul className="grid gap-4 md:grid-cols-2">
            {data.mine.map((o) => (
              <li key={o.id}><button type="button" onClick={() => setOpen(o.id)} className="card flex h-full w-full flex-col p-5 text-left transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
                <p className="title-3 font-semibold">{o.title}</p><p className="caption-5 mt-0.5 text-ink-soft">{t('opp.o.by', { name: o.sponsorName })} · {o.value}</p>
                <div className="mt-3 flex flex-wrap gap-1.5"><StateBadge state={o.state} />{o.waiting > 0 && <Badge tone="brand">{o.waiting} to answer</Badge>}{o.accepted > 0 && <Badge tone="ok">{o.accepted} accepted</Badge>}</div>
              </button></li>
            ))}
          </ul>
        )}
      </Section>
      {form && <OfferForm offer={form === 'new' ? null : form} onClose={() => setForm(null)} onSaved={() => { setForm(null); reload(); }} />}
      {mine && !form && !put && <OfferDetail o={mine} onClose={() => setOpen(null)} onEdit={() => setForm(mine)} onPut={() => setPut(mine)} onChanged={reload} />}
      {put && <NominateForm offer={put} onClose={() => setPut(null)} onSaved={() => { setPut(null); setOpen(null); reload(); }} />}
      {tell && <AnswerFamily n={tell} onClose={() => setTell(null)} onSaved={() => { setTell(null); reload(); }} />}
    </div>
  );
}

const REQ = ['Last report form', 'Letter from the head of school', 'Copy of birth certificate', 'Fee balance statement', 'Good attendance'];
function OfferForm({ offer: o, onClose, onSaved }: { offer: Mine | null; onClose: () => void; onSaved: () => void }) {
  const t = useT() as T;
  const toast = useToast();
  const { me } = useAuth();
  const [f, setF] = useState({ title: o?.title ?? '', sponsorKind: o?.sponsorKind ?? ('school' as Giver), sponsorName: o?.sponsorName ?? me?.institution?.name ?? '', value: o?.value ?? '', whoCanGet: o?.whoCanGet ?? '', places: o?.places ? String(o.places) : '', requirements: o?.requirements ?? [], deadline: o?.deadline ?? '', listed: o?.listed ?? true });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState('');
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const fe = (k: string) => fieldError(err, k);
  const open = o?.status === 'open';
  const save = async (publish: boolean) => {
    setBusy(publish ? 'p' : 'd');
    setErr(null);
    try {
      const body = { ...f, places: f.places ? Number(f.places) : null, publish };
      await (o ? api.put(`/support/offers/${o.id}`, body) : api.post('/support/offers', body));
      toast(publish && !open ? 'Published' : 'Saved');
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal open onClose={onClose} title={o ? 'Change this scholarship' : 'Add a scholarship'} wide>
      <div className="space-y-5">
        {o?.contactPhone && <Alert tone="brand" title={`Sent by ${o.contactName}`}>Call {o.contactPhone} first to check it is real. Their contacts are never published.</Alert>}
        <div><span className="label">Who is giving it?</span><Chips label="Who is giving it?" value={f.sponsorKind} onChange={(k) => set({ sponsorKind: k, sponsorName: k === 'school' ? (me?.institution?.name ?? '') : f.sponsorName === me?.institution?.name ? '' : f.sponsorName })} options={(['school', 'alumni', 'person', 'church', 'company', 'ngo'] as Giver[]).map((k) => ({ value: k, label: t(`opp.o.kind.${k}` as Parameters<T>[0]) }))} /></div>
        <Field label={t('opp.o.fromName')} error={fe('sponsorName')}><Input className="min-h-11" maxLength={120} value={f.sponsorName} onChange={(e) => set({ sponsorName: e.target.value })} error={fe('sponsorName')} /></Field>
        <Field label={t('opp.o.name')} error={fe('title')} hint={t('opp.o.nameHint')}><Input className="min-h-11" maxLength={120} value={f.title} onChange={(e) => set({ title: e.target.value })} error={fe('title')} /></Field>
        <Field label={t('opp.o.value')} error={fe('value')} hint="For example: full fees for one year"><Input className="min-h-11" maxLength={160} value={f.value} onChange={(e) => set({ value: e.target.value })} error={fe('value')} /></Field>
        <Field label={t('opp.o.who')} error={fe('whoCanGet')}><textarea className="input min-h-[4.5rem] py-2" maxLength={500} value={f.whoCanGet} onChange={(e) => set({ whoCanGet: e.target.value })} /></Field>
        <LinesEditor label={t('opp.o.need')} value={f.requirements} onChange={(requirements) => set({ requirements })} suggestions={REQ} error={anyError(err, 'requirements')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={say(t('opp.o.placesQ'))} error={fe('places')}><Input className="min-h-11" inputMode="numeric" value={f.places} onChange={(e) => set({ places: e.target.value.replace(/\D/g, '') })} error={fe('places')} /></Field>
          <Field label={t('opp.o.last')} error={fe('deadline')}><Input className="min-h-11" type="date" min={schoolToday()} value={f.deadline} onChange={(e) => set({ deadline: e.target.value })} error={fe('deadline')} /></Field>
        </div>
        <Checkbox label="Open to other schools too" description="If off, only people with your link see it." checked={f.listed} onChange={(listed) => set({ listed })} />
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">{open ? <Button className="min-h-11" loading={!!busy} onClick={() => save(false)}>Save</Button> : <><Button variant="secondary" className="min-h-11" loading={busy === 'd'} disabled={!!busy} onClick={() => save(false)}>Save for later</Button><Button className="min-h-11" loading={busy === 'p'} disabled={!!busy} onClick={() => save(true)}>Publish</Button></>}</div>
      </div>
    </Modal>
  );
}

function OfferDetail({ o, onClose, onEdit, onPut, onChanged }: { o: Mine; onClose: () => void; onEdit: () => void; onPut: () => void; onChanged: () => void }) {
  const t = useT() as T;
  const toast = useToast();
  const { me } = useAuth();
  const { data, error, reload } = useApi<Nomination[]>(`/support/offers/${o.id}/nominations`);
  const [busy, setBusy] = useState('');
  const act = async (key: string, fn: () => Promise<unknown>, said: string) => {
    setBusy(key);
    try { await fn(); toast(said); reload(); onChanged(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(''); }
  };
  return (
    <Modal open onClose={onClose} title={o.title} wide>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2"><StateBadge state={o.state} /><span className="body-6 text-ink-soft">{[o.places && t('opp.o.places', { count: o.places }), o.deadline && t('opp.until', { date: longDay(o.deadline) })].filter(Boolean).join(' · ')}</span></div>
        {o.takenDownReason && <Alert tone="bad" title="Owlbrain took this post down">{o.takenDownReason}</Alert>}
        {o.state === 'proposed' && <Alert tone="warn" title={`${o.contactName} wants to give this through your school`}>Call {o.contactPhone}{o.contactEmail && ` or write to ${o.contactEmail}`} to check it is real. Then press Change and publish it.</Alert>}
        <p className="body-5">{o.value}. {o.whoCanGet}</p>
        {o.state === 'open' && <ShareButton t={t} text={t('opp.shareText', { title: o.title, school: me?.institution?.name ?? '', url: pageUrl(`/support/offers/${o.id}`) })} />}
        <div>
          <h3 className="title-3 font-semibold">{say('Learners put forward')}</h3>
          {error ? <p className="body-6 mt-1 text-bad">{error.message}</p> : !data ? <Skeleton className="mt-2 h-20" /> : !data.length ? <p className="body-6 mt-1 text-ink-soft">None yet.</p> : (
            <ul className="mt-2 space-y-3">
              {data.map((n) => (
                <li key={n.id} className="rounded-xl border border-surface-line p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">{n.shared?.learner ?? n.who}</p>{n.status === 'sent' ? <Badge tone="warn">Waiting for you</Badge> : n.status === 'agreed' ? <Badge tone="ok">Accepted</Badge> : n.status === 'accepted' ? <Badge tone="brand">Waiting for the family</Badge> : <Badge>Not this time</Badge>}</div>
                  <p className="caption-5 mt-0.5 text-ink-soft">{n.shared ? [n.shared.level, n.shared.school, n.shared.schoolPhone].filter(Boolean).join(' · ') : n.county ?? 'Name hidden for now'}</p>
                  <p className="body-6 mt-2 whitespace-pre-line">{n.reason}</p>
                  {n.status === 'sent' && <div className="mt-3 flex flex-wrap gap-2"><Button className="min-h-11" loading={busy === n.id} disabled={!!busy} onClick={() => act(n.id, () => api.post(`/support/nominations/${n.id}/answer`, { yes: true }), 'Accepted. The school will ask the family.')}>Accept</Button><Button variant="ghost" className="min-h-11" disabled={!!busy} onClick={() => act(n.id, () => api.post(`/support/nominations/${n.id}/answer`, { yes: false }), 'Saved')}>Not this time</Button></div>}
                </li>
              ))}
            </ul>
          )}
        </div>
        {o.state !== 'taken_down' && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-surface-line pt-4">
            {['open', 'proposed'].includes(o.status) && <Button variant="ghost" className="min-h-11" loading={busy === 'close'} onClick={() => act('close', () => api.post(`/support/offers/${o.id}/close`), o.status === 'proposed' ? 'Put aside' : 'Closed')}>{o.status === 'proposed' ? 'No, thank you' : 'Close'}</Button>}
            {o.state === 'open' && <Button variant="secondary" className="min-h-11" onClick={onPut}>{say('Put our own learner forward')}</Button>}
            <Button variant="secondary" className="min-h-11" onClick={onEdit}>{o.status === 'closed' ? 'Change or open again' : 'Change'}</Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

function NominateForm({ offer, onClose, onSaved }: { offer: { id: string; title: string }; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [learner, setLearner] = useState<PickedLearner | null>(null);
  const [reason, setReason] = useState('');
  const [consent, setConsent] = useState(noConsent());
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/support/offers/${offer.id}/nominate`, { studentId: learner!.id, reason, consent });
      toast('Sent. We tell you when they answer.');
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={say('Put a learner forward')} wide>
      <div className="space-y-5">
        <p className="body-6 text-ink-soft">{offer.title}</p>
        <LearnerPicker value={learner} onChange={(l) => { setLearner(l); setConsent(noConsent()); }} error={fieldError(err, 'studentId')} />
        <Field label={say('Why this learner?')} error={fieldError(err, 'reason')} hint={say('One or two sentences. Never write the name, class, home, health or family.')}><textarea className="input min-h-[5rem] py-2" maxLength={600} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {learner && <ConsentFields learner={learner} value={consent} onChange={setConsent} err={err} />}
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" className="min-h-11" onClick={onClose}>Cancel</Button><Button className="min-h-11" loading={busy} disabled={!learner} onClick={save}>Send</Button></div>
      </div>
    </Modal>
  );
}

/** After a yes: the family decides whether the name goes to the other school. */
function AnswerFamily({ n, onClose, onSaved }: { n: Nominated; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ by: '', method: 'in_person' as 'signed_form' | 'in_person' | 'phone' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState('');
  const go = async (what: 'share' | 'withdraw') => {
    setBusy(what);
    setErr(null);
    try {
      await api.post(`/support/nominations/${n.id}/${what}`, what === 'share' ? f : {});
      toast(what === 'share' ? `The name was shared with ${n.schoolName}` : 'Taken back');
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy('');
    }
  };
  const ask = n.status === 'accepted';
  return (
    <Modal open onClose={onClose} title={ask ? `Good news for ${n.learner}` : `Take ${n.learner} back?`}>
      <div className="space-y-4">
        <p className="body-6 text-ink-soft">{ask ? `${n.schoolName} said yes. If the family agrees, they will see the name, the level and your school’s phone number. Nothing else.` : 'They will no longer be considered, and anything already shared is removed.'}</p>
        {ask && <><Field label={say('Which parent or guardian agreed?')} error={fieldError(err, 'by')}><Input className="min-h-11" value={f.by} onChange={(e) => setF({ ...f, by: e.target.value })} /></Field><Chips label="How did they agree?" value={f.method} onChange={(method) => setF({ ...f, method })} options={[{ value: 'in_person', label: 'In person' }, { value: 'signed_form', label: 'Signed a form' }, { value: 'phone', label: 'By phone' }]} /></>}
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <div className="flex flex-wrap justify-end gap-2"><Button variant={ask ? 'ghost' : 'danger'} className="min-h-11" loading={busy === 'withdraw'} disabled={!!busy} onClick={() => go('withdraw')}>{ask ? 'The family said no' : 'Take back'}</Button>{ask && <Button className="min-h-11" loading={busy === 'share'} disabled={!!busy || f.by.trim().length < 3} onClick={() => go('share')}>Share the name</Button>}</div>
      </div>
    </Modal>
  );
}
