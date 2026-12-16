import { say } from '../../lib/say';
import { useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { CheckCircle, Handshake, ImageSquare, Star, UsersThree, X } from '@phosphor-icons/react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Alert, Badge, Button, EmptyState, Field, Input, Modal, Skeleton, Toggle, useToast } from '../ui';
import { prepareFile } from '../chat/parts';
import { SchoolMark, type JointInfo, type Post, type SchoolCard } from './common';

const shortDate = (d: string) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(new Date(`${d}T12:00`));

/** The part of an event card that is about schools: who is in, how many are interested, and the one thing you can do. */
export function JointStrip({ post, onChange }: { post: Post; onChange: (p: Post) => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const j = post.event!.joint!;
  const [asking, setAsking] = useState(false);
  const [list, setList] = useState(false);
  const [busy, setBusy] = useState(false);
  const past = new Date(post.event!.endsAt ?? post.event!.startsAt).getTime() < Date.now();
  const join = async (status: 'interested' | 'applied' | null, more: object = {}) => {
    setBusy(true);
    try {
      const r = await api.post<JointInfo>(`/network/events/${post.id}/join`, { status, ...more });
      onChange({ ...post, event: { ...post.event!, joint: r } });
      toast(status === 'applied' ? 'Asked. The host school will answer.' : status === 'interested' ? 'Your school is marked as interested' : 'Your school has stepped back');
      return true;
    } catch (e) {
      toast((e as Error).message, 'bad');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const left = j.schoolLimit ? Math.max(0, j.schoolLimit - 1 - j.joined.length) : null;
  return (
    <section className="mx-4 mb-4 overflow-hidden rounded-2xl border border-violet-200 bg-violet-50/60 sm:mx-5" aria-label="Joint event">
      <div className="p-3 sm:p-4">
        <p className="caption-3 flex items-center gap-1.5 text-violet-700"><Handshake weight="fill" className="h-4 w-4" /> Schools together</p>
        {j.name && <p className="title-3 mt-1 font-semibold leading-snug">{j.name}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex items-center gap-2">
            <span className="flex -space-x-2">{[post.school, ...j.joined].filter(Boolean).slice(0, 5).map((s) => <span key={s!.id} className="rounded-full ring-2 ring-white" title={s!.name}><SchoolMark school={s} size={32} /></span>)}</span>
            <span className="caption-5 text-ink-soft"><b className="text-ink">{j.joined.length + 1}</b> {j.joined.length ? 'schools in' : 'school in, the host'}</span>
          </div>
          <span className="caption-5 text-ink-soft"><b className="text-ink">{j.interested}</b> {j.interested === 1 ? 'school' : 'schools'} interested</span>
          {left !== null && <span className="caption-5 text-ink-soft">{j.full ? <b className="text-ink">Full</b> : <><b className="text-ink">{left}</b> {left === 1 ? 'place' : 'places'} left</>}</span>}
          {j.applyBy && !past && <span className="caption-5 text-ink-soft">Ask by <b className="text-ink">{shortDate(j.applyBy)}</b></span>}
        </div>
        {j.joined.length > 0 && <p className="caption-5 mt-2 text-ink-soft">With {j.joined.slice(0, 4).map((s) => s.name).join(', ')}{j.joined.length > 4 && ` and ${j.joined.length - 4} more`}</p>}
      </div>
      {!past && (
        <div className="flex flex-wrap items-center gap-2 border-t border-violet-200/70 bg-white p-2.5">
          {post.isMine ? (
            <Button size="sm" variant={j.waiting ? 'primary' : 'secondary'} onClick={() => setList(true)}><UsersThree className="h-4 w-4" /> {j.waiting ? `${j.waiting} asking to join` : 'See schools'}</Button>
          ) : j.mine === 'accepted' ? (
            <><Badge tone="ok"><CheckCircle weight="fill" className="h-3.5 w-3.5" /> Your school is in</Badge>{can('network.manage') && <Button size="sm" variant="ghost" loading={busy} onClick={() => window.confirm('Tell the host your school can no longer come?') && join(null)}>We can’t come</Button>}</>
          ) : j.mine === 'applied' ? (
            <><Badge tone="warn">Asked. Waiting for the host</Badge>{can('network.manage') && <Button size="sm" variant="ghost" loading={busy} onClick={() => join(null)}>Take back</Button>}</>
          ) : j.mine === 'declined' ? (
            <span className="caption-5 px-1 text-ink-soft">The host could not take your school this time.</span>
          ) : (
            <>
              {can('network.manage') && j.open && <Button size="sm" onClick={() => setAsking(true)}><Handshake className="h-4 w-4" /> Ask to join</Button>}
              <Button size="sm" variant={j.mine === 'interested' ? 'primary' : 'secondary'} disabled={busy || (j.mine === 'interested' && !can('network.manage'))} onClick={() => join(j.mine === 'interested' ? null : 'interested')}><Star weight={j.mine === 'interested' ? 'fill' : 'regular'} className="h-4 w-4" /> {j.mine === 'interested' ? 'Your school is interested' : 'Our school is interested'}</Button>
              {!j.open && <span className="caption-5 text-ink-soft">{j.full ? 'All places are taken' : 'Asking has closed'}</span>}
            </>
          )}
        </div>
      )}
      {asking && <AskModal title={j.name ?? post.title ?? 'this event'} busy={busy} onClose={() => setAsking(false)} onSend={async (m) => (await join('applied', m)) && setAsking(false)} />}
      {list && <HostList post={post} onClose={() => setList(false)} onChanged={() => api.get<Post>(`/network/posts/${post.id}`).then(onChange, () => {})} />}
    </section>
  );
}

function AskModal({ title, busy, onClose, onSend }: { title: string; busy: boolean; onClose: () => void; onSend: (m: { learners: number | null; note: string | null }) => void }) {
  const [learners, setLearners] = useState('');
  const [note, setNote] = useState('');
  return (
    <Modal open onClose={onClose} title={`Ask to join ${title}`}>
      <div className="space-y-4">
        <Field label={say('About how many learners would come?')}><Input type="number" min={0} max={5000} inputMode="numeric" value={learners} onChange={(e) => setLearners(e.target.value)} placeholder="20" /></Field>
        <Field label="Message to the host (optional)"><textarea className="input min-h-[4.5rem] py-2" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="One choir and two soloists" /></Field>
        <p className="caption-5 text-ink-soft">{say('Only the host sees these. Please do not write learners’ names.')}</p>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => onSend({ learners: learners ? Number(learners) : null, note: note.trim() || null })}>Send</Button></div>
      </div>
    </Modal>
  );
}

interface Row { school: SchoolCard; status: 'interested' | 'applied' | 'accepted' | 'declined'; learners: number | null; note: string | null }
function HostList({ post, onClose, onChanged }: { post: Post; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<Error | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api.get<Row[]>(`/network/events/${post.id}/schools`).then(setRows, setErr);
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const answer = async (id: string, accept: boolean) => {
    setBusy(id);
    try {
      await api.post(`/network/events/${post.id}/schools/${id}`, { accept });
      await load();
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const coming = rows?.filter((r) => r.status === 'accepted').reduce((n, r) => n + (r.learners ?? 0), 0) ?? 0;
  return (
    <Modal open onClose={onClose} title="Schools">
      {err ? <Alert tone="bad">{err.message}</Alert> : !rows ? <Skeleton className="h-32" /> : !rows.length ? <EmptyState icon={<Handshake />} title="No schools yet" description="They show here as soon as they are interested or ask to join." /> : (
        <>
          {coming > 0 && <p className="caption-5 mb-2 text-ink-soft">About <b className="text-ink">{coming}</b>{say(' learners coming from other schools')}</p>}
          <ul className="divide-y divide-surface-line">
            {rows.map((r) => (
              <li key={r.school.id} className="flex flex-wrap items-center gap-3 py-3">
                <SchoolMark school={r.school} size={40} />
                <span className="min-w-[9rem] flex-1"><span className="body-5 block font-semibold">{r.school.name}</span><span className="caption-5 block text-ink-soft">{[r.learners ? `${r.learners} learners` : null, r.note].filter(Boolean).join(' · ') || r.school.region}</span></span>
                {r.status === 'applied' && can('network.manage') ? (
                  <span className="flex gap-2"><Button size="sm" loading={busy === r.school.id} onClick={() => answer(r.school.id, true)}>Accept</Button><Button size="sm" variant="secondary" disabled={!!busy} onClick={() => answer(r.school.id, false)}>No</Button></span>
                ) : <Badge tone={r.status === 'accepted' ? 'ok' : r.status === 'applied' ? 'warn' : 'neutral'}>{{ accepted: 'In', applied: 'Asking', interested: 'Interested', declined: 'Declined' }[r.status]}</Badge>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}

export interface JointDraft { on: boolean; name: string; limit: string; applyBy: string; poster: { name: string; data: string } | null }
export const emptyJoint: JointDraft = { on: false, name: '', limit: '', applyBy: '', poster: null };

/** In the event form: a poster, and "invite other schools to do it with us". */
export function JointFields({ v, onChange, eventDate }: { v: JointDraft; onChange: (v: JointDraft) => void; eventDate: string }) {
  const toast = useToast();
  const { me } = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const choose = async (f?: File) => {
    if (!f) return;
    try { onChange({ ...v, poster: await prepareFile(f) }); } catch (e) { toast((e as Error).message, 'bad'); }
  };
  return (
    <div className="space-y-3">
      <input ref={input} type="file" accept="image/*" className="hidden" aria-label="Poster" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
      {v.poster ? (
        <div className="relative w-fit"><img src={v.poster.data} alt="Poster" className="max-h-64 rounded-2xl border border-surface-line" /><button type="button" onClick={() => onChange({ ...v, poster: null })} className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-white shadow-pop" aria-label="Remove the poster"><X className="h-4 w-4" /></button></div>
      ) : (
        <button type="button" onClick={() => input.current?.click()} className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-ink/20 px-4 py-3 text-left text-ink-soft transition hover:border-brand/50 hover:bg-brand-soft hover:text-ink"><ImageSquare weight="duotone" className="h-6 w-6" /><span className="body-6">Add a poster or photo</span></button>
      )}
      <div className={clsx('rounded-2xl border p-3 transition', v.on ? 'border-violet-200 bg-violet-50/60' : 'border-surface-line')}>
        <Toggle checked={v.on} onChange={(on) => onChange({ ...v, on, name: on && !v.name ? `${me?.institution?.name.split(' ')[0] ?? 'Our school'} and friends` : v.name })} label="Do this with other schools" description="Schools ask to join. You choose who comes." />
        {v.on && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Field label="Joint name" className="col-span-2"><Input value={v.name} maxLength={120} onChange={(e) => onChange({ ...v, name: e.target.value })} placeholder="Machakos Schools Music Day" /></Field>
            <Field label="Most schools, with yours"><Input type="number" min={2} max={500} inputMode="numeric" value={v.limit} onChange={(e) => onChange({ ...v, limit: e.target.value })} placeholder="Any number" /></Field>
            <Field label="Last day to ask"><Input type="date" value={v.applyBy} max={eventDate || undefined} onChange={(e) => onChange({ ...v, applyBy: e.target.value })} /></Field>
          </div>
        )}
      </div>
    </div>
  );
}
