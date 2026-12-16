import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Backpack, Bed, BookOpen, Briefcase, Bus, Chair, Drop, Flag, ForkKnife, GraduationCap, HandHeart, Hammer, Heart, MagnifyingGlass, Money, Package, ShieldCheck, Sneaker, TShirt, WhatsappLogo } from '@phosphor-icons/react';
import { Alert, Field, Input, Logo, Modal, Progress, Select } from '../ui';
import { LanguageSwitch } from '../LanguageSwitch';
import type { PublicSchool } from '../admissions/PublicShell';
import { api } from '../../lib/api';
import { fmtDate, fmtNum } from '../../lib/format';
import { useT, type Key, type Vars } from '../../lib/i18n';

/** Pieces shared by the public support and job pages and by the page schools use to manage them. */
export type T = (key: Key, vars?: Vars) => string;
export interface OpenSchool extends PublicSchool { region: string | null; demo: boolean }
export interface PublicNeed {
  id: string; scope: 'learner' | 'school'; kind: string; whoBand: string | null; whoGender: 'female' | 'male' | null; title: string; story: string; unit: string; needed: number; deadline: string | null; pledged: number; received: number;
  schoolName?: string; schoolType?: string; county?: string | null;
}
export interface PublicOffer { id: string; title: string; sponsorName: string; sponsorKind: string; whoCanGet: string; value: string; places: number | null; requirements: string[]; deadline: string | null; schoolName: string; county: string | null }
export interface PublicJob {
  id: string; title: string; isTeaching: boolean; subjects: string[]; employmentType: string; pay: string | null; startsOn: string | null; deadline: string | null; places: number; schoolName: string; county: string | null;
}

export const KINDS = ['fees', 'uniform', 'shoes', 'books', 'meals', 'sanitary_towels', 'transport', 'boarding', 'desks', 'water', 'building', 'equipment', 'other'] as const;
const ICON: Record<string, ReactNode> = {
  fees: <GraduationCap />, uniform: <TShirt />, shoes: <Sneaker />, books: <BookOpen />, meals: <ForkKnife />, sanitary_towels: <Heart />, transport: <Bus />, boarding: <Bed />, desks: <Chair />, water: <Drop />, building: <Hammer />,
  equipment: <Package />, other: <HandHeart />, bag: <Backpack />, money: <Money />, job: <Briefcase />, offer: <GraduationCap />,
};
export function KindIcon({ kind, size = 'md' }: { kind: string; size?: 'md' | 'lg' }) {
  return <span aria-hidden className={clsx('inline-flex shrink-0 items-center justify-center rounded-2xl bg-sky-soft text-brand', size === 'md' ? 'h-11 w-11 [&>svg]:h-5 [&>svg]:w-5' : 'h-14 w-14 [&>svg]:h-7 [&>svg]:w-7')}>{ICON[kind] ?? ICON.other}</span>;
}

/** "KSh 5,000" or "12 desks". */
export const amountText = (n: number, unit: string) => (unit === 'KES' ? `KSh ${fmtNum(n)}` : `${fmtNum(n)} ${unit}`);
export const longDay = (d: string) => fmtDate(d, { day: 'numeric', month: 'long', year: 'numeric' });
export const shortDay = (d: string) => fmtDate(d, { day: 'numeric', month: 'short' });

const ADULT = ['tvet', 'college', 'university'];
/** The safe words about a learner, in the reader's language. */
export function whoLine(t: T, n: { scope: string; whoBand: string | null; whoGender: string | null }, type?: string) {
  if (n.scope !== 'learner') return t('opp.forSchool');
  const adult = ADULT.includes(type ?? '');
  const key: Key = n.whoGender === 'female' ? (adult ? 'opp.who.woman' : 'opp.who.girl') : n.whoGender === 'male' ? (adult ? 'opp.who.man' : 'opp.who.boy') : 'opp.who.any';
  return t(key, { band: n.whoBand ?? '' }).replace(/, $/, '');
}

/** Received is solid, promised is lighter: the two are never mixed into one number. */
export function NeedProgress({ needed, pledged, received, unit, t, compact }: { needed: number; pledged: number; received: number; unit: string; t: T; compact?: boolean }) {
  const part = (n: number) => Math.min(100, (100 * n) / needed);
  const promised = Math.max(0, pledged - received);
  return (
    <div>
      {compact ? (
        <Progress value={part(received)} tone="ok" />
      ) : (
        <div className="flex h-3 w-full overflow-hidden rounded-full bg-navy/5" role="img" aria-label={`${t('opp.received')} ${amountText(received, unit)}. ${t('opp.pledged')} ${amountText(promised, unit)}. ${t('opp.needed')} ${amountText(needed, unit)}.`}>
          <span className="h-full bg-growth" style={{ width: `${part(received)}%` }} />
          <span className="h-full bg-growth/30" style={{ width: `${Math.min(100 - part(received), part(promised))}%` }} />
        </div>
      )}
      <dl className={clsx('grid gap-2', compact ? 'mt-2 grid-cols-2' : 'mt-3 grid-cols-3')}>
        {([['opp.needed', needed, ''], ['opp.received', received, 'bg-growth'], ...(compact ? [] : [['opp.pledged', promised, 'bg-growth/30']])] as [Key, number, string][]).map(([k, n, dot]) => (
          <div key={k} className="min-w-0">
            <dt className="caption-5 flex items-center gap-1.5 text-ink-soft">{dot && !compact && <span className={clsx('h-2 w-2 shrink-0 rounded-full', dot)} aria-hidden />}{t(k)}</dt>
            <dd className={clsx('break-words font-semibold', compact ? 'text-sm' : 'text-sm sm:text-base')}>{amountText(n, unit)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Header and footer for the lists that gather every school. */
export function OpenShell({ title, intro, action, children }: { title: string; intro: string; action?: ReactNode; children: ReactNode }) {
  const t = useT();
  return (
    <div className="min-h-screen bg-surface-sunken">
      <header className="bg-navy text-white">
        <div className="mx-auto max-w-5xl px-4 pb-20 pt-5">
          <div className="flex items-center justify-between gap-3">
            <Link to="/" aria-label="Owlbrain"><Logo dark /></Link>
            <nav className="flex gap-1 text-sm font-semibold">
              <Link to="/support" className="inline-flex min-h-11 items-center rounded-xl px-3 text-white/80 hover:bg-white/10 hover:text-white">{t('bell.topic.support')}</Link>
              <Link to="/jobs" className="inline-flex min-h-11 items-center rounded-xl px-3 text-white/80 hover:bg-white/10 hover:text-white">{t('bell.topic.jobs')}</Link>
            </nav>
          </div>
          <h1 className="heading-5 mt-8 text-white sm:heading-4">{title}</h1>
          <p className="body-3 mt-2 max-w-2xl text-white/80">{intro}</p>
          {action && <div className="mt-4">{action}</div>}
        </div>
      </header>
      <main id="main" className="mx-auto -mt-12 max-w-5xl px-4 pb-12">{children}</main>
      <footer className="flex justify-center pb-10"><LanguageSwitch /></footer>
    </div>
  );
}

/** Search, county and one more choice, in one quiet row that stacks on a phone. */
export function Filters({ q, onQ, county, onCounty, counties, children }: { q: string; onQ: (v: string) => void; county: string; onCounty: (v: string) => void; counties: string[]; children?: ReactNode }) {
  const t = useT();
  return (
    <div className="card grid grid-cols-2 gap-2 p-3 sm:flex">
      <div className="relative col-span-2 sm:flex-1">
        <MagnifyingGlass className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
        <Input value={q} onChange={(e) => onQ(e.target.value)} placeholder={t('opp.search')} aria-label={t('opp.search')} className="min-h-11 pl-9" />
      </div>
      <Select value={county} onChange={(e) => onCounty(e.target.value)} aria-label={t('opp.county')} className={clsx('min-h-11 sm:w-48', !children && 'col-span-2')}>
        <option value="">{t('opp.allCounties')}</option>
        {[...new Set([...counties, ...(county ? [county] : [])])].map((c) => <option key={c}>{c}</option>)}
      </Select>
      {children}
    </div>
  );
}

export function ShareButton({ text, t }: { text: string; t: T }) {
  return (
    <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-surface-line bg-white px-4 text-sm font-semibold text-ink hover:bg-surface-sunken">
      <WhatsappLogo className="h-5 w-5 text-growth" /> {t('opp.share')}
    </a>
  );
}
export const pageUrl = (path: string) => `${window.location.origin}${path}`;

/** The one safety line everybody must see, on both sides. */
export function PaySafely({ t, phone }: { t: T; phone: string | null }) {
  return (
    <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
      <ShieldCheck weight="fill" className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
      <p className="text-sm"><span className="font-semibold">{t('opp.safe.title')}.</span> {t('opp.safe.pay')}{phone && <> {t('opp.safe.call', { phone })}</>}</p>
    </div>
  );
}

export function DemoNote({ show, t }: { show?: boolean; t: T }) {
  return show ? <div className="mb-3 rounded-xl bg-white"><Alert tone="brand">{t('opp.demo')}</Alert></div> : null;
}

export function ReportLink({ kind, id, t }: { kind: 'need' | 'offer' | 'job'; id: string; t: T }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [err, setErr] = useState<Error | null>(null);
  const send = async () => {
    setState('busy');
    setErr(null);
    try {
      await api.post('/public/report', { kind, id, reason, detail });
      setState('done');
    } catch (e) {
      setErr(e as Error);
      setState('idle');
    }
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="mx-auto flex min-h-11 items-center gap-2 px-3 text-sm text-ink-soft underline-offset-4 hover:text-ink hover:underline"><Flag className="h-4 w-4" /> {t('opp.r.link')}</button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('opp.r.title')}>
        {state === 'done' ? (
          <Alert tone="ok">{t('opp.r.done')}</Alert>
        ) : (
          <div className="space-y-4">
            {err && <Alert tone="bad">{err.message}</Alert>}
            <div className="grid gap-2" role="radiogroup" aria-label={t('opp.r.title')}>
              {(['asks_money', 'names_child', 'not_true', 'other'] as const).map((r) => (
                <button key={r} type="button" role="radio" aria-checked={reason === r} onClick={() => setReason(r)} className={clsx('min-h-12 rounded-xl border px-4 py-2 text-left text-sm font-semibold', reason === r ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line bg-white')}>{t(`opp.r.${r}`)}</button>
              ))}
            </div>
            <Field label={t('opp.r.detail')}><textarea className="input min-h-[4.5rem] py-2" maxLength={500} value={detail} onChange={(e) => setDetail(e.target.value)} /></Field>
            <button type="button" disabled={!reason || state === 'busy'} onClick={send} className="min-h-12 w-full rounded-xl bg-navy px-4 text-sm font-semibold text-white disabled:opacity-50">{t('opp.r.send')}</button>
          </div>
        )}
      </Modal>
    </>
  );
}

/** Small label and value, used on the public cards. */
export const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div><dt className="caption-4 text-ink-soft">{label}</dt><dd className="body-5 mt-0.5 whitespace-pre-line break-words">{children}</dd></div>
);
export const Bad = ({ children }: { children?: ReactNode }) => (children ? <p className="caption-4 mt-1 text-bad">{children}</p> : null);
