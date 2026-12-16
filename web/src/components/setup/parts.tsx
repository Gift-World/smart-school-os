import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { Check, Microphone, PaperPlaneRight, Plus, Sparkle, Stop, X } from '@phosphor-icons/react';
import { Button } from '../ui';
import { useDictation } from '../../lib/voice';
import { useT, type Key } from '../../lib/i18n';

/** The same list as server understand.ts. Nothing here is applied until the person approves it. */
export type Change =
  | { op: 'name' | 'county'; value: string }
  | { op: 'sections' | 'levels'; value: string[] }
  | { op: 'streams'; levels: string[] | 'all'; value: string[] }
  | { op: 'dayBoarding' | 'ownership' | 'learnerMix'; value: string }
  | { op: 'subject.add'; name: string; department?: string | null; levels?: string[] }
  | { op: 'subject.remove' | 'department.remove'; name: string }
  | { op: 'department.add'; name: string; subjects?: string[] };

export const SCHOOL_SECTIONS = ['pre_primary', 'primary', 'junior', 'senior', 'forms'];
export const CAMBRIDGE_SECTIONS = ['cambridge_early', 'cambridge_primary', 'cambridge_lower', 'cambridge_igcse', 'cambridge_alevel'];
export const HIGHER_SECTIONS = ['tvet', 'college', 'university'];
const sectionKey = (s: string) => `sec.${s}` as Key;

const and = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} & ${xs.at(-1)}`);
/** "Grade 1, Grade 2, Grade 3" reads better as "Grade 1 to 3". */
export function shortLevels(names: string[]) {
  const groups: { word: string; from: number; to: number }[] = [];
  const other: string[] = [];
  for (const n of names) {
    const m = n.match(/^(PP|Grade |Form |Year |Level )(\d+)/);
    if (!m) other.push(n);
    else {
      const last = groups.at(-1), x = Number(m[2]);
      if (last && last.word === m[1] && last.to === x - 1) last.to = x;
      else groups.push({ word: m[1], from: x, to: x });
    }
  }
  return and([...groups.map((g) => (g.from === g.to ? `${g.word}${g.from}` : `${g.word}${g.from} to ${g.word === 'PP' ? 'PP' : ''}${g.to}`)), ...other]);
}

export function useDescribe() {
  const t = useT();
  return (c: Change): { verb: string; text: string } => {
    switch (c.op) {
      case 'name': return { verb: t('say.name'), text: c.value };
      case 'county': return { verb: t('reg.county'), text: c.value };
      case 'sections': return { verb: t('say.runs'), text: and(c.value.map((s) => t(sectionKey(s)))) };
      case 'levels': return { verb: t('say.only'), text: shortLevels(c.value) };
      case 'streams': return { verb: t('say.streams'), text: `${c.value.join(', ')} · ${c.levels === 'all' ? t('say.everyClass') : shortLevels(c.levels)}` };
      case 'dayBoarding': case 'ownership': case 'learnerMix': return { verb: t('say.kind'), text: t(`kind.${c.value}` as Key) };
      case 'subject.add': return { verb: t('say.add'), text: [c.name, c.department && `→ ${c.department}`, c.levels?.length && `(${shortLevels(c.levels)})`].filter(Boolean).join(' ') };
      case 'subject.remove': case 'department.remove': return { verb: t('say.remove'), text: c.name };
      case 'department.add': return { verb: `${t('say.add')} ${t('say.division')}`, text: c.name + (c.subjects?.length ? `: ${and(c.subjects)}` : '') };
    }
  };
}

/**
 * Type it or say it. Owlbrain shows what it understood as a tick list; only what is ticked is used,
 * and only after "Yes, do it".
 */
export function SayBox({ examples, understand, onApply, compact }: { examples: string[]; understand: (text: string) => Promise<Change[]>; onApply: (changes: Change[]) => void | Promise<void>; compact?: boolean }) {
  const t = useT();
  const describe = useDescribe();
  const id = useId();
  const [text, setText] = useState('');
  const [found, setFound] = useState<Change[] | null>(null);
  const [off, setOff] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<'read' | 'save' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tip, setTip] = useState(0);
  const voice = useDictation((said, done) => {
    setText(said);
    if (done) void read(said);
  });
  useEffect(() => {
    const i = setInterval(() => setTip((n) => (n + 1) % examples.length), 5000);
    return () => clearInterval(i);
  }, [examples.length]);
  async function read(said = text) {
    if (said.trim().length < 2) return;
    setBusy('read');
    setErr(null);
    try {
      setFound(await understand(said.trim()));
      setOff(new Set());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const apply = async () => {
    setBusy('save');
    setErr(null);
    try {
      await onApply(found!.filter((_, i) => !off.has(i)));
      setFound(null);
      setText('');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className={clsx('rounded-2xl border border-brand/20 bg-brand-soft', compact ? 'p-3' : 'p-4')}>
      <label htmlFor={id} className="caption-3 flex items-center gap-1.5 text-brand"><Sparkle weight="fill" className="h-4 w-4" /> {t('say.title')}</label>
      <div className="mt-2 flex items-center gap-2">
        <div className={clsx('flex min-w-0 flex-1 items-center rounded-xl border bg-white pl-3 transition', voice.on ? 'border-bad ring-2 ring-bad/20' : 'border-surface-line focus-within:border-brand')}>
          <input id={id} value={text} onChange={(e) => setText(e.target.value)} maxLength={1500} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void read(); } }} placeholder={voice.on ? t('say.listening') : examples[tip]} className="!ring-0 !ring-offset-0 h-11 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-faint" autoComplete="off" />
          {voice.ready && (
            <button type="button" onClick={voice.toggle} aria-label={voice.on ? t('say.stop') : t('say.speak')} aria-pressed={voice.on} className={clsx('m-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition', voice.on ? 'animate-pulse bg-bad text-white' : 'text-brand hover:bg-brand-soft')}>
              {voice.on ? <Stop weight="fill" className="h-5 w-5" /> : <Microphone weight="fill" className="h-5 w-5" />}
            </button>
          )}
        </div>
        <Button type="button" onClick={() => void read()} className="h-11 w-11 !px-0" aria-label={t('say.send')} loading={busy === 'read'} disabled={text.trim().length < 2}>{busy === 'read' ? null : <PaperPlaneRight weight="fill" className="h-5 w-5" />}</Button>
      </div>
      {(err || voice.error) && <p className="caption-5 mt-2 text-bad" role="alert">{err ?? t('say.noMic')}</p>}
      {found && (
        <div className="mt-3 animate-fade rounded-xl bg-white p-3 shadow-card" role="status">
          {found.length === 0 ? (
            <p className="body-6 text-ink-soft">{t('say.nothing')} <span className="text-ink">“{examples[0]}”</span></p>
          ) : (
            <>
              <p className="body-5">{t('say.understood')}</p>
              <ul className="mt-2 space-y-1">
                {found.map((c, i) => {
                  const d = describe(c), on = !off.has(i);
                  return (
                    <li key={i}>
                      <label className="flex min-h-[2.5rem] cursor-pointer items-center gap-2.5 rounded-lg px-1.5 hover:bg-surface-sunken">
                        <input type="checkbox" className="h-4 w-4 shrink-0 accent-[rgb(var(--brand))]" checked={on} onChange={() => setOff((s) => { const n = new Set(s); on ? n.add(i) : n.delete(i); return n; })} />
                        <span className={clsx('body-6 min-w-0', !on && 'text-ink-faint line-through')}><span className="text-ink-soft">{d.verb}:</span> <b className="font-semibold">{d.text}</b></span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-3 flex gap-2">
                <Button type="button" size="sm" className="h-10" onClick={apply} loading={busy === 'save'} disabled={off.size === found.length}><Check weight="bold" className="h-4 w-4" /> {t('say.yes')}</Button>
                <Button type="button" size="sm" className="h-10" variant="ghost" onClick={() => setFound(null)}>{t('say.no')}</Button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** One answer out of a few, all visible. Tapping the chosen one again clears it. */
export function Chips({ label, value, options, onChange }: { label: string; value: string | null | undefined; options: { value: string; label: string }[]; onChange: (v: string | null) => void }) {
  return (
    <fieldset>
      <legend className="label">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(value === o.value ? null : o.value)} className={clsx('min-h-[2.5rem] rounded-full border px-4 text-sm transition', value === o.value ? 'border-brand bg-brand font-semibold text-white' : 'border-surface-line bg-white text-ink-soft hover:border-brand/40')}>
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export interface Choice { key: string; label: string; hint: string; system: string }
/** Every section a school can run. A college or university stands alone, so choosing one clears the rest. */
export function SectionPicker({ choices, value, onChange, locked = [] }: { choices: Choice[]; value: string[]; onChange: (v: string[]) => void; locked?: string[] }) {
  const t = useT();
  const toggle = (k: string) => {
    if (locked.includes(k)) return;
    if (HIGHER_SECTIONS.includes(k)) return onChange(value.includes(k) ? [] : [k]);
    const rest = value.filter((x) => !HIGHER_SECTIONS.includes(x));
    onChange(rest.includes(k) ? rest.filter((x) => x !== k) : [...rest, k]);
  };
  const group = (keys: string[]) => (
    <div className="grid grid-cols-2 gap-2">
      {choices.filter((c) => keys.includes(c.key)).map((c) => {
        const on = value.includes(c.key);
        return (
          <button key={c.key} type="button" role="checkbox" aria-checked={on} onClick={() => toggle(c.key)} className={clsx('flex min-h-[3.5rem] items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition', on ? 'border-brand bg-brand-soft' : 'border-surface-line bg-white hover:border-brand/40')}>
            <span className={clsx('flex h-5 w-5 shrink-0 items-center justify-center rounded-md border', on ? 'border-brand bg-brand text-white' : 'border-surface-line')}>{on && <Check weight="bold" className="h-3.5 w-3.5" />}</span>
            <span className="min-w-0"><span className="body-5 block leading-tight">{t(sectionKey(c.key))}</span><span className="caption-5 block text-ink-soft">{c.hint}</span></span>
          </button>
        );
      })}
    </div>
  );
  const anyCambridge = value.some((v) => CAMBRIDGE_SECTIONS.includes(v));
  const [cambridge, setCambridge] = useState(anyCambridge);
  const higher = value.some((v) => HIGHER_SECTIONS.includes(v));
  return (
    <div className="space-y-3">
      {higher ? group(HIGHER_SECTIONS) : (
        <>
          {group(SCHOOL_SECTIONS)}
          {cambridge || anyCambridge ? (
            <div><p className="caption-4 mb-2 text-ink-soft">Cambridge</p>{group(CAMBRIDGE_SECTIONS)}</div>
          ) : (
            <button type="button" onClick={() => setCambridge(true)} className="caption-4 inline-flex min-h-[2.25rem] items-center gap-1 text-brand"><Plus weight="bold" className="h-3.5 w-3.5" /> {t('reg.addCambridge')}</button>
          )}
        </>
      )}
    </div>
  );
}

/** A box that drops down a list to pick from, and takes whatever else is written. */
export function PickOrWrite({ options, onPick, placeholder, label, autoFocus, onClose }: { options: string[]; onPick: (v: string) => void; placeholder: string; label: string; autoFocus?: boolean; onClose?: () => void }) {
  const t = useT();
  const list = useId();
  const box = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(!!autoFocus);
  const [at, setAt] = useState(0);
  const word = q.trim().replace(/\s+/g, ' ');
  const shown = useMemo(() => options.filter((o) => o.toLowerCase().includes(word.toLowerCase())).slice(0, 40), [options, word]);
  const isNew = word.length > 1 && !options.some((o) => o.toLowerCase() === word.toLowerCase());
  const rows = [...shown.map((v) => ({ v, fresh: false })), ...(isNew ? [{ v: word, fresh: true }] : [])];
  useEffect(() => setAt(0), [word]);
  useEffect(() => {
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); onClose?.(); } };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [onClose]);
  const pick = (v: string) => { onPick(v); setQ(''); setAt(0); };
  return (
    <div ref={box} className="relative">
      <input
        role="combobox" aria-expanded={open} aria-controls={list} aria-label={label} aria-activedescendant={open && rows[at] ? `${list}-${at}` : undefined}
        value={q} autoFocus={autoFocus} maxLength={60} placeholder={placeholder} autoComplete="off" className="input"
        onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % Math.max(rows.length, 1)); }
          else if (e.key === 'Enter' && rows[at]) { e.preventDefault(); pick(rows[at].v); }
          else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); onClose?.(); }
        }}
      />
      {open && rows.length > 0 && (
        <ul id={list} role="listbox" className="absolute z-30 mt-1 max-h-60 w-full min-w-[15rem] overflow-y-auto rounded-xl border border-surface-line bg-white p-1 shadow-pop">
          {rows.map((r, i) => (
            <li key={r.v + r.fresh} id={`${list}-${i}`} role="option" aria-selected={i === at} onPointerDown={(e) => { e.preventDefault(); pick(r.v); }} onPointerEnter={() => setAt(i)} className={clsx('flex min-h-[2.5rem] cursor-pointer items-center gap-2 rounded-lg px-3 text-sm', i === at && 'bg-brand-soft text-brand')}>
              {r.fresh ? <><Plus weight="bold" className="h-3.5 w-3.5 shrink-0" /> <span>{t('say.add')} “{r.v}”</span></> : r.v}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A small removable word, such as a stream or a subject. */
export function Tag({ children, onRemove, label }: { children: ReactNode; onRemove?: () => void; label: string }) {
  const t = useT();
  return (
    <span className="inline-flex min-h-[2rem] items-center gap-1 rounded-full bg-surface-sunken pl-3 pr-1 text-sm">
      {children}
      {onRemove ? <button type="button" onClick={onRemove} aria-label={`${t('say.remove')} ${label}`} className="flex h-7 w-7 items-center justify-center rounded-full text-ink-faint transition hover:bg-bad/10 hover:text-bad"><X weight="bold" className="h-3 w-3" /></button> : <span className="w-2" />}
    </span>
  );
}
