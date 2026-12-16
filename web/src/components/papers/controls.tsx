import { useEffect, useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { Minus, Plus } from '@phosphor-icons/react';

/** A small row of choices, one picked. */
export function Segmented<T extends string | number>({ value, options, onChange, label, className }: { value: T | null; options: { value: T; label: ReactNode; name?: string }[]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={clsx('flex gap-1 rounded-xl bg-navy/5 p-1', className)}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={value === o.value} aria-label={o.name} onClick={() => onChange(o.value)}
          className={clsx('flex min-h-[36px] flex-1 items-center justify-center whitespace-nowrap rounded-lg px-3 text-sm font-semibold transition duration-300 ease-out', value === o.value ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A number with minus and plus. The box can be empty while typing. */
export function Stepper({ value, onChange, label, min = 0, max = 200, step = 1, showLabel = true }: { value: number; onChange: (n: number) => void; label: string; min?: number; max?: number; step?: number; showLabel?: boolean }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText((t) => (Number(t) === value && t !== '' ? t : String(value))), [value]);
  const set = (n: number) => onChange(Math.min(max, Math.max(min, Math.round(n * 2) / 2)));
  const key = 'flex h-11 w-10 shrink-0 items-center justify-center text-ink-soft transition duration-300 ease-out hover:bg-surface-sunken hover:text-ink disabled:opacity-40';
  return (
    <div className="flex items-center gap-2">
      {showLabel && <span className="body-5 text-ink-soft">{label}</span>}
      <div className="flex overflow-hidden rounded-xl border border-surface-line bg-white focus-within:border-brand focus-within:ring-4 focus-within:ring-brand/10">
        <button type="button" className={key} aria-label={`${label}: less`} disabled={value <= min} onClick={() => set(value - step)}><Minus className="h-4 w-4" /></button>
        <input
          aria-label={label}
          inputMode="decimal"
          value={text}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            const t = e.target.value.replace(',', '.').replace(/[^0-9.]/g, '').slice(0, 5);
            setText(t);
            if (t !== '' && Number.isFinite(Number(t)) && Number(t) >= min && Number(t) <= max) set(Number(t));
          }}
          onBlur={() => setText(String(value))}
          className="h-11 w-11 bg-transparent text-center text-sm font-semibold tabular-nums outline-none"
        />
        <button type="button" className={key} aria-label={`${label}: more`} disabled={value >= max} onClick={() => set(value + step)}><Plus className="h-4 w-4" /></button>
      </div>
    </div>
  );
}
