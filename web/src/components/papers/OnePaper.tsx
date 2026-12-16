import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKey, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { clsx } from 'clsx';
import { DotsThree, HandPalm, LockSimple, PaperPlaneTilt, Printer, Trash } from '@phosphor-icons/react';
import { AlertTriangle, ArrowLeft, CheckCircle2, Eye, Loader2 } from '../icons';
import { Alert, Button, EmptyState, ErrorState, Field, Modal, Skeleton, useToast } from '../ui';
import { api, ApiError, fieldError } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { timeAgo } from '../../lib/format';
import { Builder, StatusBadge } from './Builder';
import { Segmented } from './controls';
import { Ideas, SendPaper, WhoOpened } from './dialogs';
import { PaperPages, PrintJob, type Mode, type PaperInfo } from './PaperPages';
import { Due, RemovePaper } from './shared';
import { copyItem, isEmpty, type Content, type Meta, type PaperFull, type Question } from './types';
import { usePaper, type SaveState } from './usePaper';

export function OnePaper({ id }: { id: string }) {
  const { data, error, reload } = useApi<PaperFull>(`/papers/${id}`);
  // What the server last answered to an action here (sent, approved, taken back).
  const [fresh, setFresh] = useState<PaperFull | null>(null);
  const paper = fresh ?? data;
  if (error instanceof ApiError && error.status === 403)
    return (
      <div className="mx-auto max-w-lg">
        <Back />
        <div className="card mt-3"><EmptyState icon={<LockSimple weight="fill" />} title="This paper is locked" description={error.message} action={<Link to="/app/papers" className="inline-flex h-11 items-center rounded-xl border border-surface-line bg-white px-4 text-sm font-semibold transition duration-300 ease-out hover:bg-surface-sunken">All exam papers</Link>} /></div>
      </div>
    );
  if (error && !paper) return <><Back /><div className="mt-3"><ErrorState error={error} onRetry={reload} /></div></>;
  if (!paper) return <div className="space-y-4" role="status" aria-label="Loading"><Skeleton className="h-11 w-64" /><div className="grid gap-6 lg:grid-cols-2"><Skeleton className="h-[480px]" /><Skeleton className="hidden h-[640px] lg:block" /></div></div>;
  // A new key when the paper moves on, so nothing half-typed leaks into the other screen.
  const key = `${paper.status}-${paper.can.edit}`;
  return paper.can.edit ? <WritePaper key={key} paper={paper} onChanged={setFresh} /> : <ReadPaper key={key} paper={paper} onChanged={setFresh} />;
}

const Back = () => <Link to="/app/papers" className="inline-flex h-11 items-center gap-1.5 rounded-xl pr-3 text-sm font-medium text-ink-soft transition duration-300 ease-out hover:text-ink"><ArrowLeft className="h-4 w-4" /> Exam papers</Link>;
const infoOf = (p: PaperFull, title: string): PaperInfo => ({ id: p.id, title, subjectName: p.subjectName, setterName: p.setterName, status: p.status, school: p.school });

/** Prints with the record written first. Also catches Ctrl+P, so that a shortcut is recorded too. */
function usePrint(id: string, latest: () => { content: Content; info: PaperInfo }, before?: () => Promise<boolean>) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<{ n: number; mode: Mode; content: Content; info: PaperInfo } | null>(null);
  const running = useRef(false);
  const print = useCallback(async (mode: Mode) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      if (before && !(await before())) throw new Error('The paper is not saved yet. Check your connection and try again.');
      await api.post(`/papers/${id}/print`, { what: mode });
      setJob({ n: Date.now(), mode, ...latest() });
    } catch (e) {
      running.current = false;
      setBusy(false);
      toast((e as Error).message, 'bad');
    }
  }, [before, id, latest, toast]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'p') return;
      e.preventDefault();
      void print('paper');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [print]);
  const view = (
    <>
      <p className="pp-print-only">Please use the Print button on this page. It prints the paper on clean A4 pages.</p>
      {job && <PrintJob key={job.n} mode={job.mode} content={job.content} info={job.info} onOpen={() => { running.current = false; setBusy(false); }} onDone={() => setJob((j) => (j?.n === job.n ? null : j))} />}
    </>
  );
  return { print, busy, view };
}

interface MenuItem { label: string; icon: ReactNode; onClick: () => void; bad?: boolean }
function Menu({ label, trigger, items, className }: { label: string; trigger: ReactNode; items: MenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const all = () => [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  useEffect(() => {
    if (!open) return;
    all()[0]?.focus();
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const keys = (e: ReactKey) => {
    if (!open) return;
    if (e.key === 'Tab') setOpen(false);
    if (e.key === 'Escape') {
      setOpen(false);
      box.current?.querySelector('button')?.focus();
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const list = all();
    list[(list.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
  };
  return (
    <div ref={box} className="relative" onKeyDown={keys}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)} className={className}>{trigger}</button>
      {open && (
        <div role="menu" aria-label={label} className="absolute right-0 top-full z-30 mt-2 w-60 animate-fade rounded-2xl border border-surface-line bg-white p-1 shadow-pop">
          {items.map((i) => (
            <button key={i.label} type="button" role="menuitem" onClick={() => { setOpen(false); i.onClick(); }} className={clsx('flex h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition duration-300 ease-out [&>svg]:h-5 [&>svg]:w-5 [&>svg]:shrink-0', i.bad ? 'text-bad hover:bg-red-50' : 'text-ink hover:bg-surface-sunken')}>
              {i.icon} {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
const ICON_BUTTON = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink';

function PrintMenu({ print, busy }: { print: (m: Mode) => void; busy: boolean }) {
  return (
    <Menu label="Print or save as PDF" className="flex h-11 items-center gap-2 rounded-xl border border-surface-line bg-white px-3 text-sm font-semibold shadow-sm transition duration-300 ease-out hover:border-ink/20 hover:bg-surface-sunken sm:px-4"
      trigger={<>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />} <span>Print<span className="hidden xl:inline"> or save PDF</span></span></>}
      items={[{ label: 'The paper', icon: <Printer />, onClick: () => print('paper') }, { label: 'The marking scheme', icon: <CheckCircle2 />, onClick: () => print('answers') }]} />
  );
}

const ModeSwitch = ({ mode, setMode }: { mode: Mode; setMode: (m: Mode) => void }) => (
  <Segmented<Mode> label="What to look at" className="mx-auto mb-3 max-w-xs" value={mode} onChange={setMode} options={[{ value: 'paper', label: 'Paper' }, { value: 'answers', label: 'Marking scheme' }]} />
);

// ───── Writing
const SAVE_WORDS: Record<SaveState, string> = { saved: 'Saved', saving: 'Saving', waiting: 'Saving', offline: 'No connection', conflict: 'Not saved', error: 'Not saved' };
function Saved({ state }: { state: SaveState }) {
  const bad = state === 'offline' || state === 'conflict' || state === 'error';
  return (
    <span role="status" className={clsx('caption-4 inline-flex min-w-[68px] items-center justify-end gap-1 whitespace-nowrap', bad ? 'text-bad' : 'text-ink-soft')}>
      {state === 'saved' ? <CheckCircle2 className="h-4 w-4 text-growth" /> : bad ? <AlertTriangle className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />}
      {SAVE_WORDS[state]}
    </span>
  );
}

function WritePaper({ paper, onChanged }: { paper: PaperFull; onChanged: (p: PaperFull) => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const meta = useApi<Meta>('/papers/meta');
  const { doc, change, setContent, state, problem, saveNow, take, useTheirs, keepMine, version } = usePaper(paper);
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<'write' | 'see'>('write');
  const [mode, setMode] = useState<Mode>('paper');
  const [dialog, setDialog] = useState<'send' | 'who' | 'remove' | 'topic' | 'photo' | null>(null);
  const [choosing, setChoosing] = useState(false);
  const pane = useRef<HTMLDivElement>(null);

  // The pages follow a moment behind, so typing stays quick on a slow computer.
  const shown = useDeferredValue(doc);
  const info = useMemo(() => infoOf(paper, shown.title), [paper, shown.title]);
  const now = useRef(doc);
  now.current = doc;
  const latest = useCallback(() => ({ content: now.current.content, info: infoOf(paper, now.current.title) }), [paper]);
  const { print, busy, view } = usePrint(paper.id, latest, saveNow);

  const pick = useCallback((id: string) => {
    setTab('write');
    if (id !== 'header') setOpen(id);
    // After the question has opened.
    setTimeout(() => document.getElementById(id === 'header' ? 'paper-title' : `build-${id}`)?.scrollIntoView({ block: id === 'header' ? 'center' : 'start', behavior: 'smooth' }), 60);
  }, []);
  const fill = async (template: string) => {
    if (!(await saveNow())) return toast('Wait until the paper is saved, then try again.', 'bad');
    try {
      const p = await api.post<PaperFull>(`/papers/${paper.id}/template`, { template });
      take(p);
      setOpen(p.content.items.find((i) => i.kind === 'q')?.id ?? null);
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  const send = async () => {
    if (!(await saveNow())) throw new Error('The paper is not saved yet. Check your connection and try again.');
    const p = await api.post<PaperFull>(`/papers/${paper.id}/submit`, { version: version.current });
    toast('Sent for approval');
    onChanged(p);
  };
  const choose = async (which: () => Promise<void>) => {
    setChoosing(true);
    try {
      await which();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setChoosing(false);
    }
  };
  const addIdeas = (found: Question[]) => {
    const added = found.map((q) => copyItem(q));
    setContent((c) => ({ ...c, items: [...c.items, ...added] }));
    setDialog(null);
    pick(added[0].id);
    toast(added.length === 1 ? 'Question added. Check it before you send the paper.' : `${added.length} questions added. Check them before you send the paper.`);
  };

  return (
    <div>
      {view}
      <div className="pp-screen">
        <div className="sticky top-16 z-10 -mx-4 mb-4 border-b border-surface-line bg-surface-sunken/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6">
          <div className="flex items-center gap-1 sm:gap-2">
            <Link to="/app/papers" aria-label="Back to exam papers" className={clsx(ICON_BUTTON, '-ml-2')}><ArrowLeft className="h-5 w-5" /></Link>
            <h1 className="title-3 hidden min-w-0 flex-1 truncate font-semibold sm:block">{doc.title || 'Exam paper'}</h1>
            <span className="ml-auto"><Saved state={state} /></span>
            <PrintMenu print={print} busy={busy} />
            <Button className="h-11 px-3 sm:px-4" onClick={() => setDialog('send')}><PaperPlaneTilt className="hidden h-4 w-4 min-[400px]:block" /> <span>Send<span className="hidden sm:inline"> for approval</span></span></Button>
            <Menu label="More" className={clsx(ICON_BUTTON, '-mr-2')} trigger={<DotsThree className="h-6 w-6" weight="bold" />} items={[
              { label: 'Who opened this paper', icon: <Eye />, onClick: () => setDialog('who') },
              ...(paper.can.remove ? [{ label: 'Delete this paper', icon: <Trash />, onClick: () => setDialog('remove'), bad: true }] : []),
            ]} />
          </div>
          <Segmented<'write' | 'see'> label="Write or see the paper" className="mt-2 lg:hidden" value={tab} onChange={setTab} options={[{ value: 'write', label: 'Write' }, { value: 'see', label: 'See paper' }]} />
        </div>

        {state === 'conflict' && (
          <div className="mb-4">
            <Alert tone="warn" title="This paper was changed somewhere else">
              It may be open in another tab or on your phone. Which copy do you want to keep?
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="secondary" className="h-11" disabled={choosing} onClick={() => choose(keepMine)}>Keep what I see here</Button>
                <Button variant="secondary" className="h-11" disabled={choosing} onClick={() => choose(useTheirs)}>Use the other copy</Button>
              </div>
            </Alert>
          </div>
        )}
        {state === 'error' && problem && <div className="mb-4"><Alert tone="bad" title="Your last changes are not saved">{problem}</Alert></div>}
        {paper.status === 'changes_requested' && paper.reviewNote && <div className="mb-4"><Alert tone="warn" title={`${paper.reviewedByName ?? 'A school leader'} asked for changes`}><span className="whitespace-pre-wrap break-words">{paper.reviewNote}</span></Alert></div>}
        {paper.askedBy && paper.status === 'draft' && <p className="body-6 mb-4 flex flex-wrap items-center gap-x-3 text-ink-soft">{paper.askedBy} asked you to set this paper. {paper.dueOn && <Due on={paper.dueOn} />}</p>}

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className={clsx('min-w-0', tab !== 'write' && 'hidden lg:block')}>
            <Builder paper={paper} doc={doc} change={change} setContent={setContent} open={open} setOpen={setOpen} templates={meta.data?.templates ?? []} onTemplate={fill} onIdeas={() => setDialog('topic')} onPhoto={() => setDialog('photo')} />
          </div>
          <div ref={pane} className={clsx('min-w-0 lg:sticky lg:top-36 lg:max-h-[calc(100dvh-10rem)] lg:self-start lg:overflow-y-auto lg:rounded-card lg:bg-navy/[0.04] lg:p-4', tab !== 'see' && 'hidden lg:block')}>
            <ModeSwitch mode={mode} setMode={setMode} />
            <PaperPages content={shown.content} info={info} mode={mode} active={open} onPick={pick} scroller={pane} shown={tab === 'see'} />
          </div>
        </div>
      </div>

      {dialog === 'send' && <SendPaper paper={paper} content={doc.content} onClose={() => setDialog(null)} onSend={send} onClean={() => setContent((c) => ({ ...c, items: c.items.filter((i) => i.kind !== 'q' || !isEmpty(i)) }))} />}
      {dialog === 'who' && <WhoOpened id={paper.id} onClose={() => setDialog(null)} />}
      {dialog === 'remove' && <RemovePaper paper={{ ...paper, title: doc.title }} onClose={() => setDialog(null)} onDone={() => { toast('Paper deleted'); navigate('/app/papers'); }} />}
      {(dialog === 'topic' || dialog === 'photo') && <Ideas paperId={paper.id} from={dialog} onClose={() => setDialog(null)} onAdd={addIdeas} />}
    </div>
  );
}

// ───── Reading: the teacher after sending, and the people who approve
function ReadPaper({ paper, onChanged }: { paper: PaperFull; onChanged: (p: PaperFull) => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('paper');
  const [dialog, setDialog] = useState<'who' | 'changes' | null>(null);
  const [busy, setBusy] = useState<'approve' | 'withdraw' | null>(null);
  const info = useMemo(() => infoOf(paper, paper.title), [paper]);
  const printing = usePrint(paper.id, useCallback(() => ({ content: paper.content, info }), [paper, info]));
  const act = async (what: 'approve' | 'withdraw', done: string) => {
    setBusy(what);
    try {
      const p = await api.post<PaperFull>(`/papers/${paper.id}/${what}`);
      toast(done);
      onChanged(p);
    } catch (e) {
      toast((e as Error).message, 'bad');
      setBusy(null);
    }
  };
  const approved = paper.status === 'approved';
  const target = paper.content.target;
  const off = target != null && target !== paper.totalMarks;
  const facts: [string, ReactNode][] = [
    ['Set by', paper.setterName ?? 'Not known'],
    ['Class', paper.className ?? paper.content.header.classLabel],
    ['Questions', paper.questionCount],
    ['Marks', off ? `${paper.totalMarks} of ${target}` : paper.totalMarks],
  ];
  if (approved && paper.reviewedByName) facts.push(['Approved by', paper.reviewedByName]);
  const says = approved
    ? 'This paper is approved. It can be printed and no longer changed.'
    : paper.mine
      ? `${paper.submittedAt ? `Sent ${timeAgo(paper.submittedAt)}. ` : ''}${paper.reviewers.length ? `${paper.reviewers.slice(0, 2).join(' or ')}${paper.reviewers.length > 2 ? ' or another leader' : ''}` : 'A school leader'} can approve it.`
      : `${paper.setterName} sent this paper. Read it and its marking scheme, then decide.`;
  return (
    <div>
      {printing.view}
      <div className="pp-screen">
        <div className="mb-3 flex items-center justify-between gap-2">
          <Back />
          <div className="flex items-center gap-1">
            {paper.can.print && <PrintMenu print={printing.print} busy={printing.busy} />}
            <button type="button" className={ICON_BUTTON} aria-label="Who opened this paper" title="Who opened this paper" onClick={() => setDialog('who')}><Eye className="h-5 w-5" /></button>
          </div>
        </div>
        <div className="grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)]">
          <aside className="min-w-0 lg:sticky lg:top-24 lg:self-start">
            <div className="card space-y-4 p-5">
              <div>
                <StatusBadge status={paper.status} />
                <h1 className="heading-6 mt-3 break-words">{paper.title}</h1>
                <p className="body-6 mt-1 text-ink-soft">{paper.subjectName}</p>
              </div>
              <p className="body-6 text-ink-soft">{says}</p>
              <dl className="divide-y divide-surface-line border-y border-surface-line text-sm">
                {facts.map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-2"><dt className="text-ink-soft">{k}</dt><dd className="min-w-0 break-words text-right font-medium tabular-nums">{v}</dd></div>)}
              </dl>
              {off && !approved && <p className="caption-5 flex items-start gap-1.5 text-amber-800"><AlertTriangle className="mt-px h-4 w-4 shrink-0" /> The marks do not add up to {target}.</p>}
              <div className="space-y-2">
                {paper.can.approve && <Button className="h-11 w-full" loading={busy === 'approve'} disabled={!!busy} onClick={() => act('approve', 'Paper approved')}><CheckCircle2 className="h-5 w-5" /> {paper.mine ? 'Approve my paper' : 'Approve'}</Button>}
                {paper.can.askChanges && (approved || !paper.mine) && <Button variant={approved ? 'ghost' : 'secondary'} className="h-11 w-full" disabled={!!busy} onClick={() => setDialog('changes')}>{approved ? 'Found a mistake? Send it back' : 'Ask for changes'}</Button>}
                {paper.can.withdraw && <Button variant="secondary" className="h-11 w-full" loading={busy === 'withdraw'} disabled={!!busy} onClick={() => act('withdraw', 'You can change the paper again')}><HandPalm className="h-5 w-5" /> Take it back</Button>}
              </div>
            </div>
          </aside>
          <div className="mx-auto w-full min-w-0 max-w-[820px]">
            <ModeSwitch mode={mode} setMode={setMode} />
            <PaperPages content={paper.content} info={info} mode={mode} />
          </div>
        </div>
      </div>
      {dialog === 'who' && <WhoOpened id={paper.id} onClose={() => setDialog(null)} />}
      {dialog === 'changes' && <AskChanges paper={paper} onClose={() => setDialog(null)} onDone={() => { toast(paper.mine ? 'The paper is open for changes' : `Sent back to ${paper.setterName}`); navigate('/app/papers'); }} />}
    </div>
  );
}

function AskChanges({ paper, onClose, onDone }: { paper: PaperFull; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal open onClose={onClose} title={paper.status === 'approved' ? 'Send it back' : 'Ask for changes'}>
      <div className="space-y-4">
        <p className="body-6 text-ink-soft">{paper.status === 'approved' && 'The approval is removed. '}{paper.mine ? 'You can change the paper, then send it again.' : `${paper.setterName} sees your note and changes the paper. It is locked to you until they send it again.`}</p>
        {!!err && !fieldError(err, 'note') && <Alert tone="bad">{(err as Error).message}</Alert>}
        <Field label="What should change?" error={fieldError(err, 'note')}>
          <textarea aria-label="What should change" className="input min-h-[110px]" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Question 4 is too hard. Please add one on fractions." autoFocus />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={busy} disabled={note.trim().length < 3} onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await api.post(`/papers/${paper.id}/changes`, { note });
              onDone();
            } catch (e) {
              setErr(e);
              setBusy(false);
            }
          }}>Send back</Button>
        </div>
      </div>
    </Modal>
  );
}
