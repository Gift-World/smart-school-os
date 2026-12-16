import { say } from '../../lib/say';
import { useRef, useState } from 'react';
import { clsx } from 'clsx';
import { ArrowDown, ArrowUp, Copy, ImageSquare, Trash, X, Plus } from '@phosphor-icons/react';
import { Check } from '../icons';
import { Alert, Button, Field, Input, Select, Skeleton } from '../ui';
import { api } from '../../lib/api';
import { Segmented, Stepper } from './controls';
import { shrinkPicture } from './picture';
import { FormatBar, RichText } from './RichText';
import { changeType, hasParts, marksOf, newPart, pictureUrl, TYPE_NAME, type Item, type Part, type QType, type Question, type Section } from './types';

/** On a phone, opening a written question should not throw up the keyboard. */
const finePointer = () => window.matchMedia('(pointer: fine)').matches;
const letter = (i: number) => String.fromCharCode(65 + i);
export interface EditorActions { patch: (id: string, fn: (i: Item) => Item) => void; move: (id: string, by: -1 | 1) => void; copy: (id: string) => void; remove: (id: string) => void }

/** Up, down, copy and delete, the same for questions and sections. */
function Tools({ item, first, last, act }: { item: Item; first: boolean; last: boolean; act: EditorActions }) {
  const key = 'flex h-11 min-w-[44px] items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-medium text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink disabled:opacity-40';
  return (
    <div className="flex items-center gap-1 border-t border-surface-line pt-3">
      <button type="button" className={key} disabled={first} aria-label="Move up" onClick={() => act.move(item.id, -1)}><ArrowUp className="h-[18px] w-[18px]" /></button>
      <button type="button" className={key} disabled={last} aria-label="Move down" onClick={() => act.move(item.id, 1)}><ArrowDown className="h-[18px] w-[18px]" /></button>
      <button type="button" className={clsx(key, 'ml-auto')} onClick={() => act.copy(item.id)}><Copy className="h-[18px] w-[18px]" /> Copy</button>
      <button type="button" className={clsx(key, 'hover:bg-red-50 hover:text-bad')} onClick={() => act.remove(item.id)}><Trash className="h-[18px] w-[18px]" /> Delete</button>
    </div>
  );
}

export function SectionEditor({ s, first, last, act }: { s: Section; first: boolean; last: boolean; act: EditorActions }) {
  const set = (p: Partial<Section>) => act.patch(s.id, (i) => ({ ...(i as Section), ...p }));
  return (
    <div className="space-y-4 p-4">
      <Field label="Heading" hint="The marks are added for you, like SECTION A (40 marks).">
        <Input value={s.title} onChange={(e) => set({ title: e.target.value })} maxLength={160} aria-label="Section heading" autoFocus />
      </Field>
      <Field label="What to do in this section">
        <RichText value={s.note} onChange={(note) => set({ note })} label="What to do in this section" placeholder="e.g. Answer all the questions." maxLength={600} />
      </Field>
      <Tools item={s} first={first} last={last} act={act} />
    </div>
  );
}

export function QuestionEditor({ q, no, paperId, lines, first, last, act }: { q: Question; no: number; paperId: string; /** Answer lines are switched on for the paper. */ lines: boolean; first: boolean; last: boolean; act: EditorActions }) {
  const root = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<Question>) => act.patch(q.id, (i) => ({ ...(i as Question), ...p }));
  const setPart = (id: string, p: Partial<Part>) => act.patch(q.id, (i) => ({ ...(i as Question), parts: (i as Question).parts.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
  const addPicture = async (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    setBusy(true);
    try {
      const { image, ratio } = await shrinkPicture(f);
      const { id } = await api.post<{ id: string }>(`/papers/${paperId}/images`, { image });
      act.patch(q.id, (i) => ({ ...(i as Question), image: { id, ratio, size: (i as Question).image?.size ?? 'medium' } }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const parts = hasParts(q);
  const written = q.type === 'short' || q.type === 'long';
  const answerLabel = `Answer to question ${no}`;

  return (
    <div ref={root} className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Select aria-label="Kind of question" value={q.type} onChange={(e) => act.patch(q.id, (i) => changeType(i as Question, e.target.value as QType))} className="h-11 w-auto min-w-[180px] flex-1 font-medium sm:flex-none">
          {(Object.keys(TYPE_NAME) as QType[]).map((t) => <option key={t} value={t}>{TYPE_NAME[t]}</option>)}
        </Select>
        {parts ? <span className="body-5 text-ink-soft">{marksOf(q)} marks, from the parts</span> : <Stepper label="Marks" value={q.marks} onChange={(marks) => set({ marks })} />}
      </div>

      <div className="space-y-2">
        <FormatBar root={root} />
        <RichText value={q.text} onChange={(text) => set({ text })} label={`Question ${no}`} autoFocus={!q.text || finePointer()} onPicture={addPicture} className="min-h-[72px]"
          placeholder={q.type === 'blanks' ? 'e.g. The capital city of Kenya is ____.' : q.type === 'truefalse' ? 'Write something that is true or false' : 'Write the question'} />
        {q.type === 'blanks' && (
          <button type="button" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-brand hover:underline" onClick={() => set({ text: `${q.text}${q.text && !/\s$/.test(q.text) ? ' ' : ''}_____ ` })}>
            <Plus className="h-4 w-4" /> Add a gap
          </button>
        )}
        {err && <Alert tone="bad">{err}</Alert>}
        {busy && !q.image && <Skeleton className="h-24" />}
        {q.image ? (
          <div className="flex items-center gap-3 rounded-xl border border-surface-line p-2">
            <img src={pictureUrl(paperId, q.image.id)} alt="" className={clsx('h-16 w-20 shrink-0 rounded-lg bg-surface-sunken object-contain', busy && 'opacity-40')} />
            <Segmented label="Picture size" className="min-w-0 flex-1" value={q.image.size} onChange={(size) => set({ image: { ...q.image!, size } })} options={[{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'full', label: 'Full' }]} />
            <button type="button" aria-label="Take the picture out" onClick={() => set({ image: null })} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-soft transition duration-300 ease-out hover:bg-red-50 hover:text-bad"><X className="h-4 w-4" /></button>
          </div>
        ) : (
          !busy && <Button variant="ghost" className="h-11 px-2 text-brand hover:bg-brand-soft hover:text-brand" onClick={() => file.current?.click()}><ImageSquare className="h-5 w-5" /> Add a picture</Button>
        )}
        <input ref={file} type="file" accept="image/*" className="hidden" onChange={(e) => { void addPicture(e.target.files?.[0]); e.target.value = ''; }} />
      </div>

      {q.type === 'mcq' && (
        <fieldset className="space-y-2">
          <legend className="label">Choices <span className="font-normal text-ink-soft">(tap the letter of the right one)</span></legend>
          {q.options.map((o, i) => (
            <div key={i} className="flex items-start gap-2">
              <button type="button" aria-pressed={q.correct === i} aria-label={`${letter(i)} is the right answer`} onClick={() => set({ correct: q.correct === i ? null : i })}
                className={clsx('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border text-sm font-bold transition duration-300 ease-out', q.correct === i ? 'border-growth bg-growth text-white' : 'border-surface-line bg-white text-ink-soft hover:border-growth hover:text-growth')}>
                {q.correct === i ? <Check className="h-5 w-5" weight="bold" /> : letter(i)}
              </button>
              <RichText value={o} onChange={(v) => set({ options: q.options.map((x, j) => (j === i ? v : x)) })} label={`Choice ${letter(i)}`} placeholder={`Choice ${letter(i)}`} multiline={false} maxLength={400} className="min-w-0 flex-1" />
              {q.options.length > 2 && (
                <button type="button" aria-label={`Remove choice ${letter(i)}`} onClick={() => set({ options: q.options.filter((_, j) => j !== i), correct: q.correct == null || q.correct === i ? null : q.correct > i ? q.correct - 1 : q.correct })}
                  className="flex h-11 w-9 shrink-0 items-center justify-center rounded-xl text-ink-faint transition duration-300 ease-out hover:bg-navy/5 hover:text-ink"><X className="h-4 w-4" /></button>
              )}
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {q.options.length < 6 ? <Button variant="ghost" className="h-11 px-2" onClick={() => set({ options: [...q.options, ''] })}><Plus className="h-4 w-4" /> Add a choice</Button> : <span />}
            <Segmented label="Choices across the page" value={q.columns} onChange={(columns) => set({ columns })} options={[{ value: 1, label: '1', name: 'One below the other' }, { value: 2, label: '2 across', name: 'Two across' }, { value: 4, label: '4 across', name: 'Four across' }]} />
          </div>
        </fieldset>
      )}

      {q.type === 'truefalse' && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="body-5">The right answer is</span>
          <Segmented label="The right answer" value={q.isTrue == null ? null : q.isTrue ? 'yes' : 'no'} onChange={(v) => set({ isTrue: v === 'yes' })} options={[{ value: 'yes', label: 'True' }, { value: 'no', label: 'False' }]} className="w-44" />
        </div>
      )}

      {q.type === 'matching' && (
        <div className="space-y-2">
          <p className="caption-5 text-ink-soft">Type each pair side by side. The paper mixes up the right side for you.</p>
          {q.pairs.map((p, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="flex h-11 w-5 shrink-0 items-center text-sm font-semibold text-ink-soft">{i + 1}</span>
              <RichText value={p.left} onChange={(left) => set({ pairs: q.pairs.map((x, j) => (j === i ? { ...x, left } : x)) })} label={`Pair ${i + 1}, left`} placeholder="Cow" multiline={false} maxLength={300} className="min-w-0 flex-1" />
              <RichText value={p.right} onChange={(right) => set({ pairs: q.pairs.map((x, j) => (j === i ? { ...x, right } : x)) })} label={`Pair ${i + 1}, right`} placeholder="Calf" multiline={false} maxLength={300} className="min-w-0 flex-1" />
              <button type="button" aria-label={`Remove pair ${i + 1}`} disabled={q.pairs.length <= 2} onClick={() => set({ pairs: q.pairs.filter((_, j) => j !== i) })} className="flex h-11 w-9 shrink-0 items-center justify-center rounded-xl text-ink-faint transition duration-300 ease-out hover:bg-navy/5 hover:text-ink disabled:opacity-30"><X className="h-4 w-4" /></button>
            </div>
          ))}
          {q.pairs.length < 12 && <Button variant="ghost" className="h-11 px-2" onClick={() => set({ pairs: [...q.pairs, { left: '', right: '' }] })}><Plus className="h-4 w-4" /> Add a pair</Button>}
        </div>
      )}

      {written && !parts && lines && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Stepper label="Answer lines" value={q.lines} max={60} onChange={(n) => set({ lines: Math.round(n) })} />
          <Segmented label="Space for the answer" value={q.space} onChange={(space) => set({ space })} options={[{ value: 'lines', label: 'Lines' }, { value: 'blank', label: 'Empty space' }]} />
        </div>
      )}

      {written && q.parts.map((p, i) => (
        <div key={p.id} className="space-y-2 rounded-xl bg-surface-sunken p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="body-4">Part ({letter(i).toLowerCase()})</p>
            <button type="button" onClick={() => set({ parts: q.parts.filter((x) => x.id !== p.id) })} className="flex h-11 items-center gap-1 rounded-xl px-2 text-sm text-ink-soft transition duration-300 ease-out hover:text-bad"><X className="h-4 w-4" /> Remove</button>
          </div>
          <RichText value={p.text} onChange={(text) => setPart(p.id, { text })} label={`Part ${letter(i).toLowerCase()}`} placeholder="Write this part" maxLength={2000} />
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Stepper label="Marks" value={p.marks} onChange={(marks) => setPart(p.id, { marks })} />
            {lines && <Stepper label="Lines" value={p.lines} max={40} onChange={(n) => setPart(p.id, { lines: Math.round(n) })} />}
          </div>
          <RichText value={p.answer} onChange={(answer) => setPart(p.id, { answer })} label={`Answer to part ${letter(i).toLowerCase()}`} placeholder="Answer, for the marking scheme" maxLength={2000} />
        </div>
      ))}
      {written && q.parts.length < 12 && (
        <Button variant="ghost" className="h-11 px-2" onClick={() => set({ parts: [...q.parts, { ...newPart(), ...(q.parts.length ? {} : { marks: q.marks, lines: Math.min(40, q.lines), answer: q.answer.slice(0, 2000) }) }] })}>
          <Plus className="h-4 w-4" /> {parts ? `Add part (${letter(q.parts.length).toLowerCase()})` : 'Split into parts (a), (b)'}
        </Button>
      )}

      {(q.type === 'blanks' || (written && !parts)) && (
        <Field label="Answer" hint={say('Only on the marking scheme. Learners never see it.')}>
          <RichText value={q.answer} onChange={(answer) => set({ answer })} label={answerLabel} placeholder="What earns the marks?" maxLength={3000} />
        </Field>
      )}
      <Tools item={q} first={first} last={last} act={act} />
    </div>
  );
}
