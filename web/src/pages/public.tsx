import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  CalendarCheck2, ArrowRight, CheckCircle2, QrCode, Smartphone, Users, AlertTriangle,
} from '../components/icons';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Button, Field, Input, Select, Spinner, Logo } from '../components/ui';
import { DemoPicker } from '../components/DemoSwitcher';
import { TwoFactorPrompt } from './security';
import { CodeEntry, type CodeSent } from '../components/CodeEntry';
import { LandingPage } from '../components/landing/LandingPage';
import { TYPE_LABEL, firstNameOf, fmtTime } from '../lib/format';

function BrandLink({ dark }: { dark?: boolean }) {
  return (
    <Link to="/" aria-label="EduOS home" className="rounded-xl">
      <Logo dark={dark} />
    </Link>
  );
}

// ───── Auth layout: form on the left, calm navy panel with a live-feeling insight on the right
function AuthLayout({ title, subtitle, children, aside }: { title: string; subtitle?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[1fr_minmax(0,560px)]">
      <div className="flex flex-col px-4 py-6 sm:px-10">
        <BrandLink />
        <main id="main" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-10">
          <h1 className="heading-5 sm:heading-4 animate-rise">{title}</h1>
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
  return (
    <>
      <p className="eyebrow text-sky">The intelligence behind better education</p>
      <p className="heading-5 mt-4 max-w-md text-white">Every morning, the three things your school should act on. With the evidence.</p>
      <div className="mt-8">
        <InsightPreview />
      </div>
      <p className="caption-5 mt-4 text-navy-400">Example from the Mwangaza demo school.</p>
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
          <h1 className="heading-5 mt-2">{privacy ? 'How EduOS handles school data' : 'Using EduOS'}</h1>
          <Alert tone="warn" title="Draft summary">This page summarises how the product works today. The formal policy is being prepared with legal counsel and will replace it before general availability.</Alert>
          <div className="body-6 mt-6 space-y-4 text-ink-soft">
            {privacy ? (
              <>
                <p>Each school is the data controller for its learner, guardian and staff records under the Kenya Data Protection Act, 2019. EduOS processes that data on the school’s instructions.</p>
                <p>Schools are isolated from each other at the database level. Staff see only what their role permits, and sensitive actions are recorded in an audit log the school can read.</p>
                <p>Guardian consent is recorded per purpose (records, parent portal, SMS, photos and more) and kept as a history.</p>
                <p>EduOS Network sharing is off by default. When a school opts in, only its public profile and anonymised aggregates are used; learner level data never leaves the school.</p>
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
          <Link to="/" className="mt-8 inline-block"><Button variant="secondary">Back to EduOS</Button></Link>
        </main>
      </div>
    </div>
  );
}

// ───── Login
export function Login() {
  const { refresh, me } = useAuth();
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

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError(new Error('Enter the email address you use for EduOS.'));
    if (!password) return setError(new Error('Enter your password.'));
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
    const r = await api.post<{ twoFactorRequired?: boolean; verifyDevice?: boolean; challenge?: string } & Partial<CodeSent>>('/auth/login', { email, password });
    if (r?.twoFactorRequired && r.challenge) return setChallenge(r.challenge);
    if (r?.verifyDevice && r.challenge) return setDevice({ ...r, sentTo: r.sentTo ?? email });
    await refresh();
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
    } catch (err) {
      setCodeError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const passwordForm = device ? (
    <CodeEntry sent={device} onComplete={verifyDevice} onResend={signIn} busy={busy} error={codeError} submitLabel="Sign in">
      <label className="flex items-center gap-2.5 text-sm text-ink-soft">
        <input type="checkbox" className="h-4 w-4 rounded accent-[rgb(var(--brand))]" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Remember this device. Untick on a shared or school computer.
      </label>
      <button type="button" className="text-sm font-medium text-ink-soft hover:text-ink" onClick={() => { setDevice(null); setPassword(''); setCodeError(null); }}>
        ← Use a different account
      </button>
    </CodeEntry>
  ) : challenge ? (
    <TwoFactorPrompt challenge={challenge} onDone={() => refresh()} onCancel={() => { setChallenge(null); setPassword(''); }} />
  ) : (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <Alert tone="bad">{error.message}</Alert>}
      <Field label="Email">
        <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus={!me?.demoMode} />
      </Field>
      <Field label="Password">
        <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      <div className="-mt-2 text-right">
        <Link to="/forgot-password" className="text-sm font-semibold text-brand hover:underline">Forgot password?</Link>
      </div>
      <Button type="submit" size="lg" className="w-full" loading={busy}>Sign in</Button>
    </form>
  );

  // Real schools sign in here; the demo schools stay one click away (and fenced off from real ones).
  const exploring = me?.demoMode && (showPassword || params.get('demo') === '1');
  if (exploring)
    return (
      <AuthLayout title="Explore the demo schools" subtitle="Pick a school and a person to see EduOS exactly as they do. Sample data only, no password needed.">
        <DemoPicker />
        <div className="mt-8 border-t border-surface-line pt-4">
          <button onClick={() => setShowPassword(false)} className="text-sm font-medium text-ink-soft hover:text-ink">← Back to sign in</button>
        </div>
      </AuthLayout>
    );

  return (
    <AuthLayout
      title={device ? 'Check your email' : challenge ? 'Enter your sign-in code' : 'Welcome back'}
      subtitle={
        device ? 'First sign-in on this device. Enter the code to confirm it’s you.'
        : challenge ? 'Two-step sign-in is on for this account.'
        : <>New school? <Link to="/register" className="font-semibold text-brand hover:underline">Register your institution</Link></>
      }
    >
      {passwordForm}
      {me?.demoMode && !device && !challenge && (
        <div className="mt-8 rounded-2xl border border-surface-line bg-surface-sunken p-4">
          <p className="body-5 font-semibold text-ink">Just looking around?</p>
          <p className="caption-5 mt-1 text-ink-soft">Open a demo school as a principal, teacher, parent, driver or any other role.</p>
          <Button variant="secondary" className="mt-3" onClick={() => setShowPassword(true)}>Explore the demo <ArrowRight className="h-4 w-4" /></Button>
        </div>
      )}
    </AuthLayout>
  );
}

// ───── Register institution (2 steps)
export function Register() {
  const { refresh } = useAuth();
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
      if (inst.name.trim().length < 3) return setError(new ApiError(422, 'Enter the institution name', { 'institution.name': ['Enter the institution name'] }));
      setError(null);
      return setStep(2);
    }
    // Step 2: check the details, then email a code to prove the address.
    if (admin.fullName.trim().length < 3) return setError(new ApiError(422, 'Enter your full name', { 'admin.fullName': ['Enter your full name'] }));
    if (!/^\S+@\S+\.\S+$/.test(admin.email)) return setError(new ApiError(422, 'Enter your work email', { 'admin.email': ['Enter a valid email address'] }));
    if (admin.password.length < 10) return setError(new ApiError(422, 'Choose a longer password', { 'admin.password': ['At least 10 characters, with letters and numbers.'] }));
    if (!consent) return setError(new ApiError(422, 'Please confirm you are authorised', { consent: ['Please confirm you are authorised to register this institution.'] }));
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
    setSent(await api.post<CodeSent>('/auth/signup/send-code', { email: admin.email }));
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
      title={step === 1 ? 'Register your institution' : step === 2 ? 'Create your administrator account' : 'Confirm your email'}
      subtitle={<>Step {step} of 3 · Already registered? <Link to="/login" className="font-medium text-brand hover:underline">Sign in</Link></>}
    >
      {step === 3 && sent ? (
        <CodeEntry sent={sent} onComplete={create} onResend={sendCode} busy={busy} error={codeError} submitLabel="Create institution">
          <button type="button" className="text-sm font-medium text-ink-soft hover:text-ink" onClick={() => setStep(2)}>← Change email</button>
        </CodeEntry>
      ) : (
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error instanceof Error && !(error instanceof ApiError && error.fields && Object.keys(error.fields).length) && <Alert tone="bad">{error.message}</Alert>}
        {step === 1 ? (
          <>
            <Field label="Institution name" error={fe('institution.name')}>
              <Input value={inst.name} onChange={(e) => setInst({ ...inst, name: e.target.value })} placeholder="e.g. Mwangaza Comprehensive School" autoFocus />
            </Field>
            <Field label="Institution type" hint="This sets up the right levels, learning areas and dashboards. You can edit everything later.">
              <Select value={inst.type} onChange={(e) => setInst({ ...inst, type: e.target.value })}>
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Country" error={fe('institution.country')} hint={country ? `Currency ${country.currency} · you can change regional settings later` : undefined}>
                <Select value={inst.country} onChange={(e) => setInst({ ...inst, country: e.target.value, region: '' })}>
                  {(countries.length ? countries : [{ code: 'KE', name: 'Kenya' }]).map((c) => (
                    <option key={c.code} value={c.code}>{c.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label={country?.regionLabel ?? 'County'} error={fe('institution.region')}>
                {country?.regions ? (
                  <Select value={inst.region} onChange={(e) => setInst({ ...inst, region: e.target.value })}>
                    <option value="">Select {country.regionLabel.toLowerCase()}</option>
                    {country.regions.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </Select>
                ) : (
                  <Input value={inst.region} onChange={(e) => setInst({ ...inst, region: e.target.value })} />
                )}
              </Field>
            </div>
            <Field label="School phone (optional)" error={fe('institution.phone')}>
              <Input value={inst.phone} onChange={(e) => setInst({ ...inst, phone: e.target.value })} placeholder={country?.phone.example ?? '0712 345 678'} inputMode="tel" />
            </Field>
            <Button type="submit" size="lg" className="w-full">Continue <ArrowRight className="h-4 w-4" /></Button>
          </>
        ) : (
          <>
            <Field label="Your full name" error={fe('admin.fullName')}>
              <Input value={admin.fullName} onChange={(e) => setAdmin({ ...admin, fullName: e.target.value })} autoComplete="name" autoFocus />
            </Field>
            <Field label="Work email" error={fe('admin.email') ?? fe('email')}>
              <Input type="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} autoComplete="email" />
            </Field>
            <Field label="Mobile number (optional)" error={fe('admin.phone')}>
              <Input value={admin.phone} onChange={(e) => setAdmin({ ...admin, phone: e.target.value })} placeholder={country?.phone.example ?? '0712 345 678'} inputMode="tel" />
            </Field>
            <Field label="Password" error={fe('admin.password')} hint="At least 10 characters, with letters and numbers.">
              <Input type="password" value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} autoComplete="new-password" />
            </Field>
            <label className="flex items-start gap-2.5 text-sm text-ink-soft">
              <input type="checkbox" className="mt-0.5 h-4 w-4 rounded accent-[rgb(var(--brand))]" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>
                I am authorised to register this institution and accept the <Link to="/legal/terms" className="font-semibold text-brand">terms</Link> and the data processing agreement. The institution is the data controller for learner and staff records under the {country?.dataProtection ?? 'Data Protection Act, 2019'}{country ? ` (${country.name})` : ''}.
              </span>
            </label>
            {fe('consent') && <p className="text-xs text-bad">{fe('consent')}</p>}
            <div className="flex gap-2">
              <Button type="button" variant="secondary" size="lg" onClick={() => setStep(1)}>Back</Button>
              <Button type="submit" size="lg" className="flex-1" loading={busy}>Email me a code</Button>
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
    setSent(await api.post<CodeSent>(`/auth/invitations/${token}/send-code`, {}));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (inv.hasAccount) return accept();
    if (fullName.trim().length < 3) return setError(new ApiError(422, 'Enter your full name', { fullName: ['Enter your full name'] }));
    if (password.length < 10) return setError(new ApiError(422, 'Choose a longer password', { password: ['At least 10 characters, with letters and numbers.'] }));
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
      <AuthLayout title="Invitation unavailable">
        <Alert tone="bad">{loadErr.message}</Alert>
        <Link to="/login" className="mt-4 inline-block text-sm font-medium text-brand">Go to sign in →</Link>
      </AuthLayout>
    );
  if (!inv) return <Spinner />;
  return (
    <AuthLayout title={sent ? 'Check your email' : `Join ${inv.institutionName}`} subtitle={sent ? 'One last step to confirm this email is yours.' : `You’ve been invited as ${inv.roleName}.`}>
      {sent ? (
        <CodeEntry sent={sent} onComplete={(code) => accept(code)} onResend={sendCode} busy={busy} error={codeError} submitLabel="Join school">
          <button type="button" className="text-sm font-medium text-ink-soft hover:text-ink" onClick={() => setSent(null)}>← Back</button>
        </CodeEntry>
      ) : (
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error instanceof Error && !(error instanceof ApiError && error.fields && Object.keys(error.fields).length) && <Alert tone="bad">{error.message}</Alert>}
        <Field label="Email">
          <Input value={inv.email} disabled />
        </Field>
        {!inv.hasAccount && (
          <Field label="Your full name" error={fieldError(error, 'fullName')}>
            <Input value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" />
          </Field>
        )}
        <Field
          label={inv.hasAccount ? 'Your existing password' : 'Choose a password'}
          hint={inv.hasAccount ? 'You already have an EduOS account; this adds the institution to it.' : 'At least 10 characters, with letters and numbers.'}
          error={fieldError(error, 'password')}
        >
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={inv.hasAccount ? 'current-password' : 'new-password'} autoFocus />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>{inv.hasAccount ? 'Accept invitation' : 'Email me a code'}</Button>
        {!inv.hasAccount && <p className="caption-5 text-center text-ink-soft">You set this password once. After that, a code is only needed when you sign in on a new device.</p>}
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
    clocked_in: 'You’re clocked in',
    clocked_out: 'You’re clocked out',
    already_clocked_in: 'You were already clocked in today',
    already_clocked_out: 'You were already clocked out today',
  };
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-surface-sunken p-4">
      <Logo />
      <div className="card w-full max-w-sm animate-rise p-6 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-soft text-brand">
          {result ? <CheckCircle2 className="h-6 w-6" /> : <QrCode className="h-6 w-6" />}
        </div>
        <p className="text-sm text-ink-soft">{me.institution?.name}</p>
        <h1 className="mt-1 text-xl font-semibold">{result ? msg[result.status] : `Hello, ${firstNameOf(me.user.fullName)}`}</h1>
        {result?.late && <p className="mt-2 text-sm text-warn">Recorded as a late arrival.</p>}
        {result?.earlyDeparture && <p className="mt-2 text-sm text-warn">Recorded as an early departure.</p>}
        {result?.clockInAt && <p className="mt-1 text-sm text-ink-soft">at {fmtTime(result.clockInAt)}</p>}
        {error && <div className="mt-4"><Alert tone="bad">{error.message}</Alert></div>}
        {!token && <div className="mt-4"><Alert>Scan the QR code shown on the screen at the gate to clock in.</Alert></div>}
        {!result && token && (
          <div className="mt-6 grid gap-2">
            <Button size="lg" loading={busy} onClick={() => act('in')}>Clock in</Button>
            <Button size="lg" variant="secondary" disabled={busy} onClick={() => act('out')}>Clock out</Button>
          </div>
        )}
        {result && <Link to="/app"><Button variant="secondary" className="mt-6 w-full">Go to my dashboard</Button></Link>}
        <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-ink-faint"><Smartphone className="h-3.5 w-3.5" /> Codes refresh every 30 seconds</p>
      </div>
    </div>
  );
}
