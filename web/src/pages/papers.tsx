import { say } from '../lib/say';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Exam, LockSimple, UserSwitch } from '@phosphor-icons/react';
import { CheckCircle2, Plus } from '../components/icons';
import { Button, EmptyState, ErrorState, PageHeader, Spinner, useToast } from '../components/ui';
import { useApi } from '../lib/hooks';
import { StatusBadge } from '../components/papers/Builder';
import { Segmented } from '../components/papers/controls';
import { AskTeacher, GiveToAnother, NewPaper, type Prefill } from '../components/papers/dialogs';
import { OnePaper } from '../components/papers/OnePaper';
import { Due, RemovePaper } from '../components/papers/shared';
import type { Meta, PaperCard } from '../components/papers/types';

/**
 * Exam papers. A teacher writes on the left and sees the real A4 pages on the right. Until the paper
 * is sent for approval only that teacher can open it; everyone else sees a lock. The API decides all
 * of this (server/src/operations/papers/access.ts); these screens only show it.
 */
type View = 'mine' | 'approve' | 'all';
export function PapersPage() {
  const toast = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const list = useApi<{ available: boolean; leads: boolean; papers: PaperCard[] }>('/papers', { live: true });
  const meta = useApi<Meta>('/papers/meta');
  const [view, setView] = useState<View | null>(null);
  const [dialog, setDialog] = useState<'new' | 'ask' | null>(null);
  const [prefill, setPrefill] = useState<Prefill>();
  const [giving, setGiving] = useState<PaperCard | null>(null);
  const [removing, setRemoving] = useState<PaperCard | null>(null);

  // "Set the paper" on the exam timetable brings the class, the subject and the sitting.
  const exam = params.get('exam');
  useEffect(() => {
    if (!exam || !meta.data?.available) return;
    const from = { examPaperId: exam, classId: params.get('class') ?? undefined, subjectId: params.get('subject') ?? undefined };
    const pair = meta.data.pairs.find((p) => p.classId === from.classId && p.subjectId === from.subjectId);
    setPrefill(from);
    setDialog(pair?.lead && !pair.mine ? 'ask' : 'new');
    setParams({}, { replace: true });
  }, [exam, meta.data, params, setParams]);

  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (meta.error) return <ErrorState error={meta.error} onRetry={meta.reload} />;
  if (!list.data || !meta.data) return <Spinner />;
  if (!list.data.available || !meta.data.available)
    return (
      <>
        <PageHeader title="Exam papers" />
        <div className="card"><EmptyState icon={<Exam />} title="Almost ready" description="Exam papers will open here after the next system update. Nothing else is affected." /></div>
      </>
    );

  const { papers, leads } = list.data;
  const mine = papers.filter((p) => p.mine);
  const toApprove = papers.filter((p) => p.can.approve);
  const first: View = !leads ? 'mine' : toApprove.length ? 'approve' : mine.length ? 'mine' : 'all';
  const now = view ?? first;
  const shown = now === 'mine' ? mine : now === 'approve' ? toApprove : papers;
  const open = (d: 'new' | 'ask') => {
    setPrefill(undefined);
    setDialog(d);
  };
  const empty: Record<View, ReactNode> = {
    mine: <EmptyState icon={<Exam />} title="Set your first paper" description="Pick a ready start, type your questions and print it with the school’s name on top." action={<Button onClick={() => open('new')}><Plus className="h-4 w-4" /> New paper</Button>} />,
    approve: <EmptyState icon={<CheckCircle2 />} title="Nothing to approve" description={say('Papers show here when a teacher sends them to you.')} />,
    all: <EmptyState icon={<Exam />} title="No papers yet" description={say('Ask a teacher to set a paper, or start one yourself.')} action={<Button onClick={() => open('ask')}>{say('Ask a teacher')}</Button>} />,
  };
  return (
    <div>
      <PageHeader
        title="Exam papers"
        description={say('Only the teacher setting a paper can open it until it is sent for approval.')}
        actions={<>
          {leads && <Button variant="secondary" className="h-11" onClick={() => open('ask')}>{say('Ask a teacher')}</Button>}
          <Button className="h-11" onClick={() => open('new')}><Plus className="h-4 w-4" /> New paper</Button>
        </>}
      />
      {leads && (
        <Segmented<View> label="Which papers" className="mb-5 max-w-md" value={now} onChange={setView}
          options={[{ value: 'mine', label: 'Mine' }, { value: 'approve', label: toApprove.length ? `To approve (${toApprove.length})` : 'To approve' }, { value: 'all', label: 'All' }]} />
      )}
      {shown.length ? (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((p) => <li key={p.id} className="flex"><PaperTile p={p} onGive={() => setGiving(p)} onRemove={() => setRemoving(p)} showSetter={now !== 'mine'} /></li>)}
        </ul>
      ) : <div className="card">{empty[now]}</div>}

      {dialog === 'new' && <NewPaper meta={meta.data} mine={mine} prefill={prefill} onClose={() => setDialog(null)} onMade={(id) => navigate(`/app/papers/${id}`)} />}
      {dialog === 'ask' && <AskTeacher meta={meta.data} prefill={prefill} onClose={() => setDialog(null)} onAsked={() => { setDialog(null); setView('all'); list.reload(); }} />}
      {giving && <GiveToAnother paper={giving} meta={meta.data} onClose={() => setGiving(null)} onDone={(name) => { setGiving(null); toast(`${name} now has this paper`); list.reload(); }} />}
      {removing && <RemovePaper paper={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); toast('Paper deleted'); list.reload(); }} />}
    </div>
  );
}

const writing = (p: PaperCard) => p.status === 'draft' || p.status === 'changes_requested';

function PaperTile({ p, onGive, onRemove, showSetter }: { p: PaperCard; onGive: () => void; onRemove: () => void; showSetter: boolean }) {
  const head = (
    <>
      <span className="caption-4 block text-ink-soft">{[p.subjectName, p.className].filter(Boolean).join(' · ')}</span>
      <span className="title-3 mt-1 block break-words font-semibold">{p.title}</span>
    </>
  );
  if (p.locked)
    return (
      <div className="flex w-full flex-col rounded-card border border-surface-line bg-surface-sunken p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">{head}</div>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-navy/5 text-ink-soft"><LockSimple className="h-5 w-5" weight="fill" aria-label="Locked" /></span>
        </div>
        <p className="caption-5 mt-2 text-ink-soft">
          {p.setterGone ? say('The teacher setting this paper has left.') : <>Only <span className="font-semibold text-ink">{p.setterName}</span> can open this until it is sent for approval.</>}
        </p>
        <div className="mt-auto flex min-h-[44px] flex-wrap items-center justify-between gap-2 pt-2">
          <span className="caption-5 text-ink-soft">{p.dueOn && writing(p) ? <Due on={p.dueOn} /> : p.status === 'changes_requested' ? 'Changes were asked for' : 'Being written'}</span>
          <span className="-mr-2 flex">
            {p.can.remove && <Button variant="ghost" className="h-11 px-2" onClick={onRemove}>Delete</Button>}
            {p.can.reassign && <Button variant="ghost" className="h-11 px-2" onClick={onGive}><UserSwitch className="h-5 w-5" /> Give to another</Button>}
          </span>
        </div>
      </div>
    );
  return (
    <Link to={`/app/papers/${p.id}`} className="card flex w-full flex-col p-4 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0">{head}</span>
        <span className="shrink-0"><StatusBadge status={p.status} /></span>
      </span>
      {p.mine && p.status === 'changes_requested' && p.reviewNote && <span className="caption-5 mt-2 line-clamp-2 text-amber-800">{p.reviewNote}</span>}
      {p.askedBy && writing(p) && <span className="caption-5 mt-2 text-ink-soft">{p.askedBy} asked you to set this</span>}
      <span className="caption-5 mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-4 text-ink-soft">
        {p.dueOn && writing(p) && <Due on={p.dueOn} />}
        {showSetter && p.setterName && <span>{p.setterName}</span>}
        <span className="tabular-nums">{p.questionCount ? `${p.questionCount} question${p.questionCount === 1 ? '' : 's'}, ${p.totalMarks} marks` : 'No questions yet'}</span>
      </span>
    </Link>
  );
}

export function PaperPage() {
  const { id } = useParams();
  return <OnePaper key={id} id={id!} />;
}
