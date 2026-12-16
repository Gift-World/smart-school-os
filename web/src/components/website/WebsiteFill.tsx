import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Globe, MagnifyingGlass, UsersThree } from '@phosphor-icons/react';
import { CheckCircle2, X } from '../icons';
import { Alert, Button, Field, Input, Skeleton } from '../ui';
import { api, ApiError, fieldError } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { tr, type Key } from '../../lib/i18n';
import { useTerms } from '../../lib/terms';
import { colourOf, shrinkLogo } from './images';
import type { Reading, Suggestion, WebsiteState } from './types';

/**
 * Paste the school's website, see what we found, tick what is right, save. Nothing is ticked for
 * the person and nothing is saved before they approve.
 *
 * In set-up (`mode="setup"`, the default) sections and subjects can be ticked too; they are handed to
 * `onApplied` for the set-up steps to use. In settings they are only listed.
 */
export function WebsiteFill({ initialUrl, onApplied, onSkip, mode = 'setup' }: { initialUrl?: string | null; onApplied: (applied: Record<string, unknown>) => void; onSkip?: () => void; mode?: 'setup' | 'settings' }) {
  const terms = useTerms();
  const [ready, setReady] = useState<boolean | null>(null);
  const [url, setUrl] = useState(initialUrl ?? '');
  const [step, setStep] = useState<'link' | 'reading' | 'pick' | 'done'>('link');
  const [reading, setReading] = useState<Reading | null>(null);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [dropped, setDropped] = useState<Record<string, number[]>>({});
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ count: number; skipped: { field: string; reason: string }[] } | null>(null);
  const typed = useRef(false);

  useEffect(() => {
    let on = true;
    api.get<WebsiteState>('/website').then(
      (s) => {
        if (!on) return;
        setReady(s.available);
        if (!initialUrl && !typed.current && s.website) setUrl(s.website);
      },
      (e) => {
        if (!on) return;
        setReady(true);
        setErr(e);
      },
    );
    return () => {
      on = false;
    };
  }, [initialUrl]);

  const read = async (e?: FormEvent) => {
    e?.preventDefault();
    setErr(null);
    setStep('reading');
    try {
      const r = await api.post<Reading>('/website/read', { url: url.trim() });
      const logo = r.suggestions.find((s) => s.field === 'logo');
      if (logo && !r.suggestions.some((s) => s.field === 'color')) {
        const color = await colourOf(logo.value.image);
        if (color) r.suggestions.splice(r.suggestions.indexOf(logo) + 1, 0, { field: 'color', label: 'School colour', value: color, from: logo.from, confidence: 'low' });
      }
      setReading(r);
      setTicked({});
      setDropped({});
      setStep('pick');
    } catch (x) {
      setErr(x);
      setStep('link');
    }
  };

  const usable = (s: Suggestion) => mode === 'setup' || !s.setup;
  const fresh = reading?.suggestions.filter((s) => !s.same && usable(s)) ?? [];
  const same = reading?.suggestions.filter((s) => s.same && usable(s)) ?? [];
  const alsoFound = mode === 'settings' ? reading?.suggestions.filter((s) => s.setup && !s.same) ?? [] : [];
  const valueOf = (s: Suggestion) => (Array.isArray(s.value) ? s.value.filter((_, i) => !dropped[s.field]?.includes(i)) : s.value);
  const chosen = fresh.filter((s) => ticked[s.field] && (!Array.isArray(s.value) || valueOf(s).length));

  const approve = async () => {
    if (!reading) return;
    setBusy(true);
    setErr(null);
    try {
      const items = await Promise.all(chosen.map(async (s) => ({ field: s.field, value: s.field === 'logo' ? { url: s.value.url, image: await shrinkLogo(s.value.image) } : valueOf(s) })));
      const r = await api.post<{ applied: Record<string, unknown>; skipped: { field: string; reason: string }[] }>('/website/apply', { url: reading.url, items });
      setSaved({ count: chosen.length - r.skipped.length, skipped: r.skipped });
      setStep('done');
      onApplied(r.applied);
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  };

  const skip = onSkip && <Button type="button" variant="ghost" className="!h-12 w-full sm:!h-11 sm:w-auto" onClick={onSkip}>Skip this</Button>;
  if (ready === null) return <div className="space-y-3"><Skeleton className="h-5 w-2/3" /><Skeleton className="h-11" /></div>;
  if (!ready)
    return (
      <div className="space-y-3">
        <Alert tone="brand">Reading a website is not switched on yet. You can type the details yourself.</Alert>
        {skip}
      </div>
    );

  if (step === 'reading') return <ReadingNow url={url} />;

  if (step === 'done')
    return (
      <div className="flex items-start gap-3 rounded-2xl bg-growth-soft p-4" role="status">
        <CheckCircle2 weight="fill" className="mt-0.5 h-5 w-5 shrink-0 text-growth" />
        <div className="min-w-0">
          <p className="body-4">{saved?.count ? `${saved.count} ${saved.count === 1 ? 'detail' : 'details'} saved from your website` : 'Your website link is saved'}</p>
          {saved?.skipped.map((s) => <p key={s.field} className="caption-5 mt-1 text-ink-soft">{s.reason}</p>)}
          {mode === 'settings' && <button type="button" onClick={() => { setStep('link'); setReading(null); }} className="mt-2 min-h-11 text-sm font-semibold text-brand hover:underline">Read it again</button>}
        </div>
      </div>
    );

  if (step === 'pick' && reading)
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="body-4">{fresh.length ? 'Tick what is right' : 'Nothing new on your website'}</p>
            <p className="caption-5 mt-0.5 text-ink-soft">{fresh.length ? 'We only save what you tick.' : 'Owlbrain already has what we found there.'}</p>
          </div>
          {fresh.length > 1 && (
            <Button type="button" variant="secondary" size="sm" className="!h-11" onClick={() => setTicked(chosen.length === fresh.length ? {} : Object.fromEntries(fresh.map((s) => [s.field, true])))}>
              {chosen.length === fresh.length ? 'Untick all' : 'Tick all'}
            </Button>
          )}
        </div>
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <ul className="divide-y divide-surface-line overflow-hidden rounded-2xl border border-surface-line bg-white">
          {fresh.map((s) => (
            <Row
              key={s.field}
              s={s}
              label={s.field === 'departments' ? terms.Divisions : s.field === 'subjects' ? terms.Subjects : s.label}
              on={!!ticked[s.field]}
              dropped={dropped[s.field] ?? []}
              error={fieldError(err, s.field)}
              onTick={(v) => setTicked((t) => ({ ...t, [s.field]: v }))}
              onDrop={(i) => setDropped((d) => ({ ...d, [s.field]: [...(d[s.field] ?? []), i] }))}
            />
          ))}
          {!fresh.length && <li className="body-6 p-4 text-ink-soft">You are up to date.</li>}
        </ul>

        {reading.staffNames > 0 && (
          <div className="flex gap-3 rounded-2xl bg-surface-sunken p-4">
            <UsersThree className="mt-0.5 h-5 w-5 shrink-0 text-brand" aria-hidden />
            <p className="body-6 text-ink-soft">
              We saw {reading.staffNames} staff {reading.staffNames === 1 ? 'name' : 'names'} and did not copy {reading.staffNames === 1 ? 'it' : 'them'}, because people should agree first.{' '}
              {mode === 'settings' ? <Link to="/app/staff" className="font-semibold text-brand hover:underline">Add your staff</Link> : 'You can add your staff in a later step.'}
            </p>
          </div>
        )}
        {reading.svgLogo && <p className="body-6 text-ink-soft">Your logo is a kind of file we cannot copy. Please add it from your phone or computer.</p>}
        {alsoFound.length > 0 && (
          <div className="rounded-2xl bg-surface-sunken p-4">
            <p className="body-4">Also on your website</p>
            {alsoFound.map((s) => <p key={s.field} className="body-6 mt-1 text-ink-soft">{s.field === 'subjects' ? terms.Subjects : s.label}: {asText(s)}</p>)}
            <Link to="/app/setup/academics" className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">Check {terms.classes} and {terms.subjects}</Link>
          </div>
        )}
        {same.length > 0 && <p className="caption-5 text-ink-soft">Already the same here: {same.map((s) => s.label.toLowerCase()).join(', ')}.</p>}

        <div className="sticky bottom-0 -mx-1 flex flex-col-reverse gap-2 bg-white/95 px-1 py-3 backdrop-blur sm:flex-row sm:items-center sm:justify-end">
          <Button type="button" variant="ghost" className="!h-12 sm:!h-11" onClick={() => { setErr(null); setStep('link'); }}>Back</Button>
          <Button type="button" className="!h-12 sm:!h-11" loading={busy} disabled={fresh.length > 0 && !chosen.length} onClick={() => void approve()}>
            {chosen.length ? `Save ${chosen.length} ${chosen.length === 1 ? 'detail' : 'details'}` : fresh.length ? 'Save what I tick' : 'Done'}
          </Button>
        </div>
      </div>
    );

  return (
    <form onSubmit={read} className="space-y-4" noValidate>
      {err instanceof Error && !fieldError(err, 'url') && <Alert tone="bad">{err.message}</Alert>}
      <Field label="Your school’s website" error={fieldError(err, 'url')} hint="We open its public pages and show you what we find. Nothing is saved until you approve.">
        <Input className="!h-12" type="url" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false} placeholder="www.yourschool.ac.ke" value={url} error={fieldError(err, 'url')} onChange={(e) => { typed.current = true; setUrl(e.target.value); }} />
      </Field>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button type="submit" className="!h-12 sm:!h-11" disabled={url.trim().length < 4 || (err instanceof ApiError && err.status === 403)}><MagnifyingGlass className="h-4 w-4" /> Read our website</Button>
        {skip}
      </div>
    </form>
  );
}

const STEPS = ['Opening your website', 'Reading the main pages', 'Looking for your logo and contacts', 'Almost done'];
function ReadingNow({ url }: { url: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((x) => Math.min(x + 1, STEPS.length - 1)), 3500);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="flex flex-col items-center rounded-2xl bg-surface-sunken px-6 py-10 text-center" role="status" aria-live="polite">
      <span className="rounded-2xl bg-white p-3 text-brand shadow-card"><Globe className="h-7 w-7 motion-safe:animate-pulse" aria-hidden /></span>
      <p className="title-3 mt-4 font-semibold">{STEPS[n]}</p>
      <p className="body-6 mt-1 max-w-full truncate text-ink-soft">{url.trim().replace(/^https?:\/\//, '')}</p>
      <div className="mt-5 flex gap-1.5" aria-hidden>{STEPS.map((s, i) => <span key={s} className={clsx('h-1.5 w-8 rounded-full transition-colors duration-500', i <= n ? 'bg-brand' : 'bg-navy/10')} />)}</div>
      <p className="caption-5 mt-4 text-ink-soft">This takes up to 20 seconds.</p>
    </div>
  );
}

function Row({ s, label, on, dropped, error, onTick, onDrop }: { s: Suggestion; label: string; on: boolean; dropped: number[]; error?: string; onTick: (v: boolean) => void; onDrop: (i: number) => void }) {
  const id = useId();
  const path = (() => {
    try {
      const p = new URL(s.from).pathname;
      return p === '/' ? 'home page' : p;
    } catch {
      return s.from;
    }
  })();
  const now = s.field === 'logo' ? null : s.current == null || Array.isArray(s.current) || typeof s.current === 'object' ? null : asText({ ...s, value: s.current });
  return (
    <li className={clsx('flex gap-3 p-4 transition-colors duration-200', on && 'bg-brand-soft')}>
      <input id={id} type="checkbox" checked={on} onChange={(e) => onTick(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 rounded border-surface-line accent-[rgb(var(--brand))]" />
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block cursor-pointer">
          <span className="caption-4 flex flex-wrap items-center gap-x-2 text-ink-soft">
            {label}
            {s.confidence === 'low' && <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-700">Please check</span>}
          </span>
          {s.field === 'logo' ? (
            <img src={s.value.image} alt="Logo found on your website" className="mt-2 h-16 max-w-[10rem] rounded-xl border border-surface-line bg-white object-contain p-1.5" />
          ) : s.field === 'color' ? (
            <span className="mt-1 flex items-center gap-2 text-sm font-medium"><span className="h-6 w-6 rounded-lg border border-surface-line" style={{ background: s.value }} aria-hidden /> {s.value}</span>
          ) : !Array.isArray(s.value) ? (
            <span className="mt-0.5 block whitespace-pre-line break-words text-sm font-medium text-ink">{asText(s)}</span>
          ) : null}
        </label>
        {Array.isArray(s.value) && (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {s.value.map((v, i) =>
              dropped.includes(i) ? null : (
                <li key={i} className="inline-flex max-w-full items-center rounded-full bg-navy/5 pl-3 text-xs font-medium text-ink">
                  <span className="min-w-0 truncate py-1.5">{itemText(s.field, v)}</span>
                  <button type="button" onClick={() => onDrop(i)} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-faint hover:text-bad" aria-label={`Leave out ${itemText(s.field, v)}`}><X className="h-3 w-3" /></button>
                </li>
              ),
            )}
          </ul>
        )}
        {now && <p className="caption-5 mt-1 break-words text-ink-soft">Now: {now.length > 120 ? `${now.slice(0, 120)}…` : now}</p>}
        {error ? <p className="caption-4 mt-1 text-bad">{error}</p> : <p className="caption-5 mt-1 truncate text-ink-faint">From {path}</p>}
      </div>
    </li>
  );
}

const CHOICES = ['day', 'boarding', 'both', 'mixed', 'boys', 'girls', 'public', 'private', 'faith', 'community'];
function itemText(field: string, v: any): string {
  if (field === 'sections') return tr(`site.s.${v}` as Key);
  if (field === 'events') return `${v.title}, ${fmtDate(v.startsOn)}${v.endsOn !== v.startsOn ? ` to ${fmtDate(v.endsOn)}` : ''} ${v.endsOn.slice(0, 4)}`;
  if (field === 'feeLinks') return v.title;
  return String(v);
}
function asText(s: Pick<Suggestion, 'field' | 'value'>): string {
  const v = s.value;
  if (Array.isArray(v)) return v.map((x) => itemText(s.field, x)).join(', ');
  if (s.field === 'socials') return Object.keys(v as object).map((k) => (k === 'x' ? 'X (Twitter)' : k[0].toUpperCase() + k.slice(1))).join(', ');
  if (['dayBoarding', 'learnerMix', 'ownership'].includes(s.field) && CHOICES.includes(v)) return tr(`site.${v}` as Key);
  return String(v);
}
