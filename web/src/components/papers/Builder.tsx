import { say } from '../../lib/say';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { ArrowCounterClockwise, Camera, DotsSixVertical, ImageSquare, Lightbulb, ListBullets, SlidersHorizontal, TextT } from '@phosphor-icons/react';
import { AlertTriangle, Check, CheckCircle2, ChevronDown, Plus } from '../icons';
import { Badge, Button, Field, Input, Progress, Toggle } from '../ui';
import { Segmented } from './controls';
import { QuestionEditor, SectionEditor, type EditorActions } from './QuestionEditor';
import { RichText } from './RichText';
import { plain } from './markup';
import { copyItem, hasAnswer, isEmpty, marksOf, newQuestion, newSection, numbering, totalMarks, TYPE_NAME, type Content, type Item, type Meta, type PaperFull, type QType } from './types';
import type { Doc } from './usePaper';

type SetContent = (fn: (c: Content) => Content) => void;
const QUESTION_HELP: Record<QType, string> = { mcq: 'A, B, C or D', short: 'A few lines', long: 'Essay or working', truefalse: 'Tick one box', blanks: 'Missing words', matching: 'Join the pairs' };

export function Builder({ paper, doc, change, setContent, open, setOpen, templates, onTemplate, onIdeas, onPhoto }: {
  paper: PaperFull; doc: Doc; change: (fn: (d: Doc) => Doc) => void; setContent: SetContent; open: string | null; setOpen: (id: string | null) => void;
  templates: Meta['templates']; onTemplate: (key: string) => Promise<void>; onIdeas: () => void; onPhoto: () => void;
}) {
  const c = doc.content;
  const { number, sectionMarks, count } = useMemo(() => numbering(c), [c]);
  const total = totalMarks(c);
  const [adding, setAdding] = useState(false);
  const [gone, setGone] = useState<{ item: Item; at: number } | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);

  const act: EditorActions = useMemo(() => ({
    patch: (id, fn) => setContent((x) => ({ ...x, items: x.items.map((i) => (i.id === id ? fn(i) : i)) })),
    move: (id, by) => setContent((x) => {
      const at = x.items.findIndex((i) => i.id === id);
      const to = at + by;
      if (at < 0 || to < 0 || to >= x.items.length) return x;
      const items = [...x.items];
      [items[at], items[to]] = [items[to], items[at]];
      return { ...x, items };
    }),
    copy: (id) => setContent((x) => {
      const at = x.items.findIndex((i) => i.id === id);
      if (at < 0) return x;
      const twin = copyItem(x.items[at]);
      setOpen(twin.id);
      return { ...x, items: [...x.items.slice(0, at + 1), twin, ...x.items.slice(at + 1)] };
    }),
    remove: (id) => setContent((x) => {
      const at = x.items.findIndex((i) => i.id === id);
      if (at < 0) return x;
      setGone({ item: x.items[at], at });
      setOpen(null);
      return { ...x, items: x.items.filter((i) => i.id !== id) };
    }),
  }), [setContent, setOpen]);

  useEffect(() => {
    if (!gone) return;
    const t = setTimeout(() => setGone(null), 8000);
    return () => clearTimeout(t);
  }, [gone]);
  const undo = () => {
    if (!gone) return;
    setContent((x) => (x.items.some((i) => i.id === gone.item.id) ? x : { ...x, items: [...x.items.slice(0, gone.at), gone.item, ...x.items.slice(gone.at)] }));
    setGone(null);
  };
  /** New things go after the one that is open, or at the end. */
  const add = (item: Item) => {
    setContent((x) => {
      const at = open ? x.items.findIndex((i) => i.id === open) : -1;
      const to = at < 0 ? x.items.length : at + 1;
      return { ...x, items: [...x.items.slice(0, to), item, ...x.items.slice(to)] };
    });
    setAdding(false);
    setOpen(item.id);
  };
  const drop = () => {
    if (drag && over && drag !== over.id)
      setContent((x) => {
        const item = x.items.find((i) => i.id === drag);
        const rest = x.items.filter((i) => i.id !== drag);
        const at = rest.findIndex((i) => i.id === over.id);
        return !item || at < 0 ? x : { ...x, items: [...rest.slice(0, at + (over.after ? 1 : 0)), item, ...rest.slice(at + (over.after ? 1 : 0))] };
      });
    setDrag(null);
    setOver(null);
  };
  const missing = c.items.filter((i) => i.kind === 'q' && !isEmpty(i) && !hasAnswer(i)).length;

  return (
    <div className="space-y-4">
      <Details paper={paper} doc={doc} change={change} setContent={setContent} />
      {c.items.length > 0 && <Tally total={total} target={c.target} count={count} missing={missing} />}

      {c.items.length === 0 && !adding ? (
        <Starters templates={templates} onPick={onTemplate} onOwn={() => setAdding(true)} />
      ) : (
        <ol className="space-y-2" aria-label="Questions">
          {c.items.map((i, at) => {
            const isOpen = open === i.id;
            return (
              <li
                key={i.id}
                id={`build-${i.id}`}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  const after = e.clientY > r.top + r.height / 2;
                  if (over?.id !== i.id || over.after !== after) setOver({ id: i.id, after });
                }}
                onDrop={(e) => { e.preventDefault(); drop(); }}
                className={clsx('relative scroll-mt-44 rounded-card border bg-white transition duration-300 ease-out', isOpen ? 'border-brand/40 shadow-pop' : 'border-surface-line shadow-card', drag === i.id && 'opacity-40', i.kind === 'section' && !isOpen && 'bg-surface-sunken')}
              >
                {over?.id === i.id && drag && drag !== i.id && <span aria-hidden className={clsx('absolute inset-x-2 h-0.5 rounded-full bg-brand', over.after ? '-bottom-[5px]' : '-top-[5px]')} />}
                <div className="flex items-stretch">
                  <span
                    draggable
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'question'); setDrag(i.id); }}
                    onDragEnd={() => { setDrag(null); setOver(null); }}
                    aria-hidden
                    title="Drag to move"
                    className="hidden w-8 shrink-0 cursor-grab items-center justify-center text-ink-faint hover:text-ink active:cursor-grabbing sm:flex"
                  >
                    <DotsSixVertical className="h-5 w-5" weight="bold" />
                  </span>
                  <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : i.id)} className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 rounded-card py-2 pl-4 pr-4 text-left sm:pl-1">
                    {i.kind === 'section' ? (
                      <>
                        <span className="body-4 min-w-0 flex-1 truncate">{i.title || 'Section'}</span>
                        <span className="caption-4 shrink-0 tabular-nums text-ink-soft">{sectionMarks.get(i.id)} marks</span>
                      </>
                    ) : (
                      <>
                        <span className="body-4 w-6 shrink-0 tabular-nums text-brand">{number.get(i.id)}</span>
                        <span className="min-w-0 flex-1">
                          <span className={clsx('body-6 block truncate', isEmpty(i) && 'text-ink-faint')}>{plain(i.text).replace(/\s+/g, ' ').trim() || plain(i.parts.find((p) => p.text.trim())?.text ?? '') || (i.image ? 'Picture question' : `${TYPE_NAME[i.type]}: write it here`)}</span>
                        </span>
                        {i.image && <ImageSquare className="h-4 w-4 shrink-0 text-ink-faint" aria-label="Has a picture" />}
                        {hasAnswer(i) && !isEmpty(i) && <Check className="h-4 w-4 shrink-0 text-growth" weight="bold" aria-label="Has an answer" />}
                        <span className="caption-4 w-8 shrink-0 text-right tabular-nums text-ink-soft" aria-label={`${marksOf(i)} marks`}>{marksOf(i)}</span>
                      </>
                    )}
                    <ChevronDown className={clsx('h-4 w-4 shrink-0 text-ink-faint transition-transform duration-300 ease-out', isOpen && 'rotate-180')} />
                  </button>
                </div>
                {isOpen && (
                  <div className="border-t border-surface-line">
                    {i.kind === 'section'
                      ? <SectionEditor s={i} first={at === 0} last={at === c.items.length - 1} act={act} />
                      : <QuestionEditor q={i} no={number.get(i.id)!} paperId={paper.id} lines={c.look.lines} first={at === 0} last={at === c.items.length - 1} act={act} />}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {(c.items.length > 0 || adding) && (
        <div className="rounded-card border border-dashed border-ink/15 p-3">
          {adding ? (
            <>
              <div className="flex items-center justify-between px-1 pb-2">
                <p className="body-4">What kind of question?</p>
                <button type="button" onClick={() => setAdding(false)} className="min-h-[36px] px-2 text-sm font-medium text-ink-soft hover:text-ink">Close</button>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {(Object.keys(TYPE_NAME) as QType[]).map((t) => (
                  <button key={t} type="button" onClick={() => add(newQuestion(t))} className="min-h-[56px] rounded-xl border border-surface-line bg-white px-3 py-2 text-left transition duration-300 ease-out hover:border-brand/40 hover:bg-brand-soft">
                    <span className="body-4 block">{TYPE_NAME[t]}</span>
                    <span className="caption-5 text-ink-soft">{QUESTION_HELP[t]}</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button className="h-11" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add a question</Button>
              <Button variant="ghost" className="h-11" onClick={() => add(newSection(c.items.filter((i) => i.kind === 'section').length, c.lang))}><TextT className="h-5 w-5" /> Section</Button>
              {paper.ai && (
                <>
                  <Button variant="ghost" className="h-11" onClick={onIdeas}><Lightbulb className="h-5 w-5" /> Ideas</Button>
                  <Button variant="ghost" className="h-11" onClick={onPhoto}><Camera className="h-5 w-5" /> From a photo</Button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {gone && (
        <div role="status" className="fixed inset-x-4 bottom-24 z-40 mx-auto flex max-w-sm animate-fade items-center justify-between gap-3 rounded-2xl bg-navy py-2 pl-4 pr-2 text-sm text-white shadow-pop lg:bottom-6">
          {gone.item.kind === 'section' ? 'Section deleted' : 'Question deleted'}
          <button type="button" onClick={undo} className="flex h-11 items-center gap-2 rounded-xl px-3 font-semibold text-sky transition duration-300 ease-out hover:bg-white/10"><ArrowCounterClockwise className="h-4 w-4" /> Undo</button>
        </div>
      )}
    </div>
  );
}

/** Marks so far, gently, and what the marking scheme still needs. */
function Tally({ total, target, count, missing }: { total: number; target: number | null; count: number; missing: number }) {
  const off = target != null && total !== target;
  return (
    <div className="px-1" aria-live="polite">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="body-4 flex items-center gap-1.5 tabular-nums">
          {target != null && (off ? <AlertTriangle className="h-4 w-4 text-warn" /> : <CheckCircle2 className="h-4 w-4 text-growth" weight="fill" />)}
          {target != null ? `${total} of ${target} marks` : `${total} marks`}
          {off && <span className="caption-5 font-normal text-ink-soft">{total < target! ? `${target! - total} more to add` : `${total - target!} too many`}</span>}
        </p>
        <p className="caption-5 text-ink-soft">{count} question{count === 1 ? '' : 's'}{missing > 0 && `, ${missing} without an answer`}</p>
      </div>
      {target != null && <Progress value={(100 * total) / target} tone={total > target ? 'warn' : total === target ? 'ok' : 'brand'} />}
    </div>
  );
}

function Starters({ templates, onPick, onOwn }: { templates: Meta['templates']; onPick: (key: string) => Promise<void>; onOwn: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <div className="card p-4">
      <p className="title-3 font-semibold">How do you want to start?</p>
      <p className="caption-5 mt-1 text-ink-soft">A ready start brings the sections and the marks. You only type the questions.</p>
      <TemplateTiles templates={templates.filter((t) => t.key !== 'blank')} busy={busy} onPick={async (k) => { setBusy(k); await onPick(k).finally(() => setBusy(null)); }} />
      <Button variant="ghost" className="mt-2 h-11" onClick={onOwn}><Plus className="h-4 w-4" /> Add questions one by one</Button>
    </div>
  );
}

export function TemplateTiles({ templates, onPick, busy, children }: { templates: Meta['templates']; onPick: (key: string) => void; busy: string | null; children?: ReactNode }) {
  return (
    <div className="mt-3 grid gap-2 sm:grid-cols-2">
      {templates.map((t) => (
        <button key={t.key} type="button" disabled={!!busy} onClick={() => onPick(t.key)} className={clsx('flex min-h-[64px] items-center gap-3 rounded-xl border border-surface-line bg-white px-4 py-3 text-left transition duration-300 ease-out hover:border-brand/40 hover:bg-brand-soft disabled:cursor-wait', busy && busy !== t.key && 'opacity-50', busy === t.key && 'border-brand/40 bg-brand-soft')}>
          <span className="min-w-0 flex-1">
            <span className="body-4 block">{t.name}</span>
            <span className="caption-5 text-ink-soft">{busy === t.key ? 'Getting it ready' : t.about}</span>
          </span>
          {t.marks && <span className="caption-4 shrink-0 tabular-nums text-ink-soft">{t.marks} marks</span>}
        </button>
      ))}
      {children}
    </div>
  );
}

// ───── Title, class, time, instructions and look
function Details({ paper, doc, change, setContent }: { paper: PaperFull; doc: Doc; change: (fn: (d: Doc) => Doc) => void; setContent: SetContent }) {
  const [tab, setTab] = useState<'details' | 'look' | null>(null);
  const c = doc.content;
  const head = (p: Partial<Content['header']>) => setContent((x) => ({ ...x, header: { ...x.header, ...p } }));
  const look = (p: Partial<Content['look']>) => setContent((x) => ({ ...x, look: { ...x.look, ...p } }));
  const [target, setTarget] = useState(c.target == null ? '' : String(c.target));
  const typed = useRef(c.target);
  useEffect(() => {
    if (typed.current === c.target) return;
    typed.current = c.target;
    setTarget(c.target == null ? '' : String(c.target));
  }, [c.target]);
  const tabs = [
    { key: 'details' as const, label: 'Details', icon: <ListBullets className="h-5 w-5" /> },
    { key: 'look' as const, label: 'Look', icon: <SlidersHorizontal className="h-5 w-5" /> },
  ];
  return (
    <section className="card">
      <div className="p-4">
        <label className="sr-only" htmlFor="paper-title">Title of the paper</label>
        <input id="paper-title" value={doc.title} maxLength={160} onChange={(e) => change((d) => ({ ...d, title: e.target.value }))} placeholder="Title of the paper"
          className="-mx-2 block w-[calc(100%+1rem)] rounded-lg bg-transparent px-2 py-1 text-xl font-semibold tracking-tight outline-none transition duration-300 ease-out hover:bg-surface-sunken focus:bg-surface-sunken" />
        <p className="caption-5 mt-1 text-ink-soft">{[paper.subjectName, c.header.classLabel, c.header.term, c.header.time].filter(Boolean).join(' · ')}</p>
        <div className="-mb-1 mt-3 flex gap-2">
          {tabs.map((t) => (
            <button key={t.key} type="button" aria-expanded={tab === t.key} onClick={() => setTab(tab === t.key ? null : t.key)} className={clsx('flex h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold transition duration-300 ease-out', tab === t.key ? 'bg-brand-soft text-brand' : 'text-ink-soft hover:bg-navy/5 hover:text-ink')}>
              {t.icon} {t.label}
            </button>
          ))}
        </div>
      </div>
      {tab === 'details' && (
        <div className="space-y-4 border-t border-surface-line p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={say('Class')}><Input aria-label={say('Class')} value={c.header.classLabel} maxLength={80} onChange={(e) => head({ classLabel: e.target.value })} /></Field>
            <Field label="Term"><Input aria-label="Term" value={c.header.term} maxLength={80} onChange={(e) => head({ term: e.target.value })} /></Field>
            <Field label="Time allowed"><Input aria-label="Time allowed" value={c.header.time} maxLength={60} placeholder="e.g. 1 hour 30 minutes" onChange={(e) => head({ time: e.target.value })} /></Field>
            <Field label="Out of how many marks?">
              <Input aria-label="Out of how many marks" inputMode="numeric" value={target} placeholder="e.g. 40" onChange={(e) => {
                const t = e.target.value.replace(/\D/g, '').slice(0, 3);
                setTarget(t);
                typed.current = Number(t) > 0 ? Number(t) : null;
                setContent((x) => ({ ...x, target: typed.current }));
              }} />
            </Field>
          </div>
          <Field label="Instructions" hint="One on each line. They are numbered for you.">
            <RichText value={c.header.instructions} onChange={(instructions) => head({ instructions })} label="Instructions" placeholder="e.g. Answer all the questions." maxLength={2000} />
          </Field>
          <Toggle label={say('Spaces for name, number, class and date')} checked={c.header.boxes} onChange={(boxes) => head({ boxes })} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="body-4">Language of the headings</span>
            <Segmented label="Language of the headings" value={c.lang} onChange={(lang) => setContent((x) => ({ ...x, lang }))} options={[{ value: 'en', label: 'English' }, { value: 'sw', label: 'Kiswahili' }]} />
          </div>
        </div>
      )}
      {tab === 'look' && (
        <div className="space-y-4 border-t border-surface-line p-4">
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Paper style">
            {([['classic', 'Classic', 'font-serif text-center'], ['modern', 'Modern', 'text-left'], ['compact', 'Compact', 'text-left']] as const).map(([key, name, look2]) => (
              <button key={key} type="button" role="radio" aria-checked={c.look.style === key} onClick={() => look({ style: key })} className={clsx('rounded-xl border p-2 transition duration-300 ease-out', c.look.style === key ? 'border-brand bg-brand-soft' : 'border-surface-line hover:border-ink/20')}>
                <StyleSketch kind={key} className={look2} />
                <span className="body-5 mt-2 flex items-center justify-center gap-1">{name}</span>
              </button>
            ))}
          </div>
          <Toggle label="Lines for answers" description={say('Turn off if learners write in a separate answer book.')} checked={c.look.lines} onChange={(lines) => look({ lines })} />
          <Toggle label="School logo" description={paper.school.logoUrl ? undefined : <>Your school has no logo yet. A school leader can add it in <Link to="/app/settings" className="font-medium text-brand hover:underline">Settings</Link>.</>} checked={c.look.logo} onChange={(logo) => look({ logo })} />
          <Toggle label={`“Set by ${paper.setterName ?? say('the teacher')}” at the bottom`} checked={c.look.setBy} onChange={(setBy) => look({ setBy })} />
        </div>
      )}
    </section>
  );
}

/** A tiny drawing of each style, so the choice is seen and not read. */
function StyleSketch({ kind, className }: { kind: 'classic' | 'modern' | 'compact'; className: string }) {
  const rows = kind === 'compact' ? 7 : 4;
  return (
    <span aria-hidden className={clsx('flex h-20 flex-col overflow-hidden rounded-md border border-surface-line bg-white px-2 py-2', kind === 'compact' ? 'gap-1' : 'gap-1.5', className)}>
      <span className={clsx('block h-1.5 rounded-sm bg-navy/70', kind === 'classic' ? 'mx-auto w-3/5' : 'w-1/2')} />
      <span className={clsx('block h-px shrink-0', kind === 'modern' ? 'h-0.5 bg-brand' : 'bg-navy/40')} />
      {Array.from({ length: rows }, (_, i) => <span key={i} className="block h-1 shrink-0 rounded-sm bg-navy/15" style={{ width: i % 2 ? '75%' : '100%' }} />)}
    </span>
  );
}

export function StatusBadge({ status }: { status: PaperFull['status'] }) {
  if (status === 'approved') return <Badge tone="ok"><Check className="h-3 w-3" weight="bold" /> Approved</Badge>;
  if (status === 'submitted') return <Badge tone="brand">Waiting for approval</Badge>;
  if (status === 'changes_requested') return <Badge tone="warn">Changes needed</Badge>;
  return <Badge>Being written</Badge>;
}
