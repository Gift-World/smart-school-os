import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { Megaphone, ShieldCheck, Building2 } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, timeAgo, TYPE_LABEL, fmtNum } from '../lib/format';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, Stat, useToast } from '../components/ui';
import { ViewAsMenu } from '../components/DemoSwitcher';
import { Link } from 'react-router-dom';
import { LogoUpload } from '../components/website/LogoUpload';

// ═════════════ Settings: institution profile + attendance policy
export function SettingsPage({ section }: { section?: 'attendance' }) {
  const { can } = useAuth();
  const [tab, setTab] = useState<'profile' | 'attendance'>(section ?? (can('institution.manage') ? 'profile' : 'attendance'));
  return (
    <div className="max-w-3xl">
      <PageHeader title="Settings" />
      <div className="mb-6 inline-flex rounded-xl bg-navy/5 p-1 text-sm" role="tablist">
        {can('institution.manage') && <button role="tab" aria-selected={tab === 'profile'} onClick={() => setTab('profile')} className={clsx('rounded-lg px-4 py-2 font-semibold transition duration-300 ease-out', tab === 'profile' ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>Institution</button>}
        {can('attendance.policy.manage') && <button role="tab" aria-selected={tab === 'attendance'} onClick={() => setTab('attendance')} className={clsx('rounded-lg px-4 py-2 font-semibold transition duration-300 ease-out', tab === 'attendance' ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>Attendance</button>}
      </div>
      {tab === 'profile' ? <InstitutionSettings /> : <AttendanceSettings />}
    </div>
  );
}

function InstitutionSettings() {
  const { data, error, reload } = useApi<any>('/institution');
  const { refresh, me } = useAuth();
  const regionLabel = me?.country?.regionLabel ?? 'Region';
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (data) setF({ name: data.name, motto: data.motto ?? '', region: data.region ?? '', phone: data.phone ?? '', email: data.email ?? '', primaryColor: data.primaryColor, logoUrl: data.logoUrl ?? '', currency: data.currency, locale: data.locale, timezone: data.timezone }); }, [data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!f) return <Spinner />;
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api.patch('/institution', { ...f, phone: f.phone || undefined, logoUrl: undefined }); // the logo saves by itself
      toast('Institution updated'); await refresh(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Card title="Institution profile" subtitle={TYPE_LABEL[data.type]}>
      <div className="space-y-4 p-5">
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Name" error={fieldError(err, 'name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Motto"><Input value={f.motto} onChange={(e) => setF({ ...f, motto: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={regionLabel}>
            {me?.country?.regions ? (
              <Select value={f.region} onChange={(e) => setF({ ...f, region: e.target.value })}>
                <option value="">Select {regionLabel.toLowerCase()}</option>
                {me.country.regions.map((r) => <option key={r} value={r}>{r}</option>)}
              </Select>
            ) : (
              <Input value={f.region} onChange={(e) => setF({ ...f, region: e.target.value })} />
            )}
          </Field>
          <Field label="Phone" error={fieldError(err, 'phone')}><Input type="tel" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Email" error={fieldError(err, 'email')}><Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Brand colour" error={fieldError(err, 'primaryColor')} hint="Used for buttons and highlights across your school’s workspace">
            <div className="flex gap-2"><input type="color" value={f.primaryColor} onChange={(e) => setF({ ...f, primaryColor: e.target.value })} className="h-9 w-12 cursor-pointer rounded-lg border border-surface-line" aria-label="Pick colour" /><Input value={f.primaryColor} onChange={(e) => setF({ ...f, primaryColor: e.target.value })} /></div>
          </Field>
          <div><p className="label">Logo</p><LogoUpload value={f.logoUrl} name={f.name} onChange={(url) => setF((x: any) => ({ ...x, logoUrl: url ?? '' }))} /></div>
        </div>
        <Link to="/app/settings/website" className="flex min-h-12 items-center justify-between gap-3 rounded-2xl border border-surface-line p-4 transition duration-300 ease-out hover:bg-surface-sunken">
          <span><span className="body-4 block">Your website</span><span className="caption-5 mt-1 block text-ink-soft">Fill details from your website, add an Apply button to it, or use a free page.</span></span>
          <span aria-hidden className="text-ink-faint">→</span>
        </Link>
        <div className="rounded-2xl bg-surface-sunken p-4">
          <p className="body-4">Regional settings</p>
          <p className="caption-5 mt-1 text-ink-soft">Dates, lateness rules and phone formats follow these, not the server. Country: {me?.country?.name ?? data.country}.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <Field label="Currency" error={fieldError(err, 'currency')}><Input value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field>
            <Field label="Language and region" error={fieldError(err, 'locale')} hint="e.g. en-KE or sw-KE"><Input value={f.locale} onChange={(e) => setF({ ...f, locale: e.target.value })} /></Field>
            <Field label="Timezone" error={fieldError(err, 'timezone')}><Input value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></Field>
          </div>
        </div>
        <div className="flex justify-end"><Button loading={busy} onClick={save}>Save changes</Button></div>
      </div>
    </Card>
  );
}

function AttendanceSettings() {
  const { data, error, reload } = useApi<any>('/attendance/policy');
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (data) setF({ ...data, schoolStartsAt: data.schoolStartsAt.slice(0, 5), staffClockInBy: data.staffClockInBy.slice(0, 5), staffClockOutAfter: data.staffClockOutAfter.slice(0, 5) }); }, [data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!f) return <Spinner />;
  const toggleMethod = (m: string, on: boolean) => setF({ ...f, methods: on ? [...new Set([...f.methods, m])] : f.methods.filter((x: string) => x !== m) });
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const { configured: _c, ...body } = f;
      await api.put('/attendance/policy', body);
      toast('Attendance policy saved');
      reload();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-4">
      {!data.configured && <Alert tone="brand" title="Review your attendance rules">These defaults suit most Kenyan day schools. Adjust them and save to complete this setup step.</Alert>}
      {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
      <Card title="School day" subtitle="Used to detect late arrivals and missing registers">
        <div className="grid gap-4 p-5 sm:grid-cols-3">
          <Field label="Learners arrive by" error={fieldError(err, 'schoolStartsAt')}><Input type="time" value={f.schoolStartsAt} onChange={(e) => setF({ ...f, schoolStartsAt: e.target.value })} /></Field>
          <Field label="Late after (minutes)"><Input type="number" min={0} max={240} value={f.lateAfterMinutes} onChange={(e) => setF({ ...f, lateAfterMinutes: Number(e.target.value) })} /></Field>
          <Field label="Register due within (minutes)" hint="After school starts"><Input type="number" min={0} max={480} value={f.registerCutoffMinutes} onChange={(e) => setF({ ...f, registerCutoffMinutes: Number(e.target.value) })} /></Field>
          <Field label="Staff clock in by"><Input type="time" value={f.staffClockInBy} onChange={(e) => setF({ ...f, staffClockInBy: e.target.value })} /></Field>
          <Field label="Staff may leave after"><Input type="time" value={f.staffClockOutAfter} onChange={(e) => setF({ ...f, staffClockOutAfter: e.target.value })} /></Field>
          <Field label="Register mode">
            <Select value={f.registerMode} onChange={(e) => setF({ ...f, registerMode: e.target.value })}><option value="daily">Once per day</option><option value="per_lesson">Every lesson (needs timetable, Phase 2)</option></Select>
          </Field>
        </div>
      </Card>
      <Card title="Verification methods" subtitle="Don’t assume expensive hardware: QR works with any phone">
        <div className="p-3">
          <Checkbox label="Gate QR kiosk" description="Any phone at the gate shows a code that changes every 30 seconds. Staff scan it with their own phone. Nothing to buy." checked={f.methods.includes('qr')} onChange={(v) => toggleMethod('qr', v)} />
          <Checkbox label="Manual registers by teachers" checked={f.methods.includes('manual')} onChange={(v) => toggleMethod('manual', v)} />
          <div className="my-2 border-t border-surface-line" />
          <Checkbox label="Allow staff to clock in from the app without scanning" description="Unverified: marked ‘self-reported’" checked={f.allowSelfClockIn} onChange={(v) => setF({ ...f, allowSelfClockIn: v })} />
          <Checkbox label="Notify guardians when a learner is marked absent" description="Only for guardians who consented to SMS. Messages are simulated (recorded, not sent) until Africa’s Talking is connected." checked={f.notifyGuardiansOnAbsence} onChange={(v) => setF({ ...f, notifyGuardiansOnAbsence: v })} />
          {fieldError(err, 'methods') && <p className="px-2 text-xs text-bad">{fieldError(err, 'methods')}</p>}
        </div>
      </Card>
      <div className="flex justify-end"><Button loading={busy} onClick={save}>Save attendance policy</Button></div>
    </div>
  );
}

// ═════════════ Announcements
export function AnnouncementsPage() {
  const { can } = useAuth();
  const { data, error, loading, reload } = useApi<any[]>('/announcements');
  const [open, setOpen] = useState(false);
  return (
    <div className="max-w-3xl">
      <PageHeader title="Announcements" actions={can('announcements.publish') && <Button onClick={() => setOpen(true)}><Megaphone className="h-4 w-4" /> New announcement</Button>} />
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : data!.length === 0 ? <Card><EmptyState icon={<Megaphone className="h-5 w-5" />} title="No announcements yet" /></Card> : (
        <div className="space-y-3">
          {data!.map((a) => (
            <Card key={a.id}>
              <div className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="font-semibold">{a.title}</h2>
                  <div className="flex gap-1">{a.audience.map((x: string) => <Badge key={x}>{x}</Badge>)}</div>
                </div>
                <p className="mt-2 whitespace-pre-line text-sm text-ink-soft">{a.body}</p>
                <p className="mt-3 text-xs text-ink-faint">{a.publishedBy} · {timeAgo(a.publishedAt)}</p>
              </div>
            </Card>
          ))}
        </div>
      )}
      <NewAnnouncement open={open} onClose={() => setOpen(false)} onDone={reload} />
    </div>
  );
}

function NewAnnouncement({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: '', body: '', audience: ['all'] as string[] });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (open) { setF({ title: '', body: '', audience: ['all'] }); setErr(null); } }, [open]);
  const toggle = (a: string, on: boolean) => {
    let next = on ? [...f.audience.filter((x) => x !== 'all'), a] : f.audience.filter((x) => x !== a);
    if (a === 'all' && on) next = ['all'];
    setF({ ...f, audience: next });
  };
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await api.post('/announcements', f); toast('Announcement published'); onDone(); onClose(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="New announcement">
      <div className="space-y-4">
        <Field label="Title" error={fieldError(err, 'title')}><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></Field>
        <Field label="Message" error={fieldError(err, 'body')}><textarea className="input min-h-[140px]" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        <div>
          <p className="label">Who should see this?</p>
          <div className="grid grid-cols-2 rounded-lg border border-surface-line">
            {[['all', 'Everyone'], ['staff', 'Staff'], ['parents', 'Parents'], ['students', 'Learners']].map(([k, l]) => <Checkbox key={k} label={l} checked={f.audience.includes(k)} onChange={(v) => toggle(k, v)} />)}
          </div>
          {fieldError(err, 'audience') && <p className="mt-1 text-xs text-bad">{fieldError(err, 'audience')}</p>}
        </div>
        <p className="text-xs text-ink-soft">Shown in the app. SMS and WhatsApp broadcast arrive with the communication module.</p>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={submit}>Publish</Button></div>
      </div>
    </Modal>
  );
}

// ═════════════ Audit log
export function AuditPage() {
  const { data, error, loading, reload } = useApi<any[]>('/audit?limit=200');
  return (
    <div>
      <PageHeader title="Audit log" description="Who changed what, and when. Entries can’t be edited or deleted." />
      <Card>
        {error ? <div className="p-4"><ErrorState error={error} onRetry={reload} /></div> : loading && !data ? <Spinner /> : data!.length === 0 ? <EmptyState title="No activity yet" /> : (
          <div className="overflow-x-auto">
            <table className="w-full md:min-w-[640px]">
              <thead className="border-b border-surface-line bg-surface-sunken/60"><tr><th className="th">When</th><th className="th hidden sm:table-cell">Who</th><th className="th">Action</th><th className="th hidden md:table-cell">Details</th></tr></thead>
              <tbody className="divide-y divide-surface-line">
                {data!.map((a) => (
                  <tr key={a.id}>
                    <td className="td whitespace-nowrap text-xs text-ink-soft">{fmtDate(a.createdAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}<span className="block text-ink sm:hidden">{a.actor ?? 'System'}</span></td>
                    <td className="td hidden sm:table-cell">{a.actor ?? 'System'}</td>
                    <td className="td"><code className="break-all rounded bg-surface-sunken px-1.5 py-0.5 text-xs">{a.action}</code></td>
                    <td className="td hidden max-w-md truncate text-xs text-ink-soft md:table-cell">{Object.entries(a.data ?? {}).filter(([, v]) => typeof v !== 'object').map(([k, v]) => `${k}: ${v}`).join(' · ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

// ═════════════ Platform console (super admin): metadata and aggregates only
export function PlatformPage() {
  const { me, logout } = useAuth();
  const { data, error, loading, reload } = useApi<any>(me?.user?.isPlatformAdmin ? '/platform/overview' : null);
  const [target, setTarget] = useState<any>(null);
  if (!me?.user?.isPlatformAdmin) return <ErrorState error={new Error('Platform administrators only')} />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Spinner />;
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <PageHeader
        title={<span className="flex items-center gap-2"><ShieldCheck className="h-6 w-6 text-brand" /> Platform console</span>}
        description="Institutions, subscriptions and usage. Learner records are not accessible from here."
        actions={<><Link to="/platform/posts"><Button variant="secondary">Public posts</Button></Link><ViewAsMenu /><Button variant="secondary" onClick={async () => { await logout(); location.href = '/login'; }}>Sign out</Button></>}
      />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Institutions" value={data.totals.institutions} />
        <Stat label="Users" value={fmtNum(data.totals.users)} />
        <Stat label="Learners (aggregate)" value={fmtNum(data.totals.learners)} />
        <Stat label="On trial" value={data.institutions.filter((i: any) => i.subscriptionStatus === 'trialing').length} />
      </div>
      <Card title="Institutions">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead className="border-b border-surface-line bg-surface-sunken/60"><tr><th className="th">Institution</th><th className="th">Plan</th><th className="th">Learners</th><th className="th">Staff</th><th className="th">Last activity</th><th className="th">Status</th><th className="th" /></tr></thead>
            <tbody className="divide-y divide-surface-line">
              {data.institutions.map((i: any) => (
                <tr key={i.id}>
                  <td className="td"><p className="flex items-center gap-2 font-medium"><Building2 className="h-4 w-4 text-ink-faint" />{i.name}</p><p className="text-xs text-ink-soft">{TYPE_LABEL[i.type]} · {i.region ?? '—'}</p></td>
                  <td className="td">{i.plan}<p className="text-xs text-ink-soft">{i.subscriptionStatus}{i.trialEndsAt && ` until ${fmtDate(i.trialEndsAt)}`}</p></td>
                  <td className="td tabular-nums">{fmtNum(i.learners)}</td>
                  <td className="td tabular-nums">{fmtNum(i.staff)}</td>
                  <td className="td text-xs text-ink-soft">{i.lastActivity ? timeAgo(i.lastActivity) : '—'}</td>
                  <td className="td"><Badge tone={i.status === 'active' ? 'ok' : 'bad'}>{i.status}</Badge></td>
                  <td className="td text-right"><Button size="sm" variant="ghost" onClick={() => setTarget(i)}>{i.status === 'active' ? 'Suspend' : 'Reactivate'}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card className="mt-4" title="Plans" subtitle="Prices are configured per plan and billing model. None are hardcoded.">
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          {data.plans.map((p: any) => (
            <div key={p.code} className="rounded-xl border border-surface-line p-4">
              <p className="font-semibold">{p.name}</p>
              <p className="mt-1 text-xs text-ink-soft">{p.modules.length} modules{p.limits.max_learners ? ` · up to ${fmtNum(p.limits.max_learners)} learners` : ''}</p>
              <p className="mt-2 text-xs">{p.prices.length ? p.prices.map((x: any) => `${x.currency} ${fmtNum(x.amount)} / ${x.billing_model}`).join(', ') : <span className="text-warn">No price set yet</span>}</p>
            </div>
          ))}
        </div>
      </Card>
      <StatusModal inst={target} onClose={() => setTarget(null)} onDone={reload} />
    </div>
  );
}

function StatusModal({ inst, onClose, onDone }: { inst: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { setReason(''); setErr(null); }, [inst]);
  if (!inst) return null;
  const next = inst.status === 'active' ? 'suspended' : 'active';
  return (
    <Modal open onClose={onClose} title={`${next === 'suspended' ? 'Suspend' : 'Reactivate'} ${inst.name}?`}>
      <div className="space-y-4">
        {next === 'suspended' && <Alert tone="bad">All users of this institution will lose access immediately. Their data is kept.</Alert>}
        <Field label="Reason (recorded in the audit log)" error={fieldError(err, 'reason')}><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={next === 'suspended' ? 'danger' : 'primary'} loading={busy} onClick={async () => {
            setBusy(true); setErr(null);
            try { await api.post(`/platform/institutions/${inst.id}/status`, { status: next, reason }); toast(`${inst.name} ${next}`); onDone(); onClose(); } catch (e) { setErr(e); } finally { setBusy(false); }
          }}>{next === 'suspended' ? 'Suspend institution' : 'Reactivate'}</Button>
        </div>
      </div>
    </Modal>
  );
}
