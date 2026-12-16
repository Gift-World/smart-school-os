import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { clsx } from 'clsx';
import { Backpack, Buildings, GraduationCap, Globe, Student, Wrench, Plant } from '@phosphor-icons/react';
import { ArrowRight, CheckCircle2 } from '../components/icons';
import { Alert, Button, Field, Input, PasswordInput, Select } from '../components/ui';
import { CodeEntry, type CodeSent } from '../components/CodeEntry';
import { Chips, SayBox, SectionPicker, shortLevels, type Change, type Choice } from '../components/setup/parts';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useLang, useT, type Key } from '../lib/i18n';
import { AuthLayout } from './public';

/**
 * Starting a school, one small question at a time: what it is, where it is, who you are, then the
 * code from your email. What is chosen here decides the classes, subjects, words and dashboards.
 */
interface Draft { sections: string[]; name: string; country: string; region: string; phone: string; website: string; dayBoarding: string | null; ownership: string | null; learnerMix: string | null; divisionWord: string | null }
interface Preview { type: string | null; levels: string[]; subjects: string[]; departments: string[]; periods: string[] }
interface Country { code: string; name: string; currency: string; regionLabel: string; regions?: string[]; phone: { example: string }; dataProtection: string }

const EMPTY: Draft = { sections: [], name: '', country: 'KE', region: '', phone: '', website: '', dayBoarding: null, ownership: null, learnerMix: null, divisionWord: null };
const KEEP = 'eduos.signup';
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** The everyday names for a school. Each one ticks its sections, which can then be changed. */
const KINDS: { key: string; icon: ReactNode; sections: string[] }[] = [
  { key: 'primary', icon: <Plant weight="fill" />, sections: ['pre_primary', 'primary'] },
  { key: 'comprehensive', icon: <Backpack weight="fill" />, sections: ['pre_primary', 'primary', 'junior'] },
  { key: 'high', icon: <Student weight="fill" />, sections: ['senior', 'forms'] },
  { key: 'whole', icon: <Buildings weight="fill" />, sections: ['pre_primary', 'primary', 'junior', 'senior', 'forms'] },
  { key: 'international', icon: <Globe weight="fill" />, sections: ['cambridge_early', 'cambridge_primary', 'cambridge_lower', 'cambridge_igcse'] },
  { key: 'tvet', icon: <Wrench weight="fill" />, sections: ['tvet'] },
  { key: 'university', icon: <GraduationCap weight="fill" />, sections: ['university'] },
];

function Steps({ at }: { at: number }) {
  const t = useT();
  return (
    <div className="mb-6 flex items-center gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={4} aria-valuenow={at} aria-label={t('reg.step', { n: at })}>
      {[1, 2, 3, 4].map((i) => <span key={i} className={clsx('h-1.5 flex-1 rounded-full transition-colors duration-500', i <= at ? 'bg-brand' : 'bg-navy/10')} />)}
    </div>
  );
}

export function Register() {
  const { refresh } = useAuth();
  const t = useT();
  const { lang } = useLang();
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [d, setD] = useState<Draft>(() => {
    try {
      return { ...EMPTY, ...JSON.parse(sessionStorage.getItem(KEEP) ?? '{}') };
    } catch {
      return EMPTY;
    }
  });
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const [open, setOpen] = useState(!d.sections.length);
  const [picked, setPicked] = useState<string | null>(() => KINDS.find((k) => same(k.sections, d.sections))?.key ?? null);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [countries, setCountries] = useState<Country[]>([]);
  const [admin, setAdmin] = useState({ fullName: '', email: '', phone: '', password: '' });
  const [consent, setConsent] = useState(false);
  const [sent, setSent] = useState<CodeSent | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.get<{ choices: Choice[] }>('/auth/school-options').then((r) => setChoices(r.choices)).catch(() => setChoices([]));
    api.get<Country[]>('/auth/countries').then(setCountries).catch(() => setCountries([]));
  }, []);
  // A reload keeps what was chosen about the school. The password and email are never stored.
  useEffect(() => {
    try {
      sessionStorage.setItem(KEEP, JSON.stringify(d));
    } catch {
      /* storage unavailable */
    }
  }, [d]);
  useEffect(() => { top.current?.scrollIntoView({ block: 'start' }); }, [step]);

  const offered = useMemo(() => new Set(choices.map((c) => c.key)), [choices]);
  const kinds = KINDS.map((k) => ({ ...k, sections: choices.length ? k.sections.filter((s) => offered.has(s)) : k.sections }));
  const key = d.sections.join(',');
  useEffect(() => {
    if (!key) return setPreview(null);
    let stop = false;
    api.get<Preview>(`/auth/school-preview?sections=${key}`).then((p) => !stop && setPreview(p)).catch(() => {});
    return () => { stop = true; };
  }, [key]);

  const country = countries.find((c) => c.code === d.country);
  const higher = ['tvet', 'college', 'university'].includes(d.sections[0]);
  const university = d.sections[0] === 'university';
  const fe = (n: string) => fieldError(error, n);
  const bad = (field: string, message: string) => setError(new ApiError(422, message, { [field]: [message] }));

  const fromWords = (changes: Change[]) =>
    changes.forEach((c) => {
      if (c.op === 'sections') set({ sections: c.value.filter((s) => offered.has(s)) });
      else if (c.op === 'name') set({ name: c.value });
      else if (c.op === 'county') set({ region: c.value });
      else if (c.op === 'dayBoarding' || c.op === 'ownership' || c.op === 'learnerMix') set({ [c.op]: c.value });
      else if (c.op === 'streams' || c.op === 'levels') {
        // Setup asks for these next; it starts from what was said here.
        try {
          const had = JSON.parse(sessionStorage.getItem(`${KEEP}.said`) ?? '[]');
          sessionStorage.setItem(`${KEEP}.said`, JSON.stringify([...had.filter((x: Change) => x.op !== c.op), c]));
        } catch {
          /* storage unavailable */
        }
      }
    });

  const sendCode = async () => {
    setSent(await api.post<CodeSent>('/auth/signup/send-code', { email: admin.email, language: lang }));
    setCodeError(null);
  };
  const next = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (step === 1) return d.sections.length ? setStep(2) : bad('sections', t('reg.pickKind'));
    if (step === 2) return d.name.trim().length < 3 ? bad('institution.name', t('reg.enterInstName')) : setStep(3);
    if (admin.fullName.trim().length < 3) return bad('admin.fullName', t('reg.enterFullName'));
    if (!/^\S+@\S+\.\S+$/.test(admin.email)) return bad('admin.email', t('reg.validEmail'));
    if (admin.password.length < 10) return bad('admin.password', t('reg.passwordHint'));
    if (!consent) return bad('consent', t('reg.authorisedLong'));
    setBusy(true);
    try {
      await sendCode();
      setStep(4);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const create = async (code: string) => {
    setBusy(true);
    setCodeError(null);
    try {
      const some = (v: string | null) => v || undefined;
      await api.post('/auth/register-institution', {
        institution: {
          name: d.name, country: d.country, sections: d.sections, region: some(d.region), phone: some(d.phone), website: some(d.website),
          dayBoarding: some(d.dayBoarding), ownership: some(d.ownership), learnerMix: some(higher ? null : d.learnerMix), divisionWord: some(university ? d.divisionWord : null),
        },
        admin: { ...admin, phone: admin.phone || undefined },
        consent,
        verification: { codeId: sent!.codeId, code },
      });
      try {
        sessionStorage.removeItem(KEEP);
      } catch {
        /* storage unavailable */
      }
      await refresh();
      navigate('/app/setup');
    } catch (err) {
      if (err instanceof ApiError && (err.status === 410 || err.status === 429 || fieldError(err, 'code'))) return setCodeError(err.message);
      setError(err);
      setStep(err instanceof ApiError && err.fields && Object.keys(err.fields).some((k) => k.startsWith('institution')) ? 2 : 3);
    } finally {
      setBusy(false);
    }
  };

  const opts = (...v: string[]) => v.map((value) => ({ value, label: t(`kind.${value}` as Key) }));
  const region = !country || country.regionLabel === 'County' ? t('reg.county') : country.regionLabel;
  const titles = [t('reg.title1'), t('reg.titleWhere'), t('reg.title2'), t('reg.title3')];
  const fieldless = error instanceof Error && !(error instanceof ApiError && error.fields && Object.keys(error.fields).length);

  return (
    <AuthLayout title={titles[step - 1]} subtitle={<>{t('reg.already')} <Link to="/login" className="font-medium text-brand hover:underline">{t('auth.signIn')}</Link></>}>
      <div ref={top} className="scroll-mt-40" />
      <Steps at={step} />
      {step === 4 && sent ? (
        <CodeEntry sent={sent} onComplete={create} onResend={sendCode} busy={busy} error={codeError} submitLabel={t('reg.createInstitution')}>
          <button type="button" className="text-sm font-medium text-ink-soft hover:text-ink" onClick={() => setStep(3)}>{t('reg.changeEmail')}</button>
        </CodeEntry>
      ) : (
        <form onSubmit={next} className="space-y-5" noValidate>
          {fieldless && <Alert tone="bad">{(error as Error).message}</Alert>}

          {step === 1 && (
            <>
              <div className="grid grid-cols-2 gap-2" role="group" aria-label={t('reg.title1')}>
                {(open ? kinds : kinds.filter((k) => k.key === (picked ?? 'whole'))).map((k) => {
                  const on = !open || same(k.sections, d.sections);
                  return (
                    <button key={k.key} type="button" aria-pressed={on} onClick={() => { if (!open) return setOpen(true); set({ sections: k.sections }); setPicked(k.key); setOpen(false); setError(null); }} className={clsx('flex min-h-[4.75rem] items-center gap-3 rounded-2xl border p-3 text-left transition duration-300 ease-out active:scale-[0.98]', on ? 'border-brand bg-brand-soft ring-2 ring-brand/20' : 'border-surface-line bg-white hover:border-brand/40', (k.key === 'university' || !open) && 'col-span-2 min-h-[3.75rem]')}>
                      <span className={clsx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition [&>svg]:h-5 [&>svg]:w-5', on ? 'bg-brand text-white' : 'bg-brand-soft text-brand')}>{k.icon}</span>
                      <span className="min-w-0"><span className="body-5 block font-semibold leading-tight">{t((!open && !same(k.sections, d.sections) ? 'reg.mine' : `reg.k.${k.key}`) as Key)}</span><span className="caption-5 mt-0.5 block leading-tight text-ink-soft">{!open ? shortLevels(preview?.levels ?? []) || t(`reg.kh.${k.key}` as Key) : t(`reg.kh.${k.key}` as Key)}</span></span>
                      {!open && <span className="caption-4 ml-auto shrink-0 text-brand">{t('reg.change')}</span>}
                    </button>
                  );
                })}
              </div>
              {fe('sections') && <p className="text-xs text-bad" role="alert">{fe('sections')}</p>}
              {open && <SayBox examples={[t('reg.say1'), t('reg.say2'), t('reg.say3')]} understand={async (text) => (await api.post<{ changes: Change[] }>('/auth/understand-school', { text })).changes} onApply={(changes) => { fromWords(changes); if (changes.some((c) => c.op === 'sections')) { setPicked(null); setOpen(false); } }} />}
              {!open && d.sections.length > 0 && choices.length > 0 && (
                <div className="animate-fade space-y-5">
                  <div>{!higher && <p className="label">{t('reg.whichClasses')}</p>}<SectionPicker choices={choices} value={d.sections} onChange={(v) => set({ sections: v })} /></div>
                  {university ? (
                    <Chips label={t('reg.division')} value={d.divisionWord ?? 'school'} options={opts('school', 'faculty', 'department')} onChange={(v) => set({ divisionWord: v })} />
                  ) : (
                    <Chips label={t('reg.dayBoarding')} value={d.dayBoarding} options={opts('day', 'boarding', 'both')} onChange={(v) => set({ dayBoarding: v })} />
                  )}
                  <Chips label={t('reg.ownership')} value={d.ownership} options={opts('public', 'private', 'faith', 'community')} onChange={(v) => set({ ownership: v })} />
                  {!higher && <Chips label={t('reg.mix')} value={d.learnerMix} options={opts('mixed', 'girls', 'boys')} onChange={(v) => set({ learnerMix: v })} />}
                  {preview?.type && (
                    <p className="caption-5 flex items-start gap-2 rounded-xl bg-growth-soft px-3 py-2.5 text-navy" aria-live="polite">
                      <CheckCircle2 className="mt-px h-4 w-4 shrink-0 text-growth" />
                      <span>{t('reg.ready', { levels: shortLevels(preview.levels), s: preview.subjects.length, subjects: t(higher ? 'reg.units' : preview.type === 'combined' || preview.type === 'senior' || preview.type === 'secondary' || preview.type === 'international' ? 'reg.subjects' : 'reg.areas') })}</span>
                    </p>
                  )}
                </div>
              )}
              <Button type="submit" size="lg" className="w-full">{t('common.continue')} <ArrowRight className="h-4 w-4" /></Button>
            </>
          )}

          {step === 2 && (
            <>
              <Field label={t('reg.instName')} error={fe('institution.name')}>
                <Input value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={t('reg.instNamePh')} autoFocus autoComplete="organization" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={region} error={fe('institution.region')}>
                  {country?.regions || !country ? (
                    <Select value={d.region} onChange={(e) => set({ region: e.target.value })}>
                      <option value="">{t('reg.select', { x: region.toLowerCase() })}</option>
                      {(country?.regions ?? (d.region ? [d.region] : [])).map((r) => <option key={r} value={r}>{r}</option>)}
                    </Select>
                  ) : (
                    <Input value={d.region} onChange={(e) => set({ region: e.target.value })} />
                  )}
                </Field>
                <Field label={t('reg.country')} error={fe('institution.country')}>
                  <Select value={d.country} onChange={(e) => set({ country: e.target.value, region: '' })}>
                    {(countries.length ? countries : [{ code: 'KE', name: 'Kenya' }]).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label={t('reg.schoolPhone')} error={fe('institution.phone')}>
                <Input value={d.phone} onChange={(e) => set({ phone: e.target.value })} placeholder={country?.phone.example ?? '0712 345 678'} inputMode="tel" autoComplete="off" />
              </Field>
              <Field label={t('reg.website')} hint={t('reg.websiteHint')} error={fe('institution.website')}>
                <Input value={d.website} onChange={(e) => set({ website: e.target.value })} placeholder="www.yourschool.ac.ke" inputMode="url" autoCapitalize="none" autoComplete="off" />
              </Field>
            </>
          )}

          {step === 3 && (
            <>
              <Field label={t('reg.fullName')} error={fe('admin.fullName')}>
                <Input value={admin.fullName} onChange={(e) => setAdmin({ ...admin, fullName: e.target.value })} autoComplete="name" autoFocus />
              </Field>
              <Field label={t('reg.workEmail')} error={fe('admin.email') ?? fe('email')}>
                <Input type="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} autoComplete="email" />
              </Field>
              <Field label={t('reg.mobile')} error={fe('admin.phone')}>
                <Input value={admin.phone} onChange={(e) => setAdmin({ ...admin, phone: e.target.value })} placeholder={country?.phone.example ?? '0712 345 678'} inputMode="tel" autoComplete="tel" />
              </Field>
              <Field label={t('auth.password')} error={fe('admin.password')} hint={t('reg.passwordHint')}>
                <PasswordInput value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} autoComplete="new-password" />
              </Field>
              <label className="flex items-start gap-2.5 text-sm text-ink-soft">
                <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 rounded accent-[rgb(var(--brand))]" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>
                  {t('reg.consentA')} <Link to="/legal/terms" className="font-semibold text-brand">{t('reg.terms')}</Link> {t('reg.consentB', { law: country?.dataProtection ?? 'Data Protection Act, 2019', country: country ? ` (${country.name})` : '' })}
                </span>
              </label>
              {fe('consent') && <p className="text-xs text-bad" role="alert">{fe('consent')}</p>}
            </>
          )}

          {step > 1 && (
            <div className="flex gap-2">
              <Button type="button" variant="secondary" size="lg" className="shrink-0" onClick={() => { setError(null); setStep(step - 1); }}>{t('reg.back')}</Button>
              <Button type="submit" size="lg" className="min-w-0 flex-1" loading={busy}>{step === 3 ? t('reg.emailMeCode') : <>{t('common.continue')} <ArrowRight className="h-4 w-4" /></>}</Button>
            </div>
          )}
        </form>
      )}
    </AuthLayout>
  );
}
