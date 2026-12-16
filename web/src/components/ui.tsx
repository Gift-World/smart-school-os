import { createPortal } from 'react-dom';
import { faceUrl } from '../lib/face';
import { createContext, useCallback, useContext, useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, cloneElement, isValidElement, useId, Fragment } from 'react';
import { clsx } from 'clsx';
import { AlertTriangle, CheckCircle2, Loader2, X, Inbox, RefreshCw, Eye, EyeOff } from './icons';
import { initials } from '../lib/format';
import { tr } from '../lib/i18n';

/**
 * Owlbrain component kit. Tokens live in tailwind.config.js; named text styles
 * (heading-*, title-*, body-*, caption-*) in index.css. See docs/DESIGN-SYSTEM.md.
 */

// ───── Button
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'light';
export function Button({ variant = 'primary', size = 'md', loading, className, children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={clsx(
        'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold transition duration-300 ease-out active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60',
        size === 'sm' && 'h-8 px-3 text-xs',
        size === 'md' && 'h-10 px-4 text-sm',
        size === 'lg' && 'h-12 px-6 text-base',
        variant === 'primary' && 'bg-brand text-white shadow-sm hover:-translate-y-px hover:bg-brand/90 hover:shadow-lift',
        variant === 'secondary' && 'border border-surface-line bg-white text-ink shadow-sm hover:border-ink/20 hover:bg-surface-sunken',
        variant === 'ghost' && 'text-ink-soft hover:bg-navy/5 hover:text-ink',
        variant === 'danger' && 'bg-bad text-white hover:bg-bad/90',
        variant === 'light' && 'bg-white text-navy hover:-translate-y-px hover:bg-sky-soft',
        className,
      )}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

// ───── Form fields
export function Field({ label, error, hint, children, className }: { label: string; error?: string; hint?: string; children: ReactNode; className?: string }) {
  // The label and its box belong together: tapping the label focuses the box and screen readers say it.
  const made = useId();
  const only = isValidElement<{ id?: string }>(children) && children.type !== Fragment ? children : null;
  const id = only?.props.id ?? made;
  return (
    <div className={className}>
      <label className="label" htmlFor={only ? id : undefined}>{label}</label>
      {only ? cloneElement(only, { id }) : children}
      {error ? <p className="caption-4 mt-1 text-bad">{error}</p> : hint ? <p className="caption-5 mt-1 text-ink-faint">{hint}</p> : null}
    </div>
  );
}

export function Input({ error, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { error?: string }) {
  return <input {...rest} aria-invalid={!!error} className={clsx('input', error && 'input-error', className)} />;
}

/** Password box with an eye button to show or hide what was typed. */
export function PasswordInput({ className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { error?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input {...rest} type={show ? 'text' : 'password'} className={clsx('pr-11', className)} />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-ink-faint transition duration-300 ease-out hover:text-ink"
        aria-label={show ? tr('auth.hidePassword') : tr('auth.showPassword')}
        aria-pressed={show}
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export function Select({ error, className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { error?: string }) {
  return (
    <select {...rest} aria-invalid={!!error} className={clsx('input pr-8', error && 'input-error', className)}>
      {children}
    </select>
  );
}

export function Checkbox({ label, description, checked, onChange, disabled }: { label: string; description?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={clsx('flex cursor-pointer items-start gap-3 rounded-xl p-2 transition duration-300 ease-out hover:bg-surface-sunken', disabled && 'cursor-not-allowed opacity-60')}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-surface-line accent-[rgb(var(--brand))]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="body-5 block">{label}</span>
        {description && <span className="caption-5 block text-ink-soft">{description}</span>}
      </span>
    </label>
  );
}

/** Accessible on/off switch for consent-style settings. */
export function Toggle({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: ReactNode; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="body-4">{label}</p>
        {description && <div className="caption-5 mt-1 text-ink-soft">{description}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx('relative h-6 w-11 shrink-0 rounded-full transition duration-300 ease-out disabled:opacity-50', checked ? 'bg-growth' : 'bg-navy/15')}
      >
        <span className={clsx('absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-300 ease-out', checked && 'translate-x-5')} />
      </button>
    </div>
  );
}

// ───── Layout primitives
export function Card({ className, children, title, action, subtitle }: { className?: string; children: ReactNode; title?: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <section className={clsx('card', className)}>
      {(title || action) && (
        <header className="flex items-start justify-between gap-3 border-b border-surface-line px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{title}</h2>
            {subtitle && <p className="caption-5 mt-1 text-ink-soft">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, description, actions, eyebrow }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="mb-6 flex animate-fade flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        {eyebrow && <p className="eyebrow mb-2 text-brand">{eyebrow}</p>}
        <h1 className="heading-5 sm:heading-4">{title}</h1>
        {description && <p className="body-6 mt-2 max-w-2xl text-ink-soft">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

const tones = {
  neutral: 'bg-navy/5 text-ink-soft',
  brand: 'bg-brand-soft text-brand',
  ok: 'bg-growth-soft text-growth',
  warn: 'bg-amber-50 text-amber-700',
  bad: 'bg-red-50 text-red-700',
};
export type Tone = keyof typeof tones;
export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold', tones[tone], className)}>{children}</span>;
}

export function Stat({ label, value, sub, tone, icon }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; icon?: ReactNode }) {
  return (
    <div className="card p-4 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
      <div className="flex items-center justify-between gap-2">
        <span className="body-5 text-ink-soft">{label}</span>
        {icon && <span className="rounded-lg bg-brand-soft p-2 text-brand [&>svg]:h-4 [&>svg]:w-4">{icon}</span>}
      </div>
      <div className={clsx('money mt-2 text-[clamp(1rem,4.3vw,1.375rem)] font-semibold tracking-tight sm:text-[clamp(1.375rem,2.2vw,1.875rem)]', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok')}>{value}</div>
      {sub && <div className="caption-5 mt-1 text-ink-soft">{sub}</div>}
    </div>
  );
}

export function Progress({ value, tone = 'brand' }: { value: number; tone?: 'brand' | 'ok' | 'warn' | 'bad' }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-navy/5" role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100}>
      <div className={clsx('h-full w-full origin-left rounded-full transition-transform duration-500 ease-out', { brand: 'bg-brand', ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad' }[tone])} style={{ transform: `scaleX(${v / 100})` }} />
    </div>
  );
}

/** A photo; without one, initials, or a drawn picture where `art` is set (staff profiles and chat). */
export function Avatar({ name, size = 32, className, src: photo, art }: { name: string; size?: number; className?: string; src?: string | null; art?: boolean }) {
  const src = photo || (art ? faceUrl(name) : null);
  if (src) return <img src={src} alt="" width={size} height={size} className={clsx('shrink-0 rounded-full object-cover', className)} style={{ width: size, height: size }} />;
  const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return (
    <span className={clsx('inline-flex shrink-0 items-center justify-center rounded-full font-semibold', className)} style={{ width: size, height: size, fontSize: size * 0.38, background: `hsl(${hue} 70% 94%)`, color: `hsl(${hue} 45% 32%)` }} aria-hidden>
      {initials(name)}
    </span>
  );
}

// ───── States
/** Loading placeholder shaped like a typical page: header, stat row, two panels. */
export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="space-y-4 py-2" role="status" aria-label={label}>
      <Skeleton className="h-8 w-64 max-w-full" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-64 lg:col-span-2" />
        <Skeleton className="h-64" />
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('animate-pulse rounded-xl bg-navy/5', className)} />;
}

export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-4 rounded-2xl bg-sky-soft p-3 text-brand [&>svg]:h-6 [&>svg]:w-6">{icon ?? <Inbox className="h-6 w-6" />}</div>
      <p className="title-3 font-semibold">{title}</p>
      {description && <p className="body-6 mt-1 max-w-sm text-ink-soft">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <div className="card flex flex-col items-center px-6 py-12 text-center">
      <AlertTriangle className="mb-2 h-6 w-6 text-bad" />
      <p className="title-4">{tr('common.couldNotLoad')}</p>
      <p className="body-6 mt-1 text-ink-soft">{error.message}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" className="mt-4" onClick={onRetry}>
          <RefreshCw className="h-4 w-4" /> {tr('common.tryAgain')}
        </Button>
      )}
    </div>
  );
}

export function Alert({ tone = 'warn', title, children }: { tone?: 'warn' | 'bad' | 'ok' | 'brand'; title?: string; children: ReactNode }) {
  return (
    <div className={clsx('rounded-xl border px-4 py-3 text-sm', { warn: 'border-amber-200 bg-amber-50 text-amber-900', bad: 'border-red-200 bg-red-50 text-red-900', ok: 'border-growth/20 bg-growth-soft text-navy', brand: 'border-brand/20 bg-brand-soft text-ink' }[tone])}>
      {title && <p className="font-semibold">{title}</p>}
      <div className={clsx(title && 'mt-1')}>{children}</div>
    </div>
  );
}

// ───── Modal / drawer
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  // Drawn on the page itself: inside an animated card it would be trapped under the phone's bottom menu.
  return createPortal(
    <div className="fixed inset-0 z-50 flex animate-fade items-end justify-center bg-navy/50 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={clsx('max-h-[92vh] max-h-[92dvh] w-full animate-rise overflow-y-auto rounded-t-3xl bg-white shadow-pop sm:rounded-3xl', wide ? 'sm:max-w-2xl' : 'sm:max-w-lg')} onMouseDown={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-surface-line bg-white px-5 py-4">
          <h2 className="title-2 font-semibold">{title}</h2>
          <button onClick={onClose} className="rounded-lg p-2 text-ink-faint transition duration-300 ease-out hover:bg-navy/5 hover:text-ink" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="modal-body p-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

// ───── Toasts
type Toast = { id: number; tone: 'ok' | 'bad'; text: string };
const ToastCtx = createContext<(text: string, tone?: 'ok' | 'bad') => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-20 left-1/2 z-[60] flex w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 flex-col gap-2 px-4 lg:bottom-6" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="pointer-events-auto flex animate-rise items-start gap-2 rounded-2xl bg-navy px-4 py-3 text-sm text-white shadow-pop">
            {t.tone === 'ok' ? <CheckCircle2 weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> : <AlertTriangle weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />}
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2">
      <input readOnly value={value} className="input font-mono text-xs" onFocus={(e) => e.target.select()} />
      <Button
        variant="secondary"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

// ───── Brand
/** The Owlbrain AI mark: an owl's face (wisdom) whose eyes glow green (the AI that notices). */
export const LOGO_BROW = 'M5.5 9.5 11 12.2 16 14.6 21 12.2 26.5 9.5';
export const LOGO_BEAK = 'M14.5 21h3L16 23.6z';
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="9" fill="#101B2D" />
      <path d={LOGO_BROW} fill="none" stroke="#60A5FA" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="11" cy="17.5" r="4.6" fill="none" stroke="#60A5FA" strokeWidth="2.4" />
      <circle cx="21" cy="17.5" r="4.6" fill="none" stroke="#60A5FA" strokeWidth="2.4" />
      <circle cx="11" cy="17.5" r="1.9" fill="#34D399" />
      <circle cx="21" cy="17.5" r="1.9" fill="#34D399" />
      <path d={LOGO_BEAK} fill="#E0F2FE" />
    </svg>
  );
}

export function Logo({ dark, className, compact }: { dark?: boolean; className?: string; compact?: boolean }) {
  return (
    <span className={clsx('inline-flex items-center gap-2', className)}>
      <LogoMark size={30} className={dark ? 'rounded-[9px] ring-1 ring-white/15' : undefined} />
      <span className={clsx('inline-flex items-baseline gap-1.5 text-lg font-bold tracking-tight', dark ? 'text-white' : 'text-navy')}>
        <span>
          Owl<span className={dark ? 'text-sky' : 'text-[#2563EB]'}>brain</span>
        </span>
        {!compact && (
          <span className={clsx('rounded-md px-1.5 py-px text-[10px] font-bold leading-4 tracking-wider', dark ? 'bg-white/10 text-emerald-300' : 'bg-emerald-50 text-emerald-700')}>AI</span>
        )}
      </span>
    </span>
  );
}

/** Fades and lifts children in once, when they scroll into view. */
export function Reveal({ children, className, delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') return setInView(true);
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [el]);
  return (
    <div ref={setEl} className={clsx('reveal', inView && 'is-in', className)} style={{ animationDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}
