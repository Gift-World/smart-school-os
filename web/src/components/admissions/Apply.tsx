import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Camera, Confetti, IdentificationCard, ListMagnifyingGlass, Scroll, Trash, UserFocus } from '@phosphor-icons/react';
import { ArrowLeft, ArrowRight, Check, Clock, Lock, Phone, Plus } from '../icons';
import { Alert, Checkbox, EmptyState, Field, Input, Select, Skeleton, Spinner } from '../ui';
import { useApi } from '../../lib/hooks';
import { api, ApiError, fieldError } from '../../lib/api';
import { fmtLongDate } from '../../lib/format';
import type { Key } from '../../lib/i18n';
import { PublicShell, SchoolButton, useSchoolT, type PublicSchool } from './PublicShell';
import { shrinkPhoto } from './photo';

/**
 * The public application form (/apply/:slug), made for a phone: three short steps, big buttons, and
 * everything typed is kept in this browser until it is sent, so a dropped connection costs nothing.
 */
interface Info {
  open: boolean;
  faster?: boolean;
  readsDocuments?: boolean;
  school: PublicSchool;
  intakeYear: number | null;
  levels?: { id: string; name: string; left: number | null }[];
  programmes?: string[];
  requiredDocuments?: string[];
  feeNote?: string | null;
  closesOn?: string | null;
  intro?: string | null;
  closedOn?: string | null;
}
interface Reading {
  firstName: string | null; otherNames: string | null; lastName: string | null; dateOfBirth: string | null; gender: 'female' | 'male' | null; previousSchool: string | null; previousLevel: string | null;
}
type Kind = 'birth_certificate' | 'report_card' | 'passport_photo';
const KINDS: { kind: Kind; icon: ReactNode; label: Key }[] = [
  { kind: 'birth_certificate', icon: <Scroll />, label: 'apply.doc.birth' },
  { kind: 'report_card', icon: <IdentificationCard />, label: 'apply.doc.report' },
  { kind: 'passport_photo', icon: <UserFocus />, label: 'apply.doc.photo' },
];
const RELATIONS = ['mother', 'father', 'guardian', 'grandparent', 'sponsor', 'other'] as const;

const token = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
const blank = () => ({
  levelId: '', programme: '', firstName: '', lastName: '', otherNames: '', gender: '' as '' | 'female' | 'male', dateOfBirth: '', previousSchool: '', previousLevel: '',
  guardian: { fullName: '', phone: '', email: '', relationship: 'mother' as string },
  note: '',
  sms: true,
  portal: false,
  agree: false,
  photoConsent: false,
});
type Form = ReturnType<typeof blank>;
interface Saved {
  form: Form;
  step: number;
  draft: string;
  photos: { id: string; kind: Kind }[];
  at: number;
}
const KEEP_MS = 2 * 86_400_000; // the server also deletes unsent photos after two days
const storeKey = (slug: string) => `owlbrain.apply.${slug}`;
function restore(slug: string): Saved | null {
  try {
    const s = JSON.parse(localStorage.getItem(storeKey(slug)) ?? 'null') as Saved | null;
    return s && Date.now() - s.at < KEEP_MS ? { ...s, form: { ...blank(), ...s.form } } : null;
  } catch {
    return null;
  }
}
const forget = (slug: string) => {
  try {
    localStorage.removeItem(storeKey(slug));
  } catch {
    /* private mode */
  }
};

export function ApplyPage() {
  const { slug = '' } = useParams();
  const { data, error, loading, reload } = useApi<Info>(`/public/admissions/${encodeURIComponent(slug)}`);
  const t = useSchoolT(data?.school.type);

  useEffect(() => {
    if (data?.school) document.title = `${data.school.name} · Owlbrain`;
  }, [data?.school]);

  if (loading && !data) return <PublicShell><div className="card space-y-3 p-5"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div></PublicShell>;
  if (error || !data)
    return (
      <PublicShell>
        <div className="card"><EmptyState icon={<Lock />} title={t('apply.cannotOpen')} description={error?.message} action={<button onClick={reload} className="min-h-11 rounded-xl border border-surface-line bg-white px-4 text-sm font-semibold">{t('common.tryAgain')}</button>} /></div>
      </PublicShell>
    );
  if (!data.open)
    return (
      <PublicShell school={data.school}>
        <div className="card p-6 text-center">
          <div className="mx-auto mb-4 inline-flex rounded-2xl bg-sky-soft p-3 text-brand"><Clock className="h-7 w-7" /></div>
          <h1 className="heading-6">{t('apply.closed')}</h1>
          <p className="body-6 mt-2 text-ink-soft">{data.closedOn ? t('apply.closedOn', { date: fmtLongDate(data.closedOn) }) : t('apply.closedBody', { school: data.school.name })}</p>
          <div className="mt-5 grid gap-2">
            {data.school.phone && <a href={`tel:${data.school.phone}`} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white" style={{ background: 'var(--school)' }}><Phone className="h-4 w-4" /> {t('apply.call')}</a>}
            <StatusLink slug={slug} t={t} />
          </div>
        </div>
      </PublicShell>
    );
  return <ApplyForm key={slug} slug={slug} info={data} t={t} refreshPlaces={reload} />;
}

function StatusLink({ slug, t, state, primary }: { slug: string; t: ReturnType<typeof useSchoolT>; state?: object; primary?: boolean }) {
  return (
    <Link to={`/apply/${slug}/status`} state={state} className={clsx('inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold', primary ? 'text-white' : 'border border-surface-line bg-white text-ink')} style={primary ? { background: 'var(--school)' } : undefined}>
      <ListMagnifyingGlass className="h-5 w-5" /> {t('apply.check')}
    </Link>
  );
}

function ApplyForm({ slug, info, t, refreshPlaces }: { slug: string; info: Info; t: ReturnType<typeof useSchoolT>; refreshPlaces: () => void }) {
  const saved = useRef(restore(slug));
  const [form, setForm] = useState<Form>(() => saved.current?.form ?? { ...blank(), levelId: info.levels!.length === 1 ? info.levels![0].id : '' });
  const [step, setStep] = useState(() => saved.current?.step ?? 1);
  const [draft, setDraft] = useState(() => saved.current?.draft ?? token());
  const [photos, setPhotos] = useState<{ id: string; kind: Kind; preview?: string }[]>(() => saved.current?.photos ?? []);
  const [welcomeBack, setWelcomeBack] = useState(() => !!saved.current?.form.firstName);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [filled, setFilled] = useState(false);
  const [website, setWebsite] = useState('');
  const [done, setDone] = useState<{ reference: string; learner: string; level: string; programme: string | null; intakeYear: number; confirmationSent: boolean; waitlisted: boolean } | null>(null);
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (done) return;
    try {
      const s: Saved = { form, step, draft, photos: photos.map(({ id, kind }) => ({ id, kind })), at: Date.now() };
      if (form.firstName || form.guardian.phone || photos.length) localStorage.setItem(storeKey(slug), JSON.stringify(s));
    } catch {
      /* private mode: the form still works, it is just not remembered */
    }
  }, [form, step, draft, photos, slug, done]);

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const setG = (patch: Partial<Form['guardian']>) => setForm((f) => ({ ...f, guardian: { ...f.guardian, ...patch } }));
  const fe = (n: string) => fieldError(err, n);
  const go = (n: number) => {
    setStep(n);
    requestAnimationFrame(() => top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const check = (n: number) => {
    const m: Record<string, string[]> = {};
    if (n === 1) {
      if (!form.levelId || !info.levels!.some((l) => l.id === form.levelId)) m.levelId = [t('apply.e.level')];
      if (info.programmes?.length && !form.programme) m.programme = [t('apply.e.choose')];
      if (form.firstName.trim().length < 2) m.firstName = [t('apply.e.first')];
      if (form.lastName.trim().length < 2) m.lastName = [t('apply.e.last')];
      if (!form.gender) m.gender = [t('apply.e.choose')];
    }
    if (n === 2) {
      if (form.guardian.fullName.trim().length < 3) m['guardian.fullName'] = [t('apply.e.name')];
      if (form.guardian.phone.replace(/\D/g, '').length < 9) m['guardian.phone'] = [t('apply.e.phone')];
    }
    if (n === 3 && !form.agree) m.consents = [t('apply.e.agree')];
    return m;
  };
  const showMissing = (m: Record<string, string[]>) => {
    setErr(new ApiError(422, t('apply.e.missing'), m));
    requestAnimationFrame(() => document.getElementById(Object.keys(m)[0])?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  };
  const next = () => {
    const m = check(step);
    if (Object.keys(m).length) return showMissing(m);
    setErr(null);
    go(step + 1);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (step < 3) return next();
    for (const n of [1, 2, 3]) {
      const m = check(n);
      if (Object.keys(m).length) {
        setStep(n);
        return showMissing(m);
      }
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<NonNullable<typeof done>>(`/public/admissions/${encodeURIComponent(slug)}/apply`, {
        levelId: form.levelId, programme: form.programme || undefined, firstName: form.firstName, lastName: form.lastName, otherNames: form.otherNames, gender: form.gender, dateOfBirth: form.dateOfBirth,
        previousSchool: form.previousSchool, previousLevel: form.previousLevel, guardian: form.guardian, note: form.note, website,
        consents: { core_records: form.agree, sms_notifications: form.sms, parent_portal: form.portal, photos: false },
        draft: photos.length ? draft : undefined,
      });
      forget(slug);
      setDone(r);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e2) {
      setErr(e2);
      // Jump to the step that holds the field the server did not like.
      const f = e2 instanceof ApiError ? Object.keys(e2.fields ?? {}) : [];
      if (f.some((k) => k.startsWith('guardian'))) setStep(2);
      else if (f.some((k) => ['levelId', 'programme', 'firstName', 'lastName', 'gender', 'dateOfBirth'].includes(k))) setStep(1);
      requestAnimationFrame(() => top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } finally {
      setBusy(false);
    }
  };

  const restart = (keepParent: boolean) => {
    forget(slug);
    setForm((f) => ({ ...blank(), levelId: info.levels!.length === 1 ? info.levels![0].id : '', ...(keepParent ? { guardian: f.guardian, sms: f.sms, portal: f.portal } : {}) }));
    setPhotos([]);
    setDraft(token());
    setStep(1);
    setErr(null);
    setFilled(false);
    setWelcomeBack(false);
    setDone(null);
    refreshPlaces();
    window.scrollTo({ top: 0 });
  };

  /** Only empty boxes are filled, and the parent is asked to check them. */
  const onReading = (r: Reading) => {
    setForm((f) => ({
      ...f,
      firstName: f.firstName || r.firstName || '',
      lastName: f.lastName || r.lastName || '',
      otherNames: f.otherNames || r.otherNames || '',
      gender: f.gender || r.gender || '',
      dateOfBirth: f.dateOfBirth || r.dateOfBirth || '',
      previousSchool: f.previousSchool || r.previousSchool || '',
      previousLevel: f.previousLevel || r.previousLevel || '',
    }));
    setFilled(true);
  };

  const color = info.school.primaryColor ?? '#2563eb';
  const choice = (on: boolean) => ({
    className: clsx('flex min-h-12 w-full flex-col items-center justify-center rounded-xl border px-3 py-2 text-center text-sm font-semibold transition duration-300 ease-out', on ? 'border-transparent text-white shadow-sm' : 'border-surface-line bg-white text-ink'),
    style: on ? { background: color } : undefined,
  });

  if (done)
    return (
      <PublicShell school={info.school}>
        <div className="card animate-rise p-6 text-center">
          <div className="mx-auto mb-4 inline-flex rounded-full bg-growth-soft p-4 text-growth"><Confetti weight="duotone" className="h-9 w-9" /></div>
          <h1 className="heading-5">{t(done.waitlisted ? 'apply.done.waitTitle' : 'apply.done.title')}</h1>
          <p className="body-6 mt-2 text-ink-soft">{t(done.waitlisted ? 'apply.done.waitBody' : 'apply.done.body', { school: info.school.name, name: done.learner, grade: done.programme ?? done.level, year: done.intakeYear })}</p>
          <div className="mt-5 rounded-2xl border border-dashed border-surface-line bg-surface-sunken p-4">
            <p className="caption-3 text-ink-soft">{t('apply.done.ref')}</p>
            <p className="mt-1 break-all font-mono text-2xl font-bold tracking-wide">{done.reference}</p>
            <CopyButton text={done.reference} t={t} />
          </div>
          <p className="body-6 mt-4 text-ink-soft">{t(done.confirmationSent ? 'apply.done.sms' : 'apply.done.noSms')}</p>
          <div className="mt-5 grid gap-2">
            <StatusLink slug={slug} t={t} primary state={{ reference: done.reference, phone: form.guardian.phone }} />
            <button onClick={() => restart(true)} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-surface-line bg-white px-4 text-sm font-semibold"><Plus className="h-4 w-4" /> {t('apply.done.another')}</button>
          </div>
        </div>
      </PublicShell>
    );

  const docs = (kinds: Kind[]) => (
    <Documents slug={slug} t={t} kinds={kinds} draft={draft} photos={photos} consent={form.photoConsent} reads={!!info.readsDocuments} school={info.school.name} onConsent={(v) => set({ photoConsent: v })} onPhotos={setPhotos} onReading={onReading} />
  );
  const STEPS: Key[] = ['apply.step.child', 'apply.step.parent', 'apply.step.send'];
  const picked = info.levels!.find((l) => l.id === form.levelId);

  return (
    <PublicShell
      school={info.school}
      title={t('apply.title', { year: info.intakeYear })}
      intro={step === 1 ? (info.intro ?? t('apply.intro')) : undefined}
      chips={step === 1 && info.closesOn ? <span className="rounded-full bg-white/15 px-3 py-1">{t('apply.closes', { date: fmtLongDate(info.closesOn) })}</span> : undefined}
    >
      <form onSubmit={submit} noValidate className="card p-4 sm:p-6">
        <div ref={top} className="scroll-mt-4">
          <p className="caption-3 text-ink-soft">{t('apply.stepOf', { n: step })}</p>
          <h2 className="heading-6 mt-0.5">{t(STEPS[step - 1])}</h2>
          <div className="mt-3 grid grid-cols-3 gap-1.5" aria-hidden>
            {STEPS.map((_, i) => <span key={i} className="h-1.5 rounded-full transition-colors duration-300" style={{ background: i < step ? color : 'rgb(16 27 45 / 0.1)' }} />)}
          </div>
        </div>

        <div className="mt-5 space-y-5">
          {welcomeBack && (
            <Alert tone="brand">
              {t('apply.back')}{' '}
              <button type="button" className="font-semibold underline" onClick={() => restart(false)}>{t('apply.startAgain')}</button>
            </Alert>
          )}
          {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}

          {step === 1 && (
            <>
              <div id="levelId">
                <span className="label">{t('apply.level')}</span>
                <div className="grid grid-cols-2 gap-2">
                  {info.levels!.map((l) => (
                    <button key={l.id} type="button" aria-pressed={form.levelId === l.id} onClick={() => set({ levelId: l.id })} {...choice(form.levelId === l.id)}>
                      {l.name}
                      {l.left != null && <span className={clsx('text-xs font-medium', form.levelId === l.id ? 'text-white/90' : l.left ? 'text-ink-soft' : 'text-warn')}>{l.left ? t('apply.left', { count: l.left }) : t('apply.full')}</span>}
                    </button>
                  ))}
                </div>
                {picked?.left === 0 && <p className="body-6 mt-2 text-ink-soft">{t('apply.fullNote', { grade: picked.name })}</p>}
                <Bad>{fe('levelId')}</Bad>
              </div>
              {!!info.programmes?.length && (
                <Field label={t('apply.programme')} error={fe('programme')}>
                  <Select id="programme" className="min-h-12" value={form.programme} onChange={(x) => set({ programme: x.target.value })} error={fe('programme')}>
                    <option value="">{t('apply.choose')}</option>
                    {info.programmes.map((p) => <option key={p}>{p}</option>)}
                  </Select>
                </Field>
              )}
              {info.readsDocuments && !filled && docs(['birth_certificate'])}
              {filled && <Alert tone="ok">{t('apply.filled')}</Alert>}
              <Field label={t('apply.first')} error={fe('firstName')}><Input id="firstName" className="min-h-12 text-base" value={form.firstName} onChange={(x) => set({ firstName: x.target.value })} autoComplete="off" autoCapitalize="words" error={fe('firstName')} /></Field>
              <Field label={t('apply.last')} error={fe('lastName')}><Input id="lastName" className="min-h-12 text-base" value={form.lastName} onChange={(x) => set({ lastName: x.target.value })} autoComplete="off" autoCapitalize="words" error={fe('lastName')} /></Field>
              <div id="gender">
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('apply.gender')}>
                  {(['female', 'male'] as const).map((g) => (
                    <button key={g} type="button" role="radio" aria-checked={form.gender === g} onClick={() => set({ gender: g })} {...choice(form.gender === g)}>{t(g === 'female' ? 'apply.girl' : 'apply.boy')}</button>
                  ))}
                </div>
                <Bad>{fe('gender')}</Bad>
              </div>
              <Field label={t('apply.dob')} error={fe('dateOfBirth')}><Input type="date" className="min-h-12 text-base" max={new Date().toISOString().slice(0, 10)} value={form.dateOfBirth} onChange={(x) => set({ dateOfBirth: x.target.value })} /></Field>
              <details className="rounded-xl border border-surface-line" open={!!(form.previousSchool || form.otherNames) || undefined}>
                <summary className="flex min-h-12 cursor-pointer items-center px-4 text-sm font-semibold">{t('apply.more')}</summary>
                <div className="space-y-4 p-4 pt-1">
                  <Field label={t('apply.other')}><Input className="min-h-12 text-base" value={form.otherNames} onChange={(x) => set({ otherNames: x.target.value })} /></Field>
                  <Field label={t('apply.prevSchool')}><Input className="min-h-12 text-base" value={form.previousSchool} onChange={(x) => set({ previousSchool: x.target.value })} /></Field>
                  <Field label={t('apply.prevLevel')}><Input className="min-h-12 text-base" value={form.previousLevel} onChange={(x) => set({ previousLevel: x.target.value })} /></Field>
                </div>
              </details>
            </>
          )}

          {step === 2 && (
            <>
              <Field label={t('apply.yourName')} error={fe('guardian.fullName')}><Input id="guardian.fullName" className="min-h-12 text-base" value={form.guardian.fullName} onChange={(x) => setG({ fullName: x.target.value })} autoComplete="name" error={fe('guardian.fullName')} /></Field>
              <Field label={t('apply.phone')} error={fe('guardian.phone')} hint={t('apply.phoneHint')}>
                <Input id="guardian.phone" className="min-h-12 text-base" type="tel" inputMode="tel" autoComplete="tel" placeholder="0712 345 678" value={form.guardian.phone} onChange={(x) => setG({ phone: x.target.value })} error={fe('guardian.phone')} />
              </Field>
              <div>
                <span className="label">{t('apply.youAre')}</span>
                <div className="grid grid-cols-2 gap-2">
                  {RELATIONS.map((r) => <button key={r} type="button" aria-pressed={form.guardian.relationship === r} onClick={() => setG({ relationship: r })} {...choice(form.guardian.relationship === r)}>{t(`apply.rel.${r}` as Key)}</button>)}
                </div>
              </div>
              <Field label={t('apply.email')} error={fe('guardian.email')}><Input id="guardian.email" className="min-h-12 text-base" type="email" inputMode="email" autoComplete="email" value={form.guardian.email} onChange={(x) => setG({ email: x.target.value })} error={fe('guardian.email')} /></Field>
            </>
          )}

          {step === 3 && (
            <>
              {info.faster ? (
                <div>
                  <span className="label">{t('apply.docs')}</span>
                  {docs(KINDS.map((k) => k.kind))}
                  {filled && <p className="body-6 mt-3 text-ink-soft">{t('apply.filled')} <button type="button" className="font-semibold underline" onClick={() => go(1)}>{t('apply.look')}</button></p>}
                </div>
              ) : (
                !!info.requiredDocuments?.length && <Alert tone="brand">{t('apply.bring', { list: info.requiredDocuments.join(', ') })}</Alert>
              )}
              {info.feeNote && <p className="body-6 text-ink-soft">{info.feeNote}</p>}
              <Field label={t('apply.note')}><textarea className="input min-h-[80px] text-base" value={form.note} maxLength={1000} onChange={(x) => set({ note: x.target.value })} /></Field>
              <div id="consents" className="space-y-1 rounded-xl border border-surface-line p-2">
                <Checkbox checked={form.agree} onChange={(v) => set({ agree: v })} label={t('apply.agree', { school: info.school.name })} description={t('apply.agreeHint')} />
                <Checkbox checked={form.sms} onChange={(v) => set({ sms: v })} label={t('apply.sms')} />
                <Checkbox checked={form.portal} onChange={(v) => set({ portal: v })} label={t('apply.portal')} />
              </div>
              <Bad>{fe('consents')}</Bad>
            </>
          )}
        </div>

        {/* Honeypot: hidden from people and screen readers. */}
        <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
          <label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(x) => setWebsite(x.target.value)} /></label>
        </div>

        <div className="mt-6 grid gap-2">
          <SchoolButton type="submit" busy={busy}>{busy ? t('apply.sending') : step < 3 ? <>{t('apply.next')} <ArrowRight className="h-4 w-4" /></> : t('apply.send')}</SchoolButton>
          {step > 1 && <button type="button" disabled={busy} onClick={() => { setErr(null); go(step - 1); }} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl text-sm font-semibold text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> {t('apply.prev')}</button>}
        </div>
        <p className="caption-5 mt-3 text-center text-ink-faint">{t('apply.kept')}</p>
      </form>
      {step === 1 && <div className="mt-4 grid"><StatusLink slug={slug} t={t} /></div>}
    </PublicShell>
  );
}

const Bad = ({ children }: { children?: string }) => (children ? <p className="caption-4 mt-1.5 text-bad">{children}</p> : null);

function CopyButton({ text, t }: { text: string; t: ReturnType<typeof useSchoolT> }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="mt-1 inline-flex min-h-11 items-center gap-1 px-4 text-sm font-semibold text-brand"
      onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})}
    >
      {copied ? <><Check className="h-4 w-4" /> {t('apply.copied')}</> : t('apply.copy')}
    </button>
  );
}

function Documents({ slug, t, kinds, draft, photos, consent, reads, school, onConsent, onPhotos, onReading }: {
  slug: string; t: ReturnType<typeof useSchoolT>; kinds: Kind[]; draft: string; photos: { id: string; kind: Kind; preview?: string }[]; consent: boolean; reads: boolean; school: string;
  onConsent: (v: boolean) => void; onPhotos: (fn: (p: { id: string; kind: Kind; preview?: string }[]) => { id: string; kind: Kind; preview?: string }[]) => void; onReading: (r: Reading) => void;
}) {
  const [busy, setBusy] = useState<Kind | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const base = `/public/admissions/${encodeURIComponent(slug)}/documents`;
  const add = async (kind: Kind, file: File | undefined) => {
    if (!file) return;
    setErr(null);
    setBusy(kind);
    try {
      const image = await shrinkPhoto(file).catch((e: Error) => {
        throw new Error(t(e.message === 'big' ? 'apply.photo.big' : 'apply.photo.bad'));
      });
      const r = await api.post<{ id: string; reading: Reading | null }>(base, { draft, kind, image, consent: true });
      onPhotos((p) => [...p.filter((x) => x.kind !== kind), { id: r.id, kind, preview: image }]);
      if (r.reading) onReading(r.reading);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const remove = async (id: string) => {
    setErr(null);
    try {
      await api.post(`${base}/${id}/remove`, { draft });
      onPhotos((p) => p.filter((x) => x.id !== id));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-surface-line p-2">
        <Checkbox checked={consent} onChange={onConsent} label={t('apply.photo.agree')} description={t(reads ? 'apply.photo.useRead' : 'apply.photo.use', { school })} />
      </div>
      {err && <Alert tone="bad">{err}</Alert>}
      <ul className="space-y-2">
        {KINDS.filter((k) => kinds.includes(k.kind)).map((k) => {
          const p = photos.find((x) => x.kind === k.kind);
          const working = busy === k.kind;
          return (
            <li key={k.kind} className="flex min-h-16 items-center gap-3 rounded-xl border border-surface-line bg-white p-2 pl-3">
              {p?.preview ? <img src={p.preview} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" /> : <span className={clsx('inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-lg [&>svg]:h-6 [&>svg]:w-6', p ? 'bg-growth-soft text-growth' : 'bg-surface-sunken text-ink-soft')}>{p ? <Check /> : k.icon}</span>}
              <span className="min-w-0 flex-1">
                <span className="body-5 block leading-snug">{t(k.label)}</span>
                {(p || working) && <span className={clsx('caption-4 block', p && !working ? 'text-growth' : 'text-ink-soft')}>{working ? t(reads && k.kind !== 'passport_photo' ? 'apply.photo.reading' : 'apply.photo.saving') : t('apply.photo.added')}</span>}
              </span>
              {working ? (
                <span className="px-3 [&>*]:!py-0"><Spinner /></span>
              ) : p ? (
                <button type="button" aria-label={t('apply.photo.remove')} onClick={() => remove(p.id)} className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-ink-soft hover:bg-surface-sunken hover:text-bad"><Trash className="h-5 w-5" /></button>
              ) : (
                <label className={clsx('relative inline-flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-surface-line px-3 text-sm font-semibold focus-within:ring-2 focus-within:ring-brand/60', (!consent || busy) && 'pointer-events-none opacity-50')}>
                  <Camera className="h-5 w-5" /> {t('apply.photo.add')}
                  <input type="file" accept="image/*" disabled={!consent || !!busy} aria-label={`${t('apply.photo.add')}: ${t(k.label)}`} className="absolute inset-0 cursor-pointer opacity-0" onChange={(e) => { void add(k.kind, e.target.files?.[0]); e.target.value = ''; }} />
                </label>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
