import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  CalendarCheck2, ArrowRight, CheckCircle2, QrCode, Smartphone, Users, AlertTriangle,
} from '../components/icons';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Button, Field, Input, PasswordInput, Select, Spinner, Logo } from '../components/ui';
import { DemoPicker } from '../components/DemoSwitcher';
import { TwoFactorPrompt } from './security';
import { CodeEntry, type CodeSent } from '../components/CodeEntry';
import { LandingPage } from '../components/landing/LandingPage';
import { TYPE_LABEL, firstNameOf, fmtTime } from '../lib/format';
import { useLang, useT } from '../lib/i18n';
import { LanguageSwitch } from '../components/LanguageSwitch';

function BrandLink({ dark }: { dark?: boolean }) {
  return (
    <Link to="/" aria-label="Owlbrain home" className="rounded-xl">
      <Logo dark={dark} />
    </Link>
  );
}

// ───── Auth layout: form on the left, calm navy panel with a live-feeling insight on the right
function AuthLayout({ title, subtitle, children, aside }: { title: string; subtitle?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[1fr_minmax(0,560px)]">
      <div className="flex flex-col px-4 py-6 sm:px-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <BrandLink />
          <LanguageSwitch />
        </div>
        <main id="main" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-10">
          <h1 className="heading-5 sm:heading-4 animate-rise [text-wrap:balance]">{title}</h1>
          {subtitle && <p className="body-6 mt-2 text-ink-soft">{subtitle}</p>}
          <div className="mt-8 animate-rise" style={{ animationDelay: '80ms' }}>{children}</div>
        </main>
      </div>
      <div className="hidden p-3 lg:block">
        <div className="flex h-full flex-col justify-end rounded-3xl bg-navy p-12 text-white">{aside ?? <AuthAside />}</div>
      </div>
    </div>
  );
}

function InsightPreview({ compact }: { compact?: boolean }) {
  const items = [
    { tone: 'bad', icon: <AlertTriangle weight="fill" />, t: '4 learners missed 6 of the last 10 days', d: 'Grade 6 East, Grade 8 Blue · call guardians today', who: 'Class teachers' },
    { tone: 'warn', icon: <CalendarCheck2 weight="fill" />, t: '2 registers not taken by 8:30', d: 'Grade 9 Blue, Grade 5 East', who: 'Deputy principal' },
    { tone: 'ok', icon: <Users weight="fill" />, t: '3 teachers free to cover Period 2', d: 'Mr Juma is away; cover suggested', who: 'Timetabling' },
  ];
  return (
    <div className="rounded-2xl bg-white/5 p-2 ring-1 ring-white/10">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="caption-3 text-sky">Today · 8:42 am</span>
        <span className="caption-4 rounded-full bg-growth/20 px-2 py-0.5 text-[#4ADE80]">Attendance 91.4%</span>
      </div>
      <ul className="space-y-1">
        {items.slice(0, compact ? 2 : 3).map((i, n) => (
          <li key={i.t} className="flex animate-rise gap-3 rounded-xl bg-white/5 p-3" style={{ animationDelay: `${200 + n * 120}ms` }}>
            <span className={clsx('mt-0.5 [&>svg]:h-5 [&>svg]:w-5', i.tone === 'bad' ? 'text-red-400' : i.tone === 'warn' ? 'text-amber-300' : 'text-[#4ADE80]')}>{i.icon}</span>
            <span className="min-w-0">
              <span className="body-5 block text-white">{i.t}</span>
              <span className="caption-5 block text-navy-400">{i.d}</span>
              <span className="caption-4 mt-1 inline-block rounded-full bg-white/10 px-2 py-0.5 text-white/80">Owner: {i.who}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AuthAside() {
  const t = useT();
  return (
    <>
      <p className="eyebrow text-sky">{t('auth.asideEyebrow')}</p>
      <p className="heading-5 mt-4 max-w-md text-white">{t('auth.asideHeadline')}</p>
      <div className="mt-8">
        <InsightPreview />
      </div>
      <p className="caption-5 mt-4 text-navy-400">{t('auth.asideNote')}</p>
    </>
  );
}

// ───── Landing (sections live in components/landing)
export function Landing() {
  return <LandingPage />;
}

// ───── Legal (summaries; formal documents require legal review before launch)
export function LegalPage() {
  const { doc } = useParams();
  const privacy = doc !== 'terms';
  return (
    <div className="min-h-screen bg-surface-sunken px-4 py-8">
      <div className="mx-auto max-w-2xl">
        <BrandLink />
        <main id="main" className="card mt-8 p-6 sm:p-8">
          <p className="eyebrow text-brand">{privacy ? 'Privacy' : 'Terms'}</p>
          <h1 className="heading-5 mt-2">{privacy ? 'How Owlbrain handles school data' : 'Using Owlbrain'}</h1>
          <Alert tone="warn" title="Draft summary">This page summarises how the product works today. The formal policy is being prepared with legal counsel and will replace it before general availability.</Alert>
          <div className="body-6 mt-6 space-y-4 text-ink-soft">
            {privacy ? (
              <>
                <p>Each school is the data controller for its learner, guardian and staff records under the Kenya Data Protection Act, 2019. Owlbrain processes that data on the school’s instructions.</p>
                <p>Schools are isolated from each other at the database level. Staff see only what their role permits, and sensitive actions are recorded in an audit log the school can read.</p>
                <p>Guardian consent is recorded per purpose (records, parent portal, SMS, photos and more) and kept as a history.</p>
                <p>Owlbrain Network sharing is off by default. When a school opts in, only its public profile and anonymised aggregates are used; learner level data never leaves the school.</p>
                <p>We never sell learner data.</p>
              </>
            ) : (
              <>
                <p>Schools register through an authorised administrator who accepts the data processing agreement on the school’s behalf.</p>
                <p>New schools start with a 30 day trial. Plans are billed per term once pricing is agreed during onboarding.</p>
                <p>Integrations such as M-Pesa and SMS are shown as planned until they are live and verified.</p>
              </>
            )}
          </div>
          <Link to="/" className="mt-8 inline-block"><Button variant="secondary">Back to Owlbrain</Button></Link>
        </main>
      </div>
    </div>
  );
}

// ───── Login
export function Login() {
  const { refresh, me } = useAuth();
  const t = useT();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [params] = useSearchParams();

  useEffect(() => {
    // In demo mode the sign-in page is the person picker, so stay here even when signed in.
    if (me?.user && !me.demoMode) navigate(params.get('next') || (me.institution ? '/app' : me.user.isPlatformAdmin ? '/platform' : '/app'), { replace: true });
  }, [me, navigate, params]);

  // Read the boxes themselves: browser autofill can fill them without telling React.
  const creds = useRef({ email: '', password: '' });
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const typedEmail = ((form.querySelector('input[type="email"]') as HTMLInputElement | null)?.value || email).trim();
    const typedPassword = (form.querySelector('input[autocomplete="current-password"]') as HTMLInputElement | null)?.value || password;
    if (typedEmail !== email) setEmail(typedEmail);
    if (typedPassword !== password) setPassword(typedPassword);
    if (!/^\S+@\S+\.\S+$/.test(typedEmail)) return setError(new Error(t('auth.enterEmail')));
    if (!typedPassword) return setError(new Error(t('auth.enterPassword')));
    creds.current = { email: typedEmail, password: typedPassword };
    setBusy(true);
    setError(null);
    try {
      await signIn();
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  };
  const signIn = async () => {
    const { email: em, password: pw } = creds.current;
    const r = await api.post<{ twoFactorRequired?: boolean; verifyDevice?: boolean; challenge?: string } & Partial<CodeSent>>('/auth/login', { email: em, password: pw });
    if (r?.twoFactorRequired && r.challenge) return setChallenge(r.challenge);
    if (r?.verifyDevice && r.challenge) return setDevice({ ...r, sentTo: r.sentTo ?? em });
    await refresh();
    // Signed in: go straight in, even if this browser was looking at the demo before.
    navigate(params.get('next') || '/app', { replace: true });
  };

  const [showPassword, setShowPassword] = useState(false);
  // Two-step sign-in: password accepted, now the code (see pages/security.tsx).
  const [challenge, setChallenge] = useState<string | null>(null);
  // First sign-in on this device: password accepted, now the emailed code.
  const [device, setDevice] = useState<CodeSent | null>(null);
  const [remember, setRemember] = useState(true);
  const [codeError, setCodeError] = useState<string | null>(null);
  const verifyDevice = async (code: string) => {
    setBusy(true);
    setCodeError(null);
    try {
      await api.post('/auth/device/verify', { challenge: device!.challenge, code, remember });
      await refresh();
      navigate(params.get('next') || '/app', { replace: true });
    } catch (err) {
      setCodeError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const passwordForm = device ? (
    <CodeEntry sent={device} onComplete={verifyDevice} onResend={signIn} busy={busy} error={codeError} submitLabel={t('auth.signIn')}>
      <label className="flex items-center gap-2.5 text-sm text-ink-soft">
        <input type="checkbox" className="h-4 w-4 rounded accent-[rgb(var(--brand))]" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        {t('auth.remember')}
      </label>
      <button type="button" className="text-sm font-medium text-ink-soft hover:text-ink" onClick={() => { setDevice(null); setPassword(''); setCodeError(null); }}>
        {t('auth.otherAccount')}
      </button>
    </CodeEntry>
  ) : challenge ? (
    <TwoFactorPrompt challenge={challenge} onDone={() => refresh()} onCancel={() => { setChallenge(null); setPassword(''); }} />
  ) : (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <Alert tone="bad">{error.message}</Alert>}
      <Field label={t('auth.email')}>
        <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus={!me?.demoMode} />
      </Field>
      <Field label={t('auth.password')}>
        <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      <div className="-mt-2 text-right">
        <Link to="/forgot-password" className="text-sm font-semibold text-brand hover:underline">{t('auth.forgot')}</Link>
      </div>
      <Button type="submit" size="lg" className="w-full" loading={busy}>{t('auth.signIn')}</Button>
    </form>
  );

  // Real schools sign in here; the demo schools stay one click away (and fenced off from real ones).
  const exploring = me?.demoMode && (showPassword || params.get('demo') === '1');
  if (exploring)
    return (
      <AuthLayout title={t('auth.exploreTitle')} subtitle={t('auth.exploreSub')}>
        <DemoPicker />
        <div className="mt-8 border-t border-surface-line pt-4">
          <button onClick={() => setShowPassword(false)} className="text-sm font-medium text-ink-soft hover:text-ink">{t('auth.backToSignIn')}</button>
        </div>
      </AuthLayout>
    );

  return (
    <AuthLayout
      title={device ? t('auth.checkEmail') : challenge ? t('auth.enterSigninCode') : t('auth.welcome')}
      subtitle={
        device ? t('auth.firstDevice')
        : challenge ? t('auth.twoStepOn')
        : <>{t('auth.newSchool')} <Link to="/register" className="font-semibold text-brand hover:underline">{t('auth.registerInstitution')}</Link></>
      }
    >
      {passwordForm}
      {me?.demoMode && !device && !challenge && (
        <div className="mt-8 rounded-2xl border border-surface-line bg-surface-sunken p-4">
          <p className="body-5 font-semibold text-ink">{t('auth.justLooking')}</p>
          <p className="caption-5 mt-1 text-ink-soft">{t('auth.justLookingSub')}</p>
          <Button variant="secondary" className="mt-3" onClick={() => setShowPassword(true)}>{t('auth.exploreDemo')} <ArrowRight className="h-4 w-4" /></Button>
        </div>
      )}
    </AuthLayout>
  );
}

// ───── Register institution (2 steps)
export function Register() {
  const { refresh } = useAuth();
  const t = useT();
  const { lang } = useLang();
  const navigate = useNavigate();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [sent, setSent] = useState<CodeSent | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [inst, setInst] = useState({ name: '', type: 'comprehensive', curriculum: 'CBE', country: 'KE', region: '', phone: '' });
  const [countries, setCountries] = useState<{ code: string; name: string; currency: string; regionLabel: string; regions?: string[]; phone: { example: string }; curricula: string[]; dataProtection: string }[]>([]);
  useEffect(() => {
    api.get<any[]>('/auth/countries').then(setCountries).catch(() => setCountries([]));
  }, []);
  const country = countries.find((c) => c.code === inst.country);
  const [admin, setAdmin] = useState({ fullName: '', email: '', phone: '', password: '' });
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const fe = (n: string) => fieldError(error, n);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (step === 1) {
      if (inst.name.trim().length < 3) return setError(new ApiError(422, t('reg.enterInstName'), { 'institution.name': [t('reg.enterInstName')] }));
      setError(null);
      return setStep(2);
    }
    // Step 2: check the details, then email a code to prove the address.
    if (admin.fullName.trim().length < 3) return setError(new ApiError(422, t('reg.enterFullName'), { 'admin.fullName': [t('reg.enterFullName')] }));
    if (!/^\S+@\S+\.\S+$/.test(admin.email)) return setError(new ApiError(422, t('reg.enterWorkEmail'), { 'admin.email': [t('reg.validEmail')] }));
    if (admin.password.length < 10) return setError(new ApiError(422, t('reg.longerPassword'), { 'admin.password': [t('reg.passwordHint')] }));
    if (!consent) return setError(new ApiError(422, t('reg.authorised'), { consent: [t('reg.authorisedLong')] }));
    setBusy(true);
    setError(null);
    try {
      await sendCode();
      setStep(3);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const sendCode = async () => {
    setSent(await api.post<CodeSent>('/auth/signup/send-code', { email: admin.email, language: lang }));
    setCodeError(null);
  };
  const create = async (code: string) => {
    setBusy(true);
    setCodeError(null);
    try {
      await api.post('/auth/register-institution', {
        institution: { ...inst, region: inst.region || undefined, phone: inst.phone || undefined, curriculum: ['tvet', 'college', 'university'].includes(inst.type) ? inst.curriculum || 'CBET' : inst.curriculum },
        admin: { ...admin, phone: admin.phone || undefined },
        consent,
        verification: { codeId: sent!.codeId, code },
      });
      await refresh();
      navigate('/app/setup/academics');
    } catch (err) {
      if (err instanceof ApiError && (err.status === 410 || err.status === 429 || fieldError(err, 'code'))) return setCodeError(err.message);
      setError(err);
      setStep(fieldError(err, 'institution') ? 1 : 2);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title={step === 1 ? t('auth.registerInstitution') : step === 2 ? t('reg.title2') : t('reg.title3')}
      subtitle={<>{t('reg.step', { n: step })} · {t('reg.already')} <Link to="/login" className="font-medium text-brand hover:underline">{t('auth.signIn')}</Link></>}
    >
      {step === 3 && sent ? (
        <CodeEntry sent={sent} onComplete={create} onResend={sendCode} busy={busy} error={codeError} submitLabel={t('reg.createInstitution')}>
          <button type="button" className="text-sm font-medium text-ink-soft hover:text-ink" onClick={() => setStep(2)}>{t('reg.changeEmail')}</button>
        </CodeEntry>
      ) : (
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error instanceof Error && !(error instanceof ApiError && error.fields && Object.keys(error.fields).length) && <Alert tone="bad">{error.message}</Alert>}
        {step === 1 ? (
          <>
            <Field label={t('reg.instName')} error={fe('institution.name')}>
              <Input value={inst.name} onChange={(e) => setInst({ ...inst, name: e.target.value })} placeholder={t('reg.instNamePh')} autoFocus />
            </Field>
            <Field label={t('reg.instType')} hint={t('reg.instTypeHint')}>
              <Select value={inst.type} onChange={(e) => setInst({ ...inst, type: e.target.value })}>
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('reg.country')} error={fe('institution.country')} hint={country ? t('reg.currencyHint', { c: country.currency }) : undefined}>
                <Select value={inst.country} onChange={(e) => setInst({ ...inst, country: e.target.value, region: '' })}>
                  {(countries.length ? countries : [{ code: 'KE', name: 'Kenya' }]).map((c) => (
                    <option key={c.code} value={c.code}>{c.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label={!country || country.regionLabel === 'County' ? t('reg.county') : country.regionLabel} error={fe('institution.region')}>
                {country?.regions ? (
                  <Select value={inst.region} onChange={(e) => setInst({ ...inst, region: e.target.value })}>
                    <option value="">{t('reg.select', { x: (country.regionLabel === 'County' ? t('reg.county') : country.regionLabel).toLowerCase() })}</option>
                    {country.regions.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </Select>
                ) : (
                  <Input value={inst.region} onChange={(e) => setInst({ ...inst, region: e.target.value })} />
                )}
              </Field>
            </div>
            <Field label={t('reg.schoolPhone')} error={fe('institution.phone')}>
              <Input value={inst.phone} onChange={(e) => setInst({ ...inst, phone: e.target.value })} placeholder={country?.phone.example ?? '0712 345 678'} inputMode="tel" />
            </Field>
            <Button type="submit" size="lg" className="w-full">{t('common.continue')} <ArrowRight className="h-4 w-4" /></Button>
          </>
        ) : (
          <>
            <Field label={t('reg.fullName')} error={fe('admin.fullName')}>
              <Input value={admin.fullName} onChange={(e) => setAdmin({ ...admin, fullName: e.target.value })} autoComplete="name" autoFocus />
            </Field>
            <Field label={t('reg.workEmail')} error={fe('admin.email') ?? fe('email')}>
              <Input type="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} autoComplete="email" />
            </Field>
            <Field label={t('reg.mobile')} error={fe('admin.phone')}>
              <Input value={admin.phone} onChange={(e) => setAdmin({ ...admin, phone: e.target.value })} placeholder={country?.phone.example ?? '0712 345 678'} inputMode="tel" />
            </Field>
            <Field label={t('auth.password')} error={fe('admin.password')} hint={t('reg.passwordHint')}>
              <PasswordInput value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} autoComplete="new-password" />
            </Field>
            <label className="flex items-start gap-2.5 text-sm text-ink-soft">
              <input type="checkbox" className="mt-0.5 h-4 w-4 rounded accent-[rgb(var(--brand))]" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>
                {t('reg.consentA')} <Link to="/legal/terms" className="font-semibold text-brand">{t('reg.terms')}</Link> {t('reg.consentB', { law: country?.dataProtection ?? 'Data Protection Act, 2019', country: country ? ` (${country.name})` : '' })}
              </span>
            </label>
            {fe('consent') && <p className="text-xs text-bad">{fe('consent')}</p>}
            <div className="flex gap-2">
              <Button type="button" variant="secondary" size="lg" className="shrink-0" onClick={() => setStep(1)}>{t('reg.back')}</Button>
              <Button type="submit" size="lg" className="min-w-0 flex-1" loading={busy}>{t('reg.emailMeCode')}</Button>
            </div>
          </>
        )}
      </form>
      )}
    </AuthLayout>
  );
}

// ───── Accept invitation
export function AcceptInvite() {
  const { token } = useParams();
  const { refresh } = useAuth();
  const t = useT();
  const { lang } = useLang();
  const navigate = useNavigate();
  const [inv, setInv] = useState<any>(null);
  const [loadErr, setLoadErr] = useState<Error | null>(null);
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<CodeSent | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);

  useEffect(() => {
    api.get<any>(`/auth/invitations/${token}`).then((i) => { setInv(i); setFullName(i?.fullName ?? ''); }).catch(setLoadErr);
  }, [token]);

  const accept = async (code?: string) => {
    setBusy(true);
    setError(null);
    setCodeError(null);
    try {
      await api.post(`/auth/invitations/${token}/accept`, {
        password,
        fullName: fullName.trim() || undefined,
        verification: code && sent?.codeId ? { codeId: sent.codeId, code } : undefined,
      });
      await refresh();
      navigate('/app');
    } catch (err) {
      if (code && err instanceof ApiError && !fieldError(err, 'password') && !fieldError(err, 'fullName')) setCodeError(err.message);
      else {
        setError(err);
        setSent(null);
      }
    } finally {
      setBusy(false);
    }
  };
  const sendCode = async () => {
    setSent(await api.post<CodeSent>(`/auth/invitations/${token}/send-code`, { language: lang }));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (inv.hasAccount) return accept();
    if (fullName.trim().length < 3) return setError(new ApiError(422, t('reg.enterFullName'), { fullName: [t('reg.enterFullName')] }));
    if (password.length < 10) return setError(new ApiError(422, t('reg.longerPassword'), { password: [t('reg.passwordHint')] }));
    setBusy(true);
    setError(null);
    try {
      await sendCode();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loadErr)
    return (
      <AuthLayout title={t('inv.unavailable')}>
        <Alert tone="bad">{loadErr.message}</Alert>
        <Link to="/login" className="mt-4 inline-block text-sm font-medium text-brand">{t('inv.goSignIn')}</Link>
      </AuthLayout>
    );
  if (!inv) return <Spinner />;
  return (
    <AuthLayout title={sent ? t('auth.checkEmail') : t('inv.join', { school: inv.institutionName })} subtitle={sent ? t('inv.oneLastStep') : t('inv.invitedAs', { role: inv.roleName })}>
      {sent ? (
        <CodeEntry sent={sent} onComplete={(code) => accept(code)} onResend={sendCode} busy={busy} error={codeError} submitLabel={t('inv.joinSchool')}>
          <button type="button" className="text-sm font-medium text-ink-soft hover:text-ink" onClick={() => setSent(null)}>{t('common.back')}</button>
        </CodeEntry>
      ) : (
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error instanceof Error && !(error instanceof ApiError && error.fields && Object.keys(error.fields).length) && <Alert tone="bad">{error.message}</Alert>}
        <Field label={t('auth.email')}>
          <Input value={inv.email} disabled />
        </Field>
        {!inv.hasAccount && (
          <Field label={t('reg.fullName')} error={fieldError(error, 'fullName')}>
            <Input value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" />
          </Field>
        )}
        <Field
          label={inv.hasAccount ? t('inv.existingPassword') : t('inv.choosePassword')}
          hint={inv.hasAccount ? t('inv.hasAccountHint') : t('reg.passwordHint')}
          error={fieldError(error, 'password')}
        >
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={inv.hasAccount ? 'current-password' : 'new-password'} autoFocus />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>{inv.hasAccount ? t('inv.accept') : t('reg.emailMeCode')}</Button>
        {!inv.hasAccount && <p className="caption-5 text-center text-ink-soft">{t('inv.passwordOnce')}</p>}
      </form>
      )}
    </AuthLayout>
  );
}

// ───── QR clock-in landing (opened by scanning the gate kiosk with a phone camera)
export function ClockPage() {
  const [params] = useSearchParams();
  const { me, loading } = useAuth();
  const navigate = useNavigate();
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useT();
  const token = params.get('t') ?? '';

  useEffect(() => {
    if (!loading && !me?.user) navigate(`/login?next=${encodeURIComponent(`/clock?t=${token}`)}`, { replace: true });
  }, [loading, me, navigate, token]);

  const act = async (action: 'in' | 'out') => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.post('/attendance/clock', { action, token }));
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
    }
  };

  if (loading || !me?.user) return <Spinner />;
  const msg: Record<string, string> = {
    clocked_in: t('clock.clockedIn'),
    clocked_out: t('clock.clockedOut'),
    already_clocked_in: t('clock.alreadyIn'),
    already_clocked_out: t('clock.alreadyOut'),
  };
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-surface-sunken p-4">
      <Logo />
      <div className="card w-full max-w-sm animate-rise p-6 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-soft text-brand">
          {result ? <CheckCircle2 className="h-6 w-6" /> : <QrCode className="h-6 w-6" />}
        </div>
        <p className="text-sm text-ink-soft">{me.institution?.name}</p>
        <h1 className="mt-1 text-xl font-semibold">{result ? msg[result.status] : t('clock.hello', { name: firstNameOf(me.user.fullName) })}</h1>
        {result?.late && <p className="mt-2 text-sm text-warn">{t('clock.late')}</p>}
        {result?.earlyDeparture && <p className="mt-2 text-sm text-warn">{t('clock.early')}</p>}
        {result?.clockInAt && <p className="mt-1 text-sm text-ink-soft">{t('clock.at', { time: fmtTime(result.clockInAt) })}</p>}
        {error && <div className="mt-4"><Alert tone="bad">{error.message}</Alert></div>}
        {!token && <div className="mt-4"><Alert>{t('clock.scanHint')}</Alert></div>}
        {!result && token && (
          <div className="mt-6 grid gap-2">
            <Button size="lg" loading={busy} onClick={() => act('in')}>{t('clock.clockIn')}</Button>
            <Button size="lg" variant="secondary" disabled={busy} onClick={() => act('out')}>{t('clock.clockOut')}</Button>
          </div>
        )}
        {result && <Link to="/app"><Button variant="secondary" className="mt-6 w-full">{t('clock.goDashboard')}</Button></Link>}
        <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-ink-faint"><Smartphone className="h-3.5 w-3.5" /> {t('clock.refresh')}</p>
      </div>
    </div>
  );
}
