import { say } from '../../lib/say';
import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { Camera, CopySimple } from '@phosphor-icons/react';
import { Check, CheckCircle2 } from '../icons';
import { Alert, Button, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, useToast } from '../ui';
import { api, ApiError, fieldError } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { useTerms } from '../../lib/terms';
import { fmtDate, schoolToday } from '../../lib/format';
import { TemplateTiles } from './Builder';
import { Segmented, Stepper } from './controls';
import { Markup } from './markup';
import { shrinkPicture } from './picture';
import { hasAnswer, isEmpty, questionsOf, totalMarks, TYPE_NAME, type Content, type Meta, type PaperCard, type PaperFull, type QType, type Question } from './types';

const uniq = <T, K>(list: T[], key: (x: T) => K) => [...new Map(list.map((x) => [key(x), x])).values()];
const general = (e: unknown) => (e && !(e instanceof ApiError && e.fields && Object.keys(e.fields).length) ? (e as Error).message : null);
export interface Prefill { classId?: string; subjectId?: string; examPaperId?: string }

/** Class and subject, starting with the person's own lessons. */
function usePair(meta: Meta, only: 'mine' | 'lead', prefill?: Prefill) {
  const own = meta.pairs.filter((p) => p.mine);
  const pairs = only === 'lead' ? meta.pairs.filter((p) => p.lead) : own.length ? [...own, ...meta.pairs.filter((p) => !p.mine)] : meta.pairs;
  const start = pairs.find((p) => p.classId === prefill?.classId && p.subjectId === prefill?.subjectId) ?? (only === 'mine' ? own[0] : undefined) ?? pairs[0];
  const [classId, setClassId] = useState(start?.classId ?? '');
  const [subjectId, setSubjectId] = useState(start?.subjectId ?? '');
  const classes = uniq(pairs, (p) => p.classId);
  const subjects = pairs.filter((p) => p.classId === classId);
  const pickClass = (id: string) => {
    setClassId(id);
    const there = pairs.filter((p) => p.classId === id);
    if (!there.some((p) => p.subjectId === subjectId)) setSubjectId(there[0]?.subjectId ?? '');
  };
  /** The sitting on the exam timetable this paper is for, when its class and subject were found. */
  const examPaperId = start && start.classId === prefill?.classId && start.subjectId === prefill?.subjectId ? prefill.examPaperId : undefined;
  return { pairs, classId, subjectId, classes, subjects, pickClass, setSubjectId, examPaperId, pair: pairs.find((p) => p.classId === classId && p.subjectId === subjectId) };
}

function PairFields({ p, locked, err }: { p: ReturnType<typeof usePair>; locked?: boolean; err?: unknown }) {
  const t = useTerms();
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t.Class} error={fieldError(err, 'classId')}>
        <Select aria-label={t.Class} value={p.classId} disabled={locked} onChange={(e) => p.pickClass(e.target.value)} className="h-11">{p.classes.map((c) => <option key={c.classId} value={c.classId}>{c.className}</option>)}</Select>
      </Field>
      <Field label={t.Subject} error={fieldError(err, 'subjectId')}>
        <Select aria-label={t.Subject} value={p.subjectId} disabled={locked} onChange={(e) => p.setSubjectId(e.target.value)} className="h-11">{p.subjects.map((s) => <option key={s.subjectId} value={s.subjectId}>{s.subjectName}</option>)}</Select>
      </Field>
    </div>
  );
}

// ───── New paper
export function NewPaper({ meta, mine, prefill, onClose, onMade }: { meta: Meta; mine: PaperCard[]; prefill?: Prefill; onClose: () => void; onMade: (id: string) => void }) {
  const p = usePair(meta, 'mine', prefill);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [copying, setCopying] = useState(false);
  const make = async (key: string, body: object) => {
    setBusy(key);
    setErr(null);
    try {
      const r = await api.post<PaperCard>('/papers', { classId: p.classId, subjectId: p.subjectId, examPaperId: p.examPaperId, ...body });
      onMade(r.id);
    } catch (e) {
      setErr(e);
      setBusy(null);
    }
  };
  return (
    <Modal open onClose={onClose} title={copying ? 'Copy one of my papers' : 'New exam paper'} wide>
      {!p.pairs.length ? (
        <EmptyState title={say('No classes yet')} description={say('When a school leader gives you a class and a subject, you can set papers for it here.')} />
      ) : !meta.staffId ? (
        <EmptyState title="Only staff can set papers" description={say('Your account is not on the staff list. You can still ask a teacher to set one.')} />
      ) : (
        <div className="space-y-4">
          {!!err && <Alert tone="bad">{(err as Error).message}</Alert>}
          <PairFields p={p} locked={!!p.examPaperId} />
          {copying ? (
            <>
              <ul className="divide-y divide-surface-line overflow-hidden rounded-xl border border-surface-line">
                {mine.map((m) => (
                  <li key={m.id}>
                    <button type="button" disabled={!!busy} onClick={() => make(m.id, { copyOf: m.id })} className="flex min-h-[56px] w-full items-center gap-3 px-4 py-2 text-left transition duration-300 ease-out hover:bg-brand-soft disabled:opacity-60">
                      <span className="min-w-0 flex-1">
                        <span className="body-4 block truncate">{m.title}</span>
                        <span className="caption-5 text-ink-soft">{m.subjectName}{m.className ? `, ${m.className}` : ''}</span>
                      </span>
                      <span className="caption-5 shrink-0 text-ink-soft">{busy === m.id ? 'Copying' : `${m.questionCount} questions`}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <Button variant="ghost" onClick={() => setCopying(false)} disabled={!!busy}>Back</Button>
            </>
          ) : (
            <div>
              <p className="label mb-0">Pick a start</p>
              <TemplateTiles templates={meta.templates} busy={busy} onPick={(key) => make(key, { template: key })}>
                {mine.length > 0 && (
                  <button type="button" disabled={!!busy} onClick={() => setCopying(true)} className={clsx('flex min-h-[64px] items-center gap-3 rounded-xl border border-dashed border-ink/20 bg-white px-4 py-3 text-left transition duration-300 ease-out hover:border-brand/40 hover:bg-brand-soft', busy && 'opacity-50')}>
                    <CopySimple className="h-5 w-5 shrink-0 text-brand" />
                    <span className="body-4">Copy one of my papers</span>
                  </button>
                )}
              </TemplateTiles>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

// ───── Ask a teacher to set a paper
export function AskTeacher({ meta, prefill, onClose, onAsked }: { meta: Meta; prefill?: Prefill; onClose: () => void; onAsked: () => void }) {
  const toast = useToast();
  const p = usePair(meta, 'lead', prefill);
  const others = meta.teachers.filter((t) => t.id !== meta.staffId);
  const usual = p.pair?.teacherId && others.some((t) => t.id === p.pair!.teacherId) ? p.pair.teacherId : '';
  const [picked, setPicked] = useState<string | null>(null);
  const teacher = picked ?? usual;
  const [due, setDue] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  // Another class usually means another teacher.
  useEffect(() => setPicked(null), [p.classId, p.subjectId]);
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/papers', { classId: p.classId, subjectId: p.subjectId, setterStaffId: teacher, dueOn: due || null, title: title.trim() || undefined, examPaperId: p.examPaperId });
      toast(`Sent to ${others.find((t) => t.id === teacher)?.name}`);
      onAsked();
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={say('Ask a teacher to set a paper')}>
      {!p.pairs.length ? <EmptyState title={say('No classes to choose from')} description={say('Add classes and their subjects first.')} /> : (
        <div className="space-y-4">
          <p className="body-6 text-ink-soft">{say('Only this teacher can open the paper. You can read it when they send it for approval.')}</p>
          {general(err) && <Alert tone="bad">{general(err)}</Alert>}
          <PairFields p={p} locked={!!p.examPaperId} err={err} />
          <Field label={say('Teacher')} error={fieldError(err, 'setterStaffId')} hint={p.pair?.teacherId && !usual && !others.some((t) => t.id === p.pair!.teacherId) && p.pair.teacherId !== meta.staffId ? say('The teacher of this class has no Owlbrain account yet, so is not in the list.') : undefined}>
            <Select aria-label={say('Teacher')} value={teacher} onChange={(e) => setPicked(e.target.value)} className="h-11">
              <option value="">{say('Choose a teacher')}</option>
              {others.map((t) => <option key={t.id} value={t.id}>{t.name}{t.id === p.pair?.teacherId ? say(' (teaches this class)') : ''}</option>)}
            </Select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Needed by" error={fieldError(err, 'dueOn')}><Input aria-label="Needed by" type="date" min={schoolToday()} value={due} onChange={(e) => setDue(e.target.value)} className="h-11" /></Field>
            <Field label="Title (optional)" error={fieldError(err, 'title')}><Input aria-label="Title" value={title} maxLength={160} placeholder="e.g. End of term" onChange={(e) => setTitle(e.target.value)} className="h-11" /></Field>
          </div>
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={send} loading={busy} disabled={!teacher || !p.subjectId}>Ask</Button></div>
        </div>
      )}
    </Modal>
  );
}

// ───── Give a paper to another teacher
export function GiveToAnother({ paper, meta, onClose, onDone }: { paper: PaperCard; meta: Meta; onClose: () => void; onDone: (name: string) => void }) {
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const teachers = meta.teachers.filter((t) => t.id !== meta.staffId && (paper.setterGone || t.name !== paper.setterName));
  return (
    <Modal open onClose={onClose} title={say('Give to another teacher')}>
      <div className="space-y-4">
        <p className="body-6 text-ink-soft">{paper.setterGone ? say('The new teacher gets the paper with everything already written.') : say`${paper.setterName} will no longer be able to open “${paper.title}”. The new teacher gets it with everything already written.`}</p>
        {err && <Alert tone="bad">{err}</Alert>}
        <Field label={say('New teacher')}>
          <Select aria-label={say('New teacher')} value={to} onChange={(e) => setTo(e.target.value)} className="h-11"><option value="">{say('Choose a teacher')}</option>{teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={busy} disabled={!to} onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await api.post(`/papers/${paper.id}/reassign`, { setterStaffId: to });
              onDone(teachers.find((t) => t.id === to)!.name);
            } catch (e) {
              setErr((e as Error).message);
              setBusy(false);
            }
          }}>Give the paper</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───── Who opened this paper
const DID: Record<string, string> = { create: 'Started the paper', open: 'Opened it', edit: 'Wrote in it', print: 'Printed the paper', print_answers: 'Printed the marking scheme', submit: 'Sent it for approval', withdraw: 'Took it back', approve: 'Approved it', changes: 'Asked for changes', reassign: 'Gave it to another teacher' };
export function WhoOpened({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error, reload } = useApi<{ opens: { id: string; who: string; action: string; detail: string | null; at: string }[] }>(`/papers/${id}/opens`);
  return (
    <Modal open onClose={onClose} title="Who opened this paper">
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div> : (
        <ol className="-my-2 divide-y divide-surface-line">
          {data.opens.map((o) => (
            <li key={o.id} className="flex items-start justify-between gap-3 py-3">
              <span className="min-w-0">
                <span className="body-4 block">{o.who}</span>
                <span className="caption-5 block text-ink-soft">{DID[o.action] ?? o.action}</span>
                {o.detail && <span className="caption-5 mt-1 block break-words text-ink-soft">{o.detail}</span>}
              </span>
              <time dateTime={o.at} className="caption-5 shrink-0 text-right tabular-nums text-ink-soft">{fmtDate(o.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

// ───── Send for approval
export function SendPaper({ paper, content, onClose, onSend, onClean }: { paper: PaperFull; content: Content; onClose: () => void; onSend: () => Promise<void>; onClean: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const qs = questionsOf(content);
  const empty = qs.filter(isEmpty).length;
  const unanswered = qs.filter((q) => !isEmpty(q) && !hasAnswer(q)).length;
  const total = totalMarks(content);
  const off = content.target != null && content.target !== total;
  const to = paper.reviewers.slice(0, 3).join(', ') + (paper.reviewers.length > 3 ? ` and ${paper.reviewers.length - 3} more` : '');
  return (
    <Modal open onClose={onClose} title="Send for approval">
      <div className="space-y-4">
        {err && <Alert tone="bad">{err}</Alert>}
        {qs.length === 0 ? <Alert tone="warn">This paper has no questions yet.</Alert> : empty > 0 ? (
          <Alert tone="warn" title={empty === 1 ? 'One question is empty' : `${empty} questions are empty`}>
            Write {empty === 1 ? 'it' : 'them'}, or take {empty === 1 ? 'it' : 'them'} out of the paper.
            <div className="mt-3"><Button size="sm" variant="secondary" onClick={onClean}>Take {empty === 1 ? 'it' : 'them'} out</Button></div>
          </Alert>
        ) : (
          <>
            <p className="body-6 text-ink-soft">{to ? <>It goes to <span className="font-semibold text-ink">{to}</span>.</> : 'It goes to your school’s leaders.'} You can take it back if you need to change something.</p>
            <ul className="space-y-2 text-sm">
              <li className="flex items-start gap-2"><CheckCircle2 weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> {qs.length} question{qs.length === 1 ? '' : 's'}, {total} marks</li>
            </ul>
            {(off || unanswered > 0) && (
              <Alert tone="warn">
                {off && <p>The marks add up to {total}, not {content.target}.</p>}
                {unanswered > 0 && <p>{unanswered === 1 ? 'One question has' : `${unanswered} questions have`} no answer for the marking scheme.</p>}
                <p className="mt-1">You can still send it.</p>
              </Alert>
            )}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Not yet</Button>
          <Button loading={busy} disabled={!qs.length || empty > 0} onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await onSend();
            } catch (e) {
              setErr((e as Error).message);
              setBusy(false);
            }
          }}>Send</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───── Question ideas (only when the school has the AI helper)
export function Ideas({ paperId, from, onClose, onAdd }: { paperId: string; from: 'topic' | 'photo'; onClose: () => void; onAdd: (q: Question[]) => void }) {
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState(5);
  const [type, setType] = useState<QType | 'mixed'>('mixed');
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [found, setFound] = useState<Question[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const run = async (work: () => Promise<{ questions: Question[] }>) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await work();
      setFound(r.questions);
      setPicked(new Set());
    } catch (e) {
      const f = e instanceof ApiError && e.fields ? Object.values(e.fields).flat()[0] : undefined;
      setErr(f ?? (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ask = () => run(() => api.post(`/papers/${paperId}/ai/suggest`, { topic, count, type, difficulty }));
  const photo = (f: File | undefined) => f && run(async () => api.post(`/papers/${paperId}/ai/photo`, { image: (await shrinkPicture(f)).image }));
  const flip = (id: string) => setPicked((s) => {
    const n = new Set(s);
    if (!n.delete(id)) n.add(id);
    return n;
  });
  return (
    <Modal open onClose={onClose} title={from === 'topic' ? 'Question ideas' : 'Questions from a photo'} wide>
      {busy ? (
        <div aria-live="polite"><p className="body-6 mb-4 text-ink-soft">{from === 'topic' ? 'Writing ideas. This takes a few seconds.' : 'Reading the photo. This takes a few seconds.'}</p><div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div></div>
      ) : found ? (
        <div className="space-y-4">
          <p className="body-6 text-ink-soft">Tap the ones you want. Always check the question and the answer yourself.</p>
          <ul className="space-y-2">
            {found.map((q) => {
              const on = picked.has(q.id);
              return (
                <li key={q.id}>
                  <button type="button" role="checkbox" aria-checked={on} onClick={() => flip(q.id)} className={clsx('flex w-full items-start gap-3 rounded-xl border p-3 text-left transition duration-300 ease-out', on ? 'border-brand bg-brand-soft' : 'border-surface-line hover:border-ink/20')}>
                    <span className={clsx('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border', on ? 'border-brand bg-brand text-white' : 'border-ink/25')}>{on && <Check className="h-3.5 w-3.5" weight="bold" />}</span>
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block whitespace-pre-wrap font-medium"><Markup text={q.text.replace(/_{3,}/g, '………')} /></span>
                      {q.options.length > 0 && <span className="mt-1 block text-ink-soft">{q.options.map((o, i) => <span key={i} className={clsx('mr-4 inline-block', q.correct === i && 'font-semibold text-growth')}>{String.fromCharCode(65 + i)}. <Markup text={o} /></span>)}</span>}
                      {q.type === 'truefalse' && q.isTrue != null && <span className="mt-1 block text-ink-soft">Answer: {q.isTrue ? 'True' : 'False'}</span>}
                      {q.answer && <span className="mt-1 block text-ink-soft">Answer: <Markup text={q.answer} /></span>}
                      <span className="caption-5 mt-1 block text-ink-faint">{TYPE_NAME[q.type]}, {q.marks} mark{q.marks === 1 ? '' : 's'}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-between gap-2">
            <Button variant="ghost" onClick={() => setFound(null)}>Try again</Button>
            <Button disabled={!picked.size} onClick={() => onAdd(found.filter((q) => picked.has(q.id)))}>{picked.size ? `Add ${picked.size} to the paper` : 'Add to the paper'}</Button>
          </div>
        </div>
      ) : from === 'photo' ? (
        <div className="space-y-4">
          {err && <Alert tone="bad">{err}</Alert>}
          <p className="body-6 text-ink-soft">Take a clear photo of one page of an old paper. You choose which questions to keep.</p>
          <label className="flex min-h-[120px] cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-ink/20 text-sm font-semibold text-brand transition duration-300 ease-out focus-within:ring-2 focus-within:ring-brand/60 hover:bg-brand-soft">
            <Camera className="h-7 w-7" /> Take or choose a photo
            <input type="file" accept="image/*" className="sr-only" onChange={(e) => { void photo(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (topic.trim().length > 1) void ask(); }}>
          {err && <Alert tone="bad">{err}</Alert>}
          <Field label="What are the questions about?"><Input aria-label="Topic" value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={200} placeholder="e.g. Adding fractions" autoFocus className="h-11" /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Kind"><Select aria-label="Kind" value={type} onChange={(e) => setType(e.target.value as QType | 'mixed')} className="h-11"><option value="mixed">A mix</option>{(['mcq', 'short', 'long', 'truefalse', 'blanks'] as const).map((t) => <option key={t} value={t}>{TYPE_NAME[t]}</option>)}</Select></Field>
            <Field label="How many"><Stepper label="How many" showLabel={false} value={count} min={1} max={10} onChange={(n) => setCount(Math.round(n))} /></Field>
          </div>
          <Field label="How hard"><Segmented label="How hard" value={difficulty} onChange={setDifficulty} options={[{ value: 'easy', label: 'Easy' }, { value: 'medium', label: 'Medium' }, { value: 'hard', label: 'Hard' }]} /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={topic.trim().length < 2}>Get ideas</Button></div>
        </form>
      )}
    </Modal>
  );
}

