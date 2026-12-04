import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { DeviceMobile, Desktop, Key, ShieldCheck as ShieldCheckFill, Printer, DownloadSimple, EnvelopeSimpleOpen, LockKey } from '@phosphor-icons/react';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useApi } from '../lib/hooks';
import { timeAgo } from '../lib/format';
import { Alert, Badge, Button, Card, CopyField, ErrorState, Field, Input, Logo, Modal, Skeleton, useToast } from '../components/ui';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, ShieldCheck } from '../components/icons';

// ───────────────────────── Shared bits
/** Calm single-column frame for the public account pages (phone first). */
function AccountShell({ title, subtitle, icon, children }: { title: string; subtitle?: ReactNode; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-surface-sunken px-4 py-6 sm:px-6">
      <Link to="/" aria-label="EduOS home" className="self-start rounded-xl">
        <Logo />
      </Link>
      <main id="main" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-10">
        <div className="card animate-rise p-6 sm:p-8">
          {icon && <div className="mb-5 inline-flex rounded-2xl bg-sky-soft p-3 text-brand [&>svg]:h-7 [&>svg]:w-7">{icon}</div>}
          <h1 className="heading-5">{title}</h1>
          {subtitle && <p className="body-6 mt-2 text-ink-soft">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </div>
        <p className="caption-5 mt-6 text-center text-ink-faint">
          <LockKey className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />
          EduOS never asks for your password by SMS, email or phone.
        </p>
      </main>
    </div>
  );
}

/** 0–4: length, letters + numbers, mixed case, a symbol, extra length. */
function strength(pw: string) {
  if (!pw) return 0;
  let s = 0;
  if (pw.length >= 10) s++;
  if (/[a-zA-Z]/.test(pw) && /\d/.test(pw)) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/[^a-zA-Z0-9]/.test(pw) || pw.length >= 16) s++;
  return pw.length < 10 ? Math.min(s, 1) : s;
}
const STRENGTH = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'];

function PasswordInput({ value, onChange, autoComplete, error, autoFocus, id }: { value: string; onChange: (v: string) => void; autoComplete: string; error?: string; autoFocus?: boolean; id?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input id={id} type={show ? 'text' : 'password'} autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)} error={error} autoFocus={autoFocus} className="pr-11" />
      <button type="button" onClick={() => setShow((v) => !v)} className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-ink-faint transition duration-300 ease-out hover:text-ink" aria-label={show ? 'Hide password' : 'Show password'}>
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

function StrengthMeter({ password }: { password: string }) {
  const s = strength(password);
  const rules = [
    { ok: password.length >= 10, t: 'At least 10 characters' },
    { ok: /[a-zA-Z]/.test(password), t: 'A letter' },
    { ok: /\d/.test(password), t: 'A number' },
  ];
  return (
    <div className="mt-2" aria-live="polite">
      <div className="flex gap-1" aria-hidden>
        {[1, 2, 3, 4].map((i) => (
          <span key={i} className={clsx('h-1.5 flex-1 rounded-full transition duration-300 ease-out', i <= s ? (s <= 1 ? 'bg-bad' : s === 2 ? 'bg-warn' : 'bg-growth') : 'bg-navy/10')} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={clsx('caption-4', password ? (s <= 1 ? 'text-bad' : s === 2 ? 'text-warn' : 'text-growth') : 'text-ink-faint')}>{password ? STRENGTH[s] : 'Choose a password'}</span>
        {rules.map((r) => (
          <span key={r.t} className={clsx('caption-5 inline-flex items-center gap-1', r.ok ? 'text-growth' : 'text-ink-faint')}>
            <CheckCircle2 weight={r.ok ? 'fill' : 'regular'} className="h-3.5 w-3.5" /> {r.t}
          </span>
        ))}
      </div>
    </div>
  );
}

const passwordProblem = (pw: string) => (pw.length < 10 ? 'Use at least 10 characters' : !/[a-zA-Z]/.test(pw) ? 'Include a letter' : !/\d/.test(pw) ? 'Include a number' : null);

// ───────────────────────── Forgot password
export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [done, setDone] = useState<{ message: string; devResetUrl?: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError(new Error('Enter the email address you use for EduOS.'));
    setBusy(true);
    setError(null);
    try {
      setDone(await api.post('/auth/password/forgot', { email: email.trim() }));
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <AccountShell title="Check your email" icon={<EnvelopeSimpleOpen weight="duotone" />} subtitle={<>If <strong className="font-semibold text-ink">{email.trim()}</strong> has an EduOS account, a link to choose a new password is on its way. It works once, for 30 minutes.</>}>
        <ul className="body-6 space-y-2 text-ink-soft">
          <li className="flex gap-2"><CheckCircle2 weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> If your account has a phone number, we sent the link by SMS too.</li>
          <li className="flex gap-2"><CheckCircle2 weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> Nothing after a few minutes? Check spam, or ask your school office to confirm your email.</li>
        </ul>
        {done.devResetUrl && (
          <div className="mt-5">
            <Alert tone="brand" title="Demo mode">
              Emails are not sent from the demo. <a className="font-semibold text-brand underline" href={new URL(done.devResetUrl).pathname}>Open the reset link</a>
            </Alert>
          </div>
        )}
        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setDone(null)}>Use a different email</Button>
          <Link to="/login" className="inline-flex h-10 items-center justify-center rounded-xl px-4 text-sm font-semibold text-brand hover:underline">Back to sign in</Link>
        </div>
      </AccountShell>
    );

  return (
    <AccountShell title="Forgot your password?" icon={<Key weight="duotone" />} subtitle="Enter the email you sign in with. We will send you a link to choose a new password.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && <Alert tone="bad">{error.message}</Alert>}
        <Field label="Email">
          <Input type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus placeholder="you@school.ac.ke" />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>Send reset link</Button>
      </form>
      <Link to="/login" className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-ink-soft hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> Back to sign in
      </Link>
    </AccountShell>
  );
}

// ───────────────────────── Reset password
export function ResetPasswordPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const { me, refresh } = useAuth();
  const [check, setCheck] = useState<{ state: 'loading' } | { state: 'ok'; email: string } | { state: 'gone'; message: string }>({ state: 'loading' });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    api
      .get<{ email: string }>(`/auth/password/reset/${encodeURIComponent(token)}`)
      .then((r) => setCheck({ state: 'ok', email: r.email }))
      .catch((e: Error) => setCheck({ state: 'gone', message: e.message }));
  }, [token]);

  const problem = passwordProblem(password);
  const mismatch = confirm.length > 0 && confirm !== password;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem) return setError(new ApiError(422, problem, { password: [problem] }));
    if (confirm !== password) return setError(new ApiError(422, 'The two passwords do not match', { confirm: ['Does not match'] }));
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/password/reset', { token, password });
      await refresh();
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (check.state === 'loading')
    return (
      <AccountShell title="Checking your link" icon={<Key weight="duotone" />}>
        <Skeleton className="h-10" />
        <Skeleton className="mt-3 h-10" />
      </AccountShell>
    );

  if (check.state === 'gone')
    return (
      <AccountShell title="This link has expired" icon={<Key weight="duotone" />} subtitle="Reset links work once, for 30 minutes. Ask for a fresh one: it only takes a moment.">
        <Button size="lg" className="w-full" onClick={() => navigate('/forgot-password')}>Send me a new link</Button>
        <Link to="/login" className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back to sign in</Link>
      </AccountShell>
    );

  if (done)
    return (
      <AccountShell title="Your password is changed" icon={<CheckCircle2 weight="duotone" className="text-growth" />} subtitle="Every other device signed in to your account has been signed out. Use your new password from now on.">
        {me?.user ? (
          <Button size="lg" className="w-full" onClick={() => navigate('/app')}>Continue to EduOS</Button>
        ) : (
          <Button size="lg" className="w-full" onClick={() => navigate('/login')}>Sign in</Button>
        )}
      </AccountShell>
    );

  const err = error as Error | null;
  return (
    <AccountShell title="Choose a new password" icon={<Key weight="duotone" />} subtitle={<>For <strong className="font-semibold text-ink">{check.email}</strong>. Pick something you do not use anywhere else.</>}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {err && !fieldError(err, 'password') && !fieldError(err, 'confirm') && <Alert tone="bad">{err.message}</Alert>}
        <div>
          <label className="label" htmlFor="new-password">New password</label>
          <PasswordInput id="new-password" value={password} onChange={setPassword} autoComplete="new-password" autoFocus error={fieldError(err, 'password')} />
          {fieldError(err, 'password') && <p className="caption-4 mt-1 text-bad">{fieldError(err, 'password')}</p>}
          <StrengthMeter password={password} />
        </div>
        <div>
          <label className="label" htmlFor="confirm-password">Type it again</label>
          <PasswordInput id="confirm-password" value={confirm} onChange={setConfirm} autoComplete="new-password" error={mismatch ? 'x' : undefined} />
          {mismatch && <p className="caption-4 mt-1 text-bad">The two passwords do not match yet</p>}
        </div>
        <Button type="submit" size="lg" className="w-full" loading={busy}>Save new password</Button>
      </form>
    </AccountShell>
  );
}

// ───────────────────────── Second step of sign-in (used by Login)
export function TwoFactorPrompt({ challenge, onDone, onCancel }: { challenge: string; onDone: (r: { usedBackupCode: boolean; backupCodesLeft: number | null }) => void | Promise<void>; onCancel: () => void }) {
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e?: FormEvent, value = code) => {
    e?.preventDefault();
    const v = value.trim();
    if (!backup && !/^\d{6}$/.test(v.replace(/\s/g, ''))) return setError(new Error('Enter the 6-digit code from your authenticator app.'));
    if (backup && v.replace(/[^a-z0-9]/gi, '').length !== 8) return setError(new Error('Backup codes look like k7m2-x9qp.'));
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ usedBackupCode: boolean; backupCodesLeft: number | null }>('/auth/2fa/verify', { challenge, code: v });
      await onDone(r);
    } catch (err) {
      setError(err as Error);
      setCode('');
      if (err instanceof ApiError && (err.status === 410 || err.status === 429)) setTimeout(onCancel, 2500);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="flex items-start gap-3 rounded-2xl bg-sky-soft p-4">
        <ShieldCheck weight="fill" className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
        <p className="body-6 text-ink">
          {backup ? 'Enter one of the backup codes you saved when you turned on two-step sign-in. Each code works once.' : 'Open your authenticator app and enter the 6-digit code for EduOS.'}
        </p>
      </div>
      {error && <Alert tone="bad">{error.message}</Alert>}
      {backup ? (
        <Field label="Backup code">
          <Input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="k7m2-x9qp" className="font-mono tracking-wider" autoFocus />
        </Field>
      ) : (
        <Field label="6-digit code">
          <Input
            value={code}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, '').slice(0, 6);
              setCode(v);
              if (v.length === 6 && !busy) void submit(undefined, v);
            }}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            placeholder="123456"
            className="text-center font-mono text-2xl tracking-[0.5em]"
            aria-label="6-digit code"
            autoFocus
          />
        </Field>
      )}
      <Button type="submit" size="lg" className="w-full" loading={busy}>Verify and sign in</Button>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="text-sm font-semibold text-brand hover:underline" onClick={() => { setBackup((b) => !b); setCode(''); setError(null); }}>
          {backup ? 'Use my authenticator app' : 'Use a backup code instead'}
        </button>
        <button type="button" className="text-sm font-medium text-ink-soft hover:text-ink" onClick={onCancel}>Start over</button>
      </div>
    </form>
  );
}

// ───────────────────────── Security panel (My profile)
interface SecurityInfo {
  email: string;
  hasPassword: boolean;
  passwordChangedAt: string | null;
  twoFactor: { enabled: boolean; enabledAt: string | null; backupCodesLeft: number; backupCodesTotal: number };
  recommendTwoFactor: boolean;
  sessionCount: number;
  demoMode: boolean;
}
interface SessionRow { id: string; device: string; browser: string; os: string; mobile: boolean; ip: string | null; institutionName: string | null; signedInAt: string; lastSeenAt: string; current: boolean }

export function SecurityPanel() {
  const { data, error, reload } = useApi<SecurityInfo>('/auth/security');
  const sessions = useApi<SessionRow[]>('/auth/sessions');
  const [modal, setModal] = useState<null | 'password' | 'enable' | 'disable' | 'codes'>(null);
  const refreshAll = () => {
    reload();
    sessions.reload();
  };

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data)
    return (
      <Card title="Sign-in and security">
        <div className="space-y-3 p-5"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
      </Card>
    );

  const tf = data.twoFactor;
  return (
    <section className="space-y-4" aria-labelledby="security-heading">
      <div>
        <h2 id="security-heading" className="title-1 font-semibold">Sign-in and security</h2>
        <p className="body-6 mt-1 text-ink-soft">Keep your account, and the records it can open, in safe hands.</p>
      </div>

      {data.recommendTwoFactor && (
        <div className="flex flex-col gap-4 rounded-2xl bg-navy p-5 text-white sm:flex-row sm:items-center">
          <span className="inline-flex shrink-0 self-start rounded-2xl bg-white/10 p-3 text-sky"><ShieldCheckFill weight="duotone" className="h-7 w-7" /></span>
          <div className="min-w-0 flex-1">
            <p className="title-2 font-semibold text-white">Add a second lock to your account</p>
            <p className="body-6 mt-1 text-white/75">Your role can see fees and every learner’s records. With two-step sign-in, a stolen password alone is not enough to get in. It takes two minutes.</p>
          </div>
          <Button variant="light" onClick={() => setModal('enable')} className="shrink-0">Turn it on</Button>
        </div>
      )}

      <Card>
        <ul className="divide-y divide-surface-line">
          <li className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center">
            <span className="inline-flex shrink-0 self-start rounded-xl bg-sky-soft p-2.5 text-brand"><Key className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="body-4 font-semibold">Password</p>
              <p className="caption-5 mt-0.5 text-ink-soft">{data.passwordChangedAt ? `Changed ${timeAgo(data.passwordChangedAt)}` : 'Use a long password you do not use anywhere else.'}</p>
            </div>
            <Button variant="secondary" onClick={() => setModal('password')}>Change password</Button>
          </li>
          <li className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center">
            <span className={clsx('inline-flex shrink-0 self-start rounded-xl p-2.5', tf.enabled ? 'bg-growth-soft text-growth' : 'bg-navy/5 text-ink-soft')}><ShieldCheck weight={tf.enabled ? 'fill' : 'regular'} className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="body-4 flex flex-wrap items-center gap-2 font-semibold">
                Two-step sign-in {tf.enabled ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}
              </p>
              <p className="caption-5 mt-0.5 text-ink-soft">
                {tf.enabled
                  ? `A code from your authenticator app is needed after your password. ${tf.backupCodesLeft} of ${tf.backupCodesTotal} backup codes left.`
                  : 'Ask for a code from an app like Google Authenticator or Microsoft Authenticator after your password.'}
              </p>
              {tf.enabled && tf.backupCodesLeft <= 2 && <p className="caption-4 mt-1 text-warn">Running low on backup codes: make a new set.</p>}
            </div>
            {tf.enabled ? (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setModal('codes')}>New backup codes</Button>
                <Button variant="ghost" onClick={() => setModal('disable')}>Turn off</Button>
              </div>
            ) : (
              <Button onClick={() => setModal('enable')}>Turn on</Button>
            )}
          </li>
        </ul>
      </Card>

      <SessionsCard sessions={sessions.data} loading={sessions.loading} error={sessions.error} reload={refreshAll} />

      <ChangePasswordModal open={modal === 'password'} onClose={() => setModal(null)} onDone={refreshAll} />
      <EnableTwoFactorModal open={modal === 'enable'} onClose={() => { setModal(null); reload(); }} email={data.email} />
      <DisableTwoFactorModal open={modal === 'disable'} onClose={() => setModal(null)} onDone={reload} />
      <NewBackupCodesModal open={modal === 'codes'} onClose={() => { setModal(null); reload(); }} />
    </section>
  );
}

function SessionsCard({ sessions, loading, error, reload }: { sessions: SessionRow[] | null; loading: boolean; error: Error | null; reload: () => void }) {
  const toast = useToast();
  const { refresh } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const others = sessions?.filter((s) => !s.current).length ?? 0;
  const revoke = async (s: SessionRow) => {
    setBusy(s.id);
    try {
      const r = await api.post<{ signedOutHere: boolean }>(`/auth/sessions/${s.id}/revoke`);
      if (r.signedOutHere) return refresh();
      toast(`Signed out of ${s.device}`);
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const revokeOthers = async () => {
    setBusy('all');
    try {
      const r = await api.post<{ signedOut: number }>('/auth/sessions/revoke-others');
      toast(r.signedOut ? `Signed out of ${r.signedOut} other device${r.signedOut === 1 ? '' : 's'}` : 'No other devices were signed in');
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card
      title="Where you’re signed in"
      subtitle="Don’t recognise a device? Sign it out, then change your password."
      action={others > 0 ? <Button variant="secondary" size="sm" loading={busy === 'all'} onClick={revokeOthers}>Sign out others</Button> : undefined}
    >
      {error ? (
        <div className="p-5"><Alert tone="bad">{error.message}</Alert></div>
      ) : !sessions && loading ? (
        <div className="space-y-3 p-5"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
      ) : (
        <ul className="divide-y divide-surface-line">
          {(sessions ?? []).map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-5 py-3.5">
              <span className={clsx('inline-flex shrink-0 rounded-xl p-2.5', s.current ? 'bg-growth-soft text-growth' : 'bg-navy/5 text-ink-soft')}>
                {s.mobile ? <DeviceMobile className="h-5 w-5" /> : <Desktop className="h-5 w-5" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="body-5 flex flex-wrap items-center gap-2 font-semibold">
                  <span className="truncate">{s.device}</span>
                  {s.current && <Badge tone="ok">This device</Badge>}
                </p>
                <p className="caption-5 truncate text-ink-soft">
                  {s.current ? 'Active now' : `Last active ${timeAgo(s.lastSeenAt)}`} · signed in {timeAgo(s.signedInAt)}
                  {s.institutionName ? ` · ${s.institutionName}` : ''}
                </p>
              </div>
              {!s.current && (
                <Button variant="ghost" size="sm" loading={busy === s.id} onClick={() => revoke(s)} aria-label={`Sign out ${s.device}`}>Sign out</Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ChangePasswordModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) { setCurrent(''); setNext(''); setError(null); }
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = passwordProblem(next);
    if (!current) return setError(new ApiError(422, 'Enter your current password', { currentPassword: ['Required'] }));
    if (p) return setError(new ApiError(422, p, { newPassword: [p] }));
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ otherSessionsSignedOut: number }>('/auth/password/change', { currentPassword: current, newPassword: next });
      toast(r.otherSessionsSignedOut ? `Password changed. ${r.otherSessionsSignedOut} other device${r.otherSessionsSignedOut === 1 ? ' was' : 's were'} signed out.` : 'Password changed');
      onDone();
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const err = error as Error | null;
  return (
    <Modal open={open} onClose={onClose} title="Change password">
      <form onSubmit={submit} className="space-y-4" noValidate>
        {err && !fieldError(err, 'currentPassword') && !fieldError(err, 'newPassword') && <Alert tone="bad">{err.message}</Alert>}
        <div>
          <label className="label" htmlFor="cur-pw">Current password</label>
          <PasswordInput id="cur-pw" value={current} onChange={setCurrent} autoComplete="current-password" autoFocus error={fieldError(err, 'currentPassword')} />
          {fieldError(err, 'currentPassword') && <p className="caption-4 mt-1 text-bad">{err?.message}</p>}
        </div>
        <div>
          <label className="label" htmlFor="new-pw">New password</label>
          <PasswordInput id="new-pw" value={next} onChange={setNext} autoComplete="new-password" error={fieldError(err, 'newPassword')} />
          {fieldError(err, 'newPassword') && <p className="caption-4 mt-1 text-bad">{fieldError(err, 'newPassword')}</p>}
          <StrengthMeter password={next} />
        </div>
        <p className="caption-5 text-ink-soft">Other devices signed in to your account will be signed out. This one stays signed in.</p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy}>Change password</Button>
        </div>
      </form>
    </Modal>
  );
}

function BackupCodes({ codes, email }: { codes: string[]; email: string }) {
  const text = `EduOS backup codes for ${email}\nEach code works once. Keep them somewhere safe.\n\n${codes.join('\n')}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'eduos-backup-codes.txt' });
    a.click();
    URL.revokeObjectURL(url);
  };
  const print = () => {
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w) return;
    w.document.write(`<pre style="font:16px/1.8 ui-monospace,monospace;padding:24px">${text.replace(/</g, '&lt;')}</pre>`);
    w.document.close();
    w.print();
  };
  return (
    <div>
      <ol className="grid grid-cols-2 gap-2 rounded-2xl bg-surface-sunken p-4 font-mono text-sm tabular-nums">
        {codes.map((c) => <li key={c} className="rounded-lg bg-white px-3 py-2 text-center ring-1 ring-surface-line">{c}</li>)}
      </ol>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={download}><DownloadSimple className="h-4 w-4" /> Download</Button>
        <Button type="button" variant="secondary" size="sm" onClick={print}><Printer className="h-4 w-4" /> Print</Button>
        <Button type="button" variant="secondary" size="sm" onClick={() => navigator.clipboard?.writeText(codes.join('\n'))}>Copy</Button>
      </div>
    </div>
  );
}

function EnableTwoFactorModal({ open, onClose, email }: { open: boolean; onClose: () => void; email: string }) {
  const toast = useToast();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [password, setPassword] = useState('');
  const [setup, setSetup] = useState<{ qr: string; manualKey: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const isPhone = useMemo(() => typeof navigator !== 'undefined' && /Android|iPhone|iPad/.test(navigator.userAgent), []);
  useEffect(() => {
    if (open) { setStep(1); setPassword(''); setSetup(null); setCode(''); setCodes([]); setSaved(false); setError(null); }
  }, [open]);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setSetup(await api.post('/auth/2fa/setup', { password }));
      setStep(2);
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) return setError(new Error('Enter the 6-digit code your app shows for EduOS.'));
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ backupCodes: string[] }>('/auth/2fa/enable', { code });
      setCodes(r.backupCodes);
      setStep(3);
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  };
  const finish = () => {
    toast('Two-step sign-in is on');
    onClose();
  };

  return (
    <Modal open={open} onClose={step === 3 && !saved ? () => setError(new Error('Save your backup codes first, then tick the box.')) : onClose} title="Turn on two-step sign-in">
      <ol className="mb-5 flex items-center gap-2" aria-label="Progress">
        {['Confirm it’s you', 'Connect your app', 'Save backup codes'].map((t, i) => (
          <li key={t} className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className={clsx('h-1.5 rounded-full transition duration-300 ease-out', i + 1 <= step ? 'bg-brand' : 'bg-navy/10')} />
            <span className={clsx('caption-5 truncate', i + 1 === step ? 'font-semibold text-ink' : 'text-ink-faint')}>{t}</span>
          </li>
        ))}
      </ol>
      {error && <div className="mb-4"><Alert tone="bad">{error.message}</Alert></div>}

      {step === 1 && (
        <form onSubmit={start} className="space-y-4" noValidate>
          <p className="body-6 text-ink-soft">You will need an authenticator app on your phone: Google Authenticator, Microsoft Authenticator, Authy or 1Password all work. First, confirm your password.</p>
          <div>
            <label className="label" htmlFor="tf-pw">Password</label>
            <PasswordInput id="tf-pw" value={password} onChange={setPassword} autoComplete="current-password" autoFocus />
          </div>
          <div className="flex justify-end"><Button type="submit" loading={busy} disabled={!password}>Continue</Button></div>
        </form>
      )}

      {step === 2 && setup && (
        <form onSubmit={confirm} className="space-y-5" noValidate>
          <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
            <img src={setup.qr} alt="QR code to add EduOS to your authenticator app" width={176} height={176} className="h-44 w-44 shrink-0 rounded-2xl ring-1 ring-surface-line" />
            <div className="min-w-0 space-y-2">
              <p className="body-5 font-semibold">Scan this with your authenticator app</p>
              <p className="caption-5 text-ink-soft">In the app, tap <strong>+</strong> then <strong>Scan a QR code</strong>. Can’t scan? Choose <strong>Enter a setup key</strong> and type this key:</p>
              <CopyField value={setup.manualKey} />
              {isPhone && <a href={setup.otpauthUrl} className="inline-block text-sm font-semibold text-brand hover:underline">On this phone? Open in your authenticator app</a>}
            </div>
          </div>
          <Field label="Enter the 6-digit code the app shows">
            <Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" className="text-center font-mono text-xl tracking-[0.4em]" autoFocus />
          </Field>
          <div className="flex justify-end"><Button type="submit" loading={busy} disabled={code.length !== 6}>Turn on</Button></div>
        </form>
      )}

      {step === 3 && (
        <div className="space-y-4">
          <Alert tone="ok" title="Two-step sign-in is on">From now on you will enter a code from your app after your password.</Alert>
          <p className="body-6 text-ink-soft">If you lose your phone, these backup codes are the only way back in. Each works once. <strong className="text-ink">We will not show them again.</strong></p>
          <BackupCodes codes={codes} email={email} />
          <label className="flex cursor-pointer items-start gap-3 rounded-xl p-2 hover:bg-surface-sunken">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[rgb(var(--brand))]" checked={saved} onChange={(e) => { setSaved(e.target.checked); setError(null); }} />
            <span className="body-5">I have saved my backup codes somewhere safe</span>
          </label>
          <div className="flex justify-end"><Button onClick={finish} disabled={!saved}>Done</Button></div>
        </div>
      )}
    </Modal>
  );
}

function DisableTwoFactorModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) { setPassword(''); setCode(''); setError(null); }
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/2fa/disable', { password, code });
      toast('Two-step sign-in is off');
      onDone();
      onClose();
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Turn off two-step sign-in">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Alert tone="warn">Without it, anyone with your password can sign in as you.</Alert>
        {error && <Alert tone="bad">{error.message}</Alert>}
        <div>
          <label className="label" htmlFor="off-pw">Password</label>
          <PasswordInput id="off-pw" value={password} onChange={setPassword} autoComplete="current-password" autoFocus />
        </div>
        <Field label="Code from your app, or a backup code">
          <Input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" placeholder="123456" className="font-mono tracking-wider" />
        </Field>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="ghost" onClick={onClose}>Keep it on</Button>
          <Button type="submit" variant="danger" loading={busy} disabled={!password || code.trim().length < 6}>Turn off</Button>
        </div>
      </form>
    </Modal>
  );
}

function NewBackupCodesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { me } = useAuth();
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) { setCode(''); setCodes(null); setError(null); }
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCodes((await api.post<{ backupCodes: string[] }>('/auth/2fa/backup-codes', { code })).backupCodes);
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="New backup codes">
      {codes ? (
        <div className="space-y-4">
          <p className="body-6 text-ink-soft">Your old backup codes no longer work. Save these new ones now: we will not show them again.</p>
          <BackupCodes codes={codes} email={me?.user?.email ?? ''} />
          <div className="flex justify-end"><Button onClick={onClose}>I’ve saved them</Button></div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <p className="body-6 text-ink-soft">This replaces all your backup codes. Enter a code from your authenticator app to continue.</p>
          {error && <Alert tone="bad">{error.message}</Alert>}
          <Field label="6-digit code">
            <Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" className="text-center font-mono text-xl tracking-[0.4em]" autoFocus />
          </Field>
          <div className="flex justify-end"><Button type="submit" loading={busy} disabled={code.length !== 6}>Make new codes</Button></div>
        </form>
      )}
    </Modal>
  );
}
