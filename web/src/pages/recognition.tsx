import { say } from '../lib/say';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Medal, Student, Trophy, UsersThree, X, ChalkboardTeacher } from '@phosphor-icons/react';
import { Alert, Avatar, Badge, Button, Card, Checkbox, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Spinner, useToast } from '../components/ui';
import { Change, DepartmentIcon } from '../components/score';
import { NotReady } from './departments';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { fmtDate } from '../lib/format';

/** Saying well done. Leaders see who stands out, choose, and only then does the school see it. */
type Kind = 'teacher' | 'class' | 'department' | 'learner';
interface Suggestion { kind: Kind; id: string; name: string; detail: string | null; basis: 'improved' | 'results'; title: string; reason: string; change: number | null; results: number; shared: boolean }
export interface Star { id: string; kind: Kind; title: string; reason: string; name: string; className: string | null; createdAt: string; period: string | null; showFamilies: boolean; userId: string | null; studentId: string | null; departmentId: string | null; photoUrl: string | null }

const KIND: Record<Kind, { label: string; icon: JSX.Element; tone: string }> = {
  teacher: { get label() { return say('Teachers'); }, icon: <ChalkboardTeacher />, tone: 'bg-sky-soft text-brand' },
  class: { get label() { return say('Classes'); }, icon: <UsersThree />, tone: 'bg-growth-soft text-growth' },
  department: { get label() { return say('Departments'); }, icon: <Trophy />, tone: 'bg-amber-50 text-amber-700' },
  learner: { get label() { return say('Learners'); }, icon: <Student />, tone: 'bg-violet-50 text-violet-700' },
};

function Face({ s, size = 48 }: { s: { kind: Kind; name: string; photoUrl?: string | null }; size?: number }) {
  if (s.kind === 'department') return <DepartmentIcon name={s.name} size={size} />;
  if (s.kind === 'class') return <span className={clsx('inline-flex shrink-0 items-center justify-center rounded-2xl [&>svg]:h-1/2 [&>svg]:w-1/2', KIND.class.tone)} style={{ width: size, height: size }} aria-hidden>{KIND.class.icon}</span>;
  return <Avatar name={s.name} src={s.photoUrl} size={size} />;
}

/** One shared well-done: a small certificate. */
export function StarCard({ s, onRemove }: { s: Star; onRemove?: () => void }) {
  const inner = (
    <>
      <span className="relative shrink-0"><Face s={s} /><span className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-amber-400 text-white"><Medal weight="fill" className="h-3.5 w-3.5" /></span></span>
      <span className="min-w-0 flex-1">
        <span className="caption-3 block text-amber-700">{s.title}</span>
        <span className="title-4 block font-semibold leading-snug">{s.name}{s.className && <span className="body-6 font-normal text-ink-soft"> · {s.className}</span>}</span>
        <span className="caption-5 mt-1 block text-ink-soft">{s.reason}</span>
        <span className="caption-5 mt-1.5 block text-ink-faint">{fmtDate(s.createdAt, { day: 'numeric', month: 'short', year: 'numeric' })}{onRemove && s.showFamilies && ' · families see this'}</span>
      </span>
    </>
  );
  const to = s.userId ? `/app/people/${s.userId}` : s.departmentId ? `/app/departments/${s.departmentId}` : null;
  return (
    <div className="card relative overflow-hidden">
      <span className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-300 via-amber-400 to-amber-300" aria-hidden />
      {to && onRemove !== undefined ? <Link to={to} className="flex gap-4 p-5 pr-12 transition hover:bg-surface-sunken">{inner}</Link> : <div className={clsx('flex gap-4 p-5', onRemove && 'pr-12')}>{inner}</div>}
      {onRemove && <button onClick={onRemove} aria-label={`Take down ${s.name}`} className="absolute right-2 top-3 flex h-10 w-10 items-center justify-center rounded-xl text-ink-faint hover:bg-navy/5 hover:text-ink"><X className="h-4 w-4" /></button>}
    </div>
  );
}

export function RecognitionPage() {
  const toast = useToast();
  const { data, error, reload } = useApi<{ available: boolean; canShare: boolean; items: Star[] }>('/recognition', { live: true });
  const ideas = useApi<{ suggestions: Suggestion[]; since: string | null; period?: { name: string }; onTime?: string[]; scale?: number }>(data?.canShare ? '/recognition/suggestions' : null);
  const [share, setShare] = useState<Suggestion | null>(null);
  const [down, setDown] = useState<Star | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (!data.available) return <NotReady what="Recognition" />;
  const takeDown = async () => {
    try {
      await api.del(`/recognition/${down!.id}`);
      toast('Taken down');
      setDown(null);
      reload();
      ideas.reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  return (
    <div className="space-y-6">
      <PageHeader title="Recognition" description="Saying well done to the people who moved us forward." />
      {data.items.length ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{data.items.map((s) => <StarCard key={s.id} s={s} onRemove={data.canShare ? () => setDown(s) : undefined} />)}</div>
      ) : (
        <Card><EmptyState icon={<Trophy />} title="Nobody has been recognised yet" description={data.canShare ? 'Pick someone from the ideas below. Only you can see the ideas.' : 'When school leaders share a well-done, you will see it here.'} /></Card>
      )}

      {data.canShare && (
        <section>
          <h2 className="title-1 font-semibold">Ideas for you</h2>
          <p className="body-6 mb-4 mt-1 max-w-2xl text-ink-soft">Only school leaders see this. People are found by how far they moved {ideas.data?.since ?? say('this term')}{say(', so a class that started low can win too. Nothing is shared until you tap Share.')}</p>
          {ideas.error ? <Alert tone="warn">{ideas.error.message}</Alert> : !ideas.data ? <Spinner /> : !ideas.data.suggestions.length ? (
            <Card><EmptyState title="Too early for ideas" description="They appear once there are enough results to see who has moved." /></Card>
          ) : (
            <div className="grid gap-5 lg:grid-cols-2">
              {(Object.keys(KIND) as Kind[]).map((k) => {
                const list = ideas.data!.suggestions.filter((s) => s.kind === k);
                if (!list.length) return null;
                return (
                  <Card key={k} title={<span className="flex items-center gap-2"><span className={clsx('inline-flex h-8 w-8 items-center justify-center rounded-lg [&>svg]:h-4 [&>svg]:w-4', KIND[k].tone)}>{KIND[k].icon}</span>{KIND[k].label}</span>}>
                    <ul className="divide-y divide-surface-line">
                      {list.map((s) => (
                        <li key={s.id} className="flex items-center gap-3 px-5 py-3">
                          <Face s={s} size={40} />
                          <span className="min-w-0 flex-1">
                            <span className="body-5 flex flex-wrap items-center gap-x-2 font-semibold"><span>{s.name}</span><Change change={s.basis === 'improved' ? s.change : null} max={ideas.data!.scale ?? 4} />{s.basis === 'results' && <Badge tone="ok">Top results</Badge>}</span>
                            <span className="caption-5 block text-ink-soft">{s.detail ? `${s.detail} · ` : ''}{s.reason}</span>
                          </span>
                          {s.shared ? <Badge tone="ok">Shared</Badge> : <Button size="sm" variant="secondary" onClick={() => setShare(s)}>Share</Button>}
                        </li>
                      ))}
                    </ul>
                  </Card>
                );
              })}
            </div>
          )}
          {!!ideas.data?.onTime?.length && <p className="body-6 mt-4 text-ink-soft"><span className="font-semibold text-ink">Every mark in on time:</span> {ideas.data.onTime.slice(0, 12).join(', ')}{ideas.data.onTime.length > 12 && ` and ${ideas.data.onTime.length - 12} more`}.</p>}
        </section>
      )}
      {share && <ShareModal s={share} onClose={() => setShare(null)} onDone={() => { setShare(null); toast('Shared. Well done to them.'); reload(); ideas.reload(); }} />}
      <Modal open={!!down} onClose={() => setDown(null)} title="Take this down?">
        <p className="body-5 text-ink-soft">{down?.name} will no longer show on the recognition page or on their profile.</p>
        <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setDown(null)}>Keep it</Button><Button variant="danger" onClick={takeDown}>Take down</Button></div>
      </Modal>
    </div>
  );
}

function ShareModal({ s, onClose, onDone }: { s: Suggestion; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(s.title);
  const [reason, setReason] = useState(s.reason);
  const [families, setFamilies] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/recognition', { kind: s.kind, id: s.id, title, reason, showFamilies: families, change: s.change, results: s.results });
      onDone();
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Share a well-done for ${s.name}`}>
      <div className="space-y-4">
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <StarCard s={{ id: '', kind: s.kind, title: title || '…', reason: reason || '…', name: s.name, className: s.kind === 'learner' ? s.detail : null, createdAt: new Date().toISOString(), period: null, showFamilies: families, userId: null, studentId: null, departmentId: null, photoUrl: null }} />
        <Field label="Title" error={fieldError(err, 'title')}><Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Why" error={fieldError(err, 'reason')} hint="Say it in your own words if you like"><textarea className="input min-h-[5rem] py-2" value={reason} maxLength={280} onChange={(e) => setReason(e.target.value)} /></Field>
        <Checkbox label={s.kind === 'learner' ? say('Also show this learner’s family') : 'Also show families'} description={s.kind === 'learner' ? 'Other families never see a child’s name.' : 'All staff see it either way.'} checked={families} onChange={setFamilies} />
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={send}><Trophy className="h-4 w-4" /> Share</Button></div>
      </div>
    </Modal>
  );
}
