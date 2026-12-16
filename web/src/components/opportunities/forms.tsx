import { useEffect, useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { EyeSlash, Plus, X } from '@phosphor-icons/react';
import { Avatar, Badge, Field, Input, Skeleton, type Tone } from '../ui';
import { useApi } from '../../lib/hooks';
import { ApiError, fieldError } from '../../lib/api';
import { schoolToday } from '../../lib/format';
import { say } from '../../lib/say';

/** Form pieces shared by the support, scholarship and job screens. */
export interface PickedLearner { id: string; name: string; admissionNo: string; className: string | null; who: string; guardians: { name: string; relationship: string | null }[] }
export interface ConsentInput { by: string; relationship: string; method: 'signed_form' | 'in_person' | 'phone'; on: string }
export const noConsent = (): ConsentInput => ({ by: '', relationship: '', method: 'in_person', on: schoolToday() });

/** Any field starting with `name`, so a problem inside a group is never silent. */
export const anyError = (err: unknown, name: string) =>
  err instanceof ApiError && err.fields ? Object.entries(err.fields).find(([k]) => k === name || k.startsWith(`${name}.`))?.[1]?.[0] : undefined;

export function Chips<V extends string>({ options, value, onChange, label }: { options: { value: V; label: string }[]; value: V | ''; onChange: (v: V) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)} className={clsx('min-h-11 rounded-full border px-4 text-sm font-semibold transition', value === o.value ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line bg-white text-ink hover:bg-surface-sunken')}>{o.label}</button>
      ))}
    </div>
  );
}

/** Find a learner, and see exactly what the public would read about them. */
export function LearnerPicker({ value, onChange, error }: { value: PickedLearner | null; onChange: (l: PickedLearner | null) => void; error?: string }) {
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState('');
  useEffect(() => { const t = setTimeout(() => setAsked(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const { data, loading, error: failed } = useApi<PickedLearner[]>(!value && asked.length >= 2 ? `/support/learners?q=${encodeURIComponent(asked)}` : null);
  if (value)
    return (
      <div className="rounded-xl border border-surface-line p-3">
        <div className="flex items-center gap-3">
          <Avatar name={value.name} size={36} />
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{value.name}</p><p className="caption-5 text-ink-soft">{[value.className, value.admissionNo].filter(Boolean).join(' · ')}</p></div>
          <button type="button" onClick={() => onChange(null)} className="min-h-11 px-2 text-sm font-semibold text-brand">Change</button>
        </div>
        <p className="caption-5 mt-2 flex items-start gap-2 rounded-lg bg-surface-sunken p-2 text-ink-soft"><EyeSlash className="mt-px h-4 w-4 shrink-0" /> <span>Others will only see: <strong className="text-ink">{value.who}</strong>. Never the name, photo or {say('class')}.</span></p>
      </div>
    );
  return (
    <div>
      <Field label={say('Which learner?')} error={error}><Input className="min-h-11" autoComplete="off" placeholder="Type a name or admission number" value={q} onChange={(e) => setQ(e.target.value)} error={error} /></Field>
      {failed && <p className="caption-4 mt-1 text-bad">{failed.message}</p>}
      {asked.length >= 2 && (loading && !data ? <Skeleton className="mt-2 h-12" /> : data && (
        data.length ? (
          <ul className="mt-2 divide-y divide-surface-line overflow-hidden rounded-xl border border-surface-line">
            {data.map((l) => <li key={l.id}><button type="button" onClick={() => onChange(l)} className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-sunken"><Avatar name={l.name} size={28} /><span className="min-w-0 flex-1 truncate text-sm font-semibold">{l.name}</span><span className="caption-5 shrink-0 text-ink-soft">{l.className}</span></button></li>)}
          </ul>
        ) : <p className="caption-5 mt-2 text-ink-soft">{say('No learner found with that name.')}</p>
      ))}
    </div>
  );
}

const HOW = [{ value: 'in_person', label: 'In person' }, { value: 'signed_form', label: 'Signed a form' }, { value: 'phone', label: 'By phone' }] as const;
/** Who agreed, how and when. Nothing about a learner goes out without it. */
export function ConsentFields({ learner, value, onChange, err }: { learner: PickedLearner | null; value: ConsentInput; onChange: (v: ConsentInput) => void; err: unknown }) {
  const known = learner?.guardians ?? [];
  return (
    <fieldset className="space-y-3 rounded-xl border border-surface-line p-4">
      <legend className="px-1 text-sm font-semibold">{say('The parent or guardian agreed')}</legend>
      <p className="caption-5 text-ink-soft">Ask first. Tell them the post shows no name, and that they can say stop at any time.</p>
      {known.length > 0 && (
        <Chips label="Who agreed?" value={known.some((g) => g.name === value.by) ? value.by : ''} onChange={(by) => onChange({ ...value, by, relationship: known.find((g) => g.name === by)?.relationship ?? '' })} options={known.map((g) => ({ value: g.name, label: g.relationship ? `${g.name} (${g.relationship})` : g.name }))} />
      )}
      <Field label="Who agreed?" error={fieldError(err, 'consent.by') ?? fieldError(err, 'consent')}><Input className="min-h-11" maxLength={120} value={value.by} onChange={(e) => onChange({ ...value, by: e.target.value, relationship: known.find((g) => g.name === e.target.value)?.relationship ?? '' })} /></Field>
      <div><span className="label">How?</span><Chips label="How did they agree?" options={[...HOW]} value={value.method} onChange={(method) => onChange({ ...value, method })} /></div>
      <Field label="When?" error={fieldError(err, 'consent.on')}><Input className="min-h-11" type="date" max={schoolToday()} value={value.on} onChange={(e) => onChange({ ...value, on: e.target.value })} /></Field>
    </fieldset>
  );
}

/** Requirements, one per line, with one-tap suggestions. */
export function LinesEditor({ label, value, onChange, suggestions, error, max = 12 }: { label: string; value: string[]; onChange: (v: string[]) => void; suggestions: string[]; error?: string; max?: number }) {
  const [text, setText] = useState('');
  const add = (s: string) => { const v = s.trim().slice(0, 160); if (v && !value.includes(v) && value.length < max) onChange([...value, v]); };
  const left = suggestions.filter((s) => !value.includes(s));
  return (
    <div>
      <span className="label">{label}</span>
      {value.length > 0 && (
        <ul className="mb-2 space-y-1.5">
          {value.map((r) => (
            <li key={r} className="flex items-center gap-2 rounded-xl bg-surface-sunken pl-3 text-sm"><span className="min-w-0 flex-1 break-words py-2">{r}</span><button type="button" aria-label={`Remove ${r}`} onClick={() => onChange(value.filter((x) => x !== r))} className="flex h-11 w-11 shrink-0 items-center justify-center text-ink-faint hover:text-ink"><X className="h-4 w-4" /></button></li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input className="min-h-11" aria-label={`Add to ${label}`} placeholder="Write one and press Enter" maxLength={160} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { add(text); setText(''); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(text); setText(''); } }} />
      </div>
      {left.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{left.map((s) => <button key={s} type="button" onClick={() => add(s)} className="inline-flex min-h-9 items-center gap-1 rounded-full border border-dashed border-brand/40 px-3 text-left text-xs font-semibold text-brand hover:bg-brand-soft"><Plus className="h-3 w-3 shrink-0" /> {s}</button>)}</div>}
      {error && <p className="caption-4 mt-1 text-bad">{error}</p>}
    </div>
  );
}

export const STATE: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  open: { label: 'Open', tone: 'ok' },
  ended: { label: 'Last day passed', tone: 'warn' },
  met: { label: 'Fully supported', tone: 'brand' },
  closed: { label: 'Closed', tone: 'neutral' },
  taken_down: { label: 'Taken down', tone: 'bad' },
  proposed: { label: 'From a sponsor: please check', tone: 'warn' },
};
export const StateBadge = ({ state }: { state: string }) => <Badge tone={STATE[state]?.tone} className="shrink-0">{STATE[state]?.label ?? state}</Badge>;

export const Section = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => (
  <section className="mt-8"><h2 className="title-2 font-semibold">{title}</h2>{hint && <p className="body-6 mt-1 text-ink-soft">{hint}</p>}<div className="mt-3">{children}</div></section>
);
