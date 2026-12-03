import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { BarChart, Handshake, Lock, MapPin, Network, Search, ShieldCheck, Mail, Phone, CheckCircle2, Eye } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, timeAgo, TYPE_LABEL } from '../lib/format';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, Toggle, useToast, Reveal } from '../components/ui';

const PURPOSE: Record<string, string> = {
  peer_visits: 'Peer visits',
  resource_sharing: 'Resource sharing',
  joint_events: 'Joint events',
  teacher_exchange: 'Teacher exchange',
};

type Tab = 'benchmarks' | 'directory' | 'connections' | 'profile';

export function NetworkPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>('benchmarks');
  const conns = useApi<any[]>('/network/connections');
  const pending = conns.data?.filter((c) => c.direction === 'incoming' && c.status === 'pending').length ?? 0;
  const tabs: { key: Tab; label: string; badge?: number }[] = [
    { key: 'benchmarks', label: 'How we compare' },
    { key: 'directory', label: 'School directory' },
    { key: 'connections', label: 'Connections', badge: pending },
    ...(can('network.manage') ? [{ key: 'profile' as Tab, label: 'Our profile & sharing' }] : []),
  ];
  return (
    <div>
      <PageHeader
        eyebrow="EduOS Network"
        title="A community of schools"
        description="Learn from schools like yours. Everything here is opt in, contact details stay private until both schools agree, and benchmarks only ever use anonymised totals."
      />
      <div className="-mx-4 mb-6 overflow-x-auto px-4">
        <div className="inline-flex gap-1 rounded-xl bg-navy/5 p-1" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={clsx('flex items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold transition duration-300 ease-out', tab === t.key ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}
            >
              {t.label}
              {!!t.badge && <span className="rounded-full bg-brand px-2 text-xs text-white">{t.badge}</span>}
            </button>
          ))}
        </div>
      </div>
      {tab === 'benchmarks' && <Benchmarks onOpenProfile={() => setTab('profile')} />}
      {tab === 'directory' && <Directory onSent={conns.reload} onOpenProfile={() => setTab('profile')} />}
      {tab === 'connections' && <Connections state={conns} />}
      {tab === 'profile' && <ProfileSettings />}
    </div>
  );
}

// ───── Benchmarks
function Benchmarks({ onOpenProfile }: { onOpenProfile: () => void }) {
  const { data, error, reload } = useApi<any>('/network/benchmarks');
  const { can } = useAuth();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (data.status === 'not_sharing')
    return (
      <Card>
        <EmptyState
          icon={<BarChart />}
          title="Share to compare"
          description={`Benchmarks work on a give to get basis. Turn on anonymised sharing and you’ll see how your school compares with similar schools, once at least ${data.minPeers} of them take part.`}
          action={can('network.manage') ? <Button onClick={onOpenProfile}>Review sharing settings</Button> : <p className="caption-5 text-ink-soft">Ask your principal to turn on sharing.</p>}
        />
      </Card>
    );
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="brand"><MapPin className="h-4 w-4" /> Compared with {data.group.size} schools in {data.group.scope === 'region' ? data.group.name : 'the country'}</Badge>
        <Badge>{fmtDate(data.window.from)} to {fmtDate(data.window.to)} · {data.window.schoolDays} school days</Badge>
        <Badge tone="ok"><Lock className="h-4 w-4" /> Anonymised, minimum {data.minPeers} schools</Badge>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {data.metrics.map((m: any, i: number) => (
          <Reveal key={m.key} delay={i * 80}>
            <MetricCard m={m} minPeers={data.minPeers} />
          </Reveal>
        ))}
      </div>
      <Alert tone="brand" title="How to read this">
        The bar shows the middle half of peer schools (25th to 75th percentile), the line is the median, and the dot is your school. No other school’s figures are ever shown, and your position is rounded to the nearest 10%.
      </Alert>
    </div>
  );
}

function MetricCard({ m, minPeers }: { m: any; minPeers: number }) {
  if (m.status !== 'ok')
    return (
      <Card className="h-full p-5">
        <p className="body-4">{m.label}</p>
        <p className="caption-5 mt-1 text-ink-soft">{m.question}</p>
        <p className="body-6 mt-6 text-ink-soft">Not enough schools yet ({m.peers} of {minPeers} needed) for an anonymous comparison.</p>
      </Card>
    );
  const lo = Math.min(m.p25, m.you ?? m.p25) - 3;
  const hi = Math.max(m.p75, m.you ?? m.p75) + 3;
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
  const diff = m.you == null ? null : Math.round((m.you - m.median) * 10) / 10;
  const good = diff !== null && (m.higherIsBetter ? diff >= 0 : diff <= 0);
  return (
    <Card className="h-full p-5">
      <p className="body-4">{m.label}</p>
      <p className="caption-5 mt-1 text-ink-soft">{m.question}</p>
      <div className="mt-6 flex items-end gap-3">
        <span className="heading-4 tabular-nums">{m.you ?? '—'}%</span>
        {diff !== null && <Badge tone={good ? 'ok' : 'warn'}>{diff > 0 ? '+' : ''}{diff} pts vs median</Badge>}
      </div>
      <div className="relative mt-8 h-3 rounded-full bg-navy/5" aria-hidden>
        <div className="absolute inset-y-0 rounded-full bg-sky/40" style={{ left: pos(m.p25), right: `calc(100% - ${pos(m.p75)})` }} />
        <div className="absolute -inset-y-1 w-0.5 rounded bg-navy" style={{ left: pos(m.median) }} />
        {m.you != null && <div className={clsx('absolute -top-1 h-5 w-5 -translate-x-1/2 rounded-full ring-4 ring-white', good ? 'bg-growth' : 'bg-warn')} style={{ left: pos(m.you) }} />}
      </div>
      <div className="caption-5 mt-3 flex justify-between text-ink-faint">
        <span>Median {m.median}%</span>
        <span>Middle half {m.p25}–{m.p75}%</span>
      </div>
      {m.aheadOfPct != null && <p className="body-6 mt-4 text-ink-soft">You’re ahead of about <span className="font-semibold text-ink">{m.aheadOfPct}%</span> of {m.peers} comparable schools.</p>}
    </Card>
  );
}

// ───── Directory
function Directory({ onSent, onOpenProfile }: { onSent: () => void; onOpenProfile: () => void }) {
  const { data, error, reload } = useApi<any>('/network/directory');
  const { can, me } = useAuth();
  const [q, setQ] = useState('');
  const [purpose, setPurpose] = useState('');
  const [target, setTarget] = useState<any>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const schools = data.schools.filter(
    (s: any) =>
      (!q || `${s.name} ${s.region ?? ''} ${s.headline ?? ''} ${s.highlights.join(' ')}`.toLowerCase().includes(q.toLowerCase())) && (!purpose || s.openTo.includes(purpose)),
  );
  return (
    <div className="space-y-4">
      {!data.you.listed && (
        <Alert tone="brand" title="Your school isn’t listed yet">
          You can browse, but other schools can’t find you and you can’t send requests until you list your school.{' '}
          {can('network.manage') && <button onClick={onOpenProfile} className="font-semibold text-brand underline underline-offset-4">Set up your profile</button>}
        </Alert>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-3 h-4 w-4 text-ink-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search by name, ${me?.country?.regionLabel?.toLowerCase() ?? 'region'} or strength`} className="pl-9" aria-label="Search schools" />
        </div>
        <Select value={purpose} onChange={(e) => setPurpose(e.target.value)} className="sm:w-56" aria-label="Filter by collaboration">
          <option value="">Open to anything</option>
          {Object.entries(PURPOSE).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </Select>
      </div>
      {schools.length === 0 ? (
        <Card><EmptyState icon={<Network />} title="No schools match" description="Try a different search or collaboration type." /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {schools.map((s: any, i: number) => (
            <Reveal key={s.id} delay={Math.min(i * 60, 400)}>
              <Card className="flex h-full flex-col p-5 transition duration-500 ease-out hover:-translate-y-1 hover:shadow-pop">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-bold text-white" style={{ background: s.primaryColor }}>{s.name[0]}</span>
                  <div className="min-w-0">
                    <p className="title-3 truncate font-semibold">{s.name}</p>
                    <p className="caption-5 text-ink-soft">{TYPE_LABEL[s.type]?.split(' (')[0]} · {s.region ?? '—'} · {s.size}</p>
                  </div>
                </div>
                {s.headline && <p className="body-6 mt-4 text-ink-soft">{s.headline}</p>}
                {s.highlights.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-1">
                    {s.highlights.map((h: string) => <Badge key={h}>{h}</Badge>)}
                  </div>
                )}
                <div className="mt-auto pt-5">
                  <p className="caption-4 text-ink-faint">Open to</p>
                  <p className="caption-5 mt-1 text-ink-soft">{s.openTo.map((o: string) => PURPOSE[o]).join(' · ') || 'Not taking requests right now'}</p>
                  <div className="mt-4">
                    {s.isYou ? (
                      <Badge tone="brand">This is your school</Badge>
                    ) : s.connection === 'accepted' ? (
                      <Badge tone="ok"><CheckCircle2 className="h-4 w-4" /> Connected</Badge>
                    ) : s.connection === 'pending' ? (
                      <Badge tone="warn">Request pending</Badge>
                    ) : can('network.manage') && data.you.listed && s.openTo.length > 0 ? (
                      <Button variant="secondary" size="sm" onClick={() => setTarget(s)}><Handshake className="h-4 w-4" /> Reach out</Button>
                    ) : null}
                  </div>
                </div>
              </Card>
            </Reveal>
          ))}
        </div>
      )}
      <RequestModal school={target} onClose={() => setTarget(null)} onSent={() => { setTarget(null); reload(); onSent(); }} />
    </div>
  );
}

function RequestModal({ school, onClose, onSent }: { school: any; onClose: () => void; onSent: () => void }) {
  const [purpose, setPurpose] = useState('');
  const [message, setMessage] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (school) {
      setPurpose(school.openTo[0] ?? '');
      setMessage('');
      setErr(null);
    }
  }, [school]);
  if (!school) return null;
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/network/connections', { toInstitutionId: school.id, purpose, message });
      toast(`Request sent to ${school.name}`);
      onSent();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Reach out to ${school.name}`}>
      <div className="space-y-4">
        {err instanceof Error && !fieldError(err, 'message') && <Alert tone="bad">{err.message}</Alert>}
        <Field label="What would you like to do together?" error={fieldError(err, 'purpose')}>
          <Select value={purpose} onChange={(e) => setPurpose(e.target.value)}>
            {school.openTo.map((o: string) => <option key={o} value={o}>{PURPOSE[o]}</option>)}
          </Select>
        </Field>
        <Field label="Message" error={fieldError(err, 'message')} hint={`${message.trim().length}/600 · Say who you are and what you have in mind.`}>
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={5} maxLength={600} className="input" />
        </Field>
        <p className="caption-5 flex items-start gap-2 text-ink-soft"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> Your school’s email and phone are shared with {school.name} only if they accept.</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} disabled={message.trim().length < 10} onClick={send}>Send request</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───── Connections
function Connections({ state }: { state: { data: any[] | null; error: Error | null; reload: () => void } }) {
  const { can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Spinner />;
  if (state.data.length === 0)
    return <Card><EmptyState icon={<Handshake />} title="No connections yet" description="Find a school in the directory and suggest a peer visit, resource sharing or a joint event." /></Card>;
  const respond = async (id: string, status: string, name: string) => {
    setBusy(id + status);
    try {
      await api.post(`/network/connections/${id}/respond`, { status });
      toast(status === 'accepted' ? `Connected with ${name}. Contact details are now visible.` : status === 'declined' ? `Request from ${name} declined` : 'Request withdrawn');
      state.reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-2">
      {state.data.map((c) => (
        <Card key={c.id} className="p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={c.direction === 'incoming' ? 'brand' : 'neutral'}>{c.direction === 'incoming' ? 'Received' : 'Sent'}</Badge>
                <Badge>{PURPOSE[c.purpose]}</Badge>
                <Badge tone={c.status === 'accepted' ? 'ok' : c.status === 'pending' ? 'warn' : 'neutral'}>{c.status[0].toUpperCase() + c.status.slice(1)}</Badge>
                <span className="caption-5 text-ink-faint">{timeAgo(c.createdAt)}</span>
              </div>
              <p className="title-3 mt-3 font-semibold">{c.school.name}</p>
              <p className="caption-5 text-ink-soft">{TYPE_LABEL[c.school.type]?.split(' (')[0]} · {c.school.region ?? '—'}</p>
              <p className="body-6 mt-3 max-w-2xl text-ink-soft">“{c.message}”</p>
              {c.status === 'accepted' && (
                <div className="mt-4 flex flex-wrap gap-4 rounded-xl bg-growth-soft px-4 py-3 text-sm">
                  {c.school.email && <a href={`mailto:${c.school.email}`} className="flex items-center gap-2 font-semibold text-growth"><Mail className="h-4 w-4" />{c.school.email}</a>}
                  {c.school.phone && <a href={`tel:${c.school.phone}`} className="flex items-center gap-2 font-semibold text-growth"><Phone className="h-4 w-4" />{c.school.phone}</a>}
                  {!c.school.email && !c.school.phone && <span className="text-ink-soft">This school hasn’t added contact details yet.</span>}
                </div>
              )}
            </div>
            {c.status === 'pending' && can('network.manage') && (
              <div className="flex shrink-0 gap-2">
                {c.direction === 'incoming' ? (
                  <>
                    <Button variant="secondary" size="sm" loading={busy === c.id + 'declined'} onClick={() => respond(c.id, 'declined', c.school.name)}>Decline</Button>
                    <Button size="sm" loading={busy === c.id + 'accepted'} onClick={() => respond(c.id, 'accepted', c.school.name)}>Accept</Button>
                  </>
                ) : (
                  <Button variant="ghost" size="sm" loading={busy === c.id + 'withdrawn'} onClick={() => respond(c.id, 'withdrawn', c.school.name)}>Withdraw</Button>
                )}
              </div>
            )}
          </div>
        </Card>
      ))}
    </div>
  );
}

// ───── Profile & consent
function ProfileSettings() {
  const { data, error, reload } = useApi<any>('/network/profile');
  const [f, setF] = useState<any>(null);
  const [highlight, setHighlight] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (data) setF({ listed: data.listed, shareBenchmarks: data.shareBenchmarks, headline: data.headline ?? '', about: data.about ?? '', highlights: data.highlights, openTo: data.openTo });
  }, [data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!f) return <Spinner />;
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.put('/network/profile', f);
      toast('Network settings saved');
      reload();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const addHighlight = () => {
    const h = highlight.trim();
    if (h.length >= 2 && f.highlights.length < 6 && !f.highlights.includes(h)) setF({ ...f, highlights: [...f.highlights, h] });
    setHighlight('');
  };
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <div className="space-y-6">
        <Card title="Consent" subtitle="Both are off until you switch them on. Changes are recorded in your audit log.">
          <div className="space-y-6 p-5">
            <Toggle checked={f.listed} onChange={(v) => setF({ ...f, listed: v })} label="List our school in the directory" description="Other schools on EduOS can see your name, type, region, size band and the profile below. Never learner or staff data." />
            <Toggle
              checked={f.shareBenchmarks}
              onChange={(v) => setF({ ...f, shareBenchmarks: v })}
              label="Contribute anonymised figures to benchmarks"
              description="Only school level totals (attendance rate, register completion, staff punctuality) are used, and only in groups of five or more schools. In return, you see how you compare."
            />
          </div>
        </Card>
        <Card title="Public profile" subtitle="What other schools see in the directory">
          <div className="space-y-4 p-5">
            {err instanceof Error && !fieldError(err, 'headline') && <Alert tone="bad">{err.message}</Alert>}
            <Field label="Headline" error={fieldError(err, 'headline')} hint={`${f.headline.length}/140`}>
              <Input value={f.headline} maxLength={140} onChange={(e) => setF({ ...f, headline: e.target.value })} placeholder="e.g. A comprehensive CBE school in Embakasi, Grades 4 to 9" />
            </Field>
            <Field label="About" hint={`${f.about.length}/1200`}>
              <textarea value={f.about} maxLength={1200} rows={4} onChange={(e) => setF({ ...f, about: e.target.value })} className="input" />
            </Field>
            <Field label="Strengths you’d share (up to 6)">
              <div className="flex gap-2">
                <Input value={highlight} maxLength={60} onChange={(e) => setHighlight(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addHighlight())} placeholder="e.g. Robotics club" />
                <Button variant="secondary" onClick={addHighlight} disabled={f.highlights.length >= 6}>Add</Button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {f.highlights.map((h: string) => (
                  <button key={h} onClick={() => setF({ ...f, highlights: f.highlights.filter((x: string) => x !== h) })} className="rounded-full bg-navy/5 px-3 py-1 text-xs font-semibold text-ink-soft transition duration-300 ease-out hover:bg-red-50 hover:text-bad" aria-label={`Remove ${h}`}>
                    {h} ×
                  </button>
                ))}
              </div>
            </Field>
            <div>
              <p className="label">Open to</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {Object.entries(PURPOSE).map(([k, v]) => {
                  const on = f.openTo.includes(k);
                  return (
                    <button key={k} type="button" aria-pressed={on} onClick={() => setF({ ...f, openTo: on ? f.openTo.filter((x: string) => x !== k) : [...f.openTo, k] })} className={clsx('flex items-center justify-between rounded-xl border px-4 py-3 text-left text-sm font-semibold transition duration-300 ease-out', on ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line text-ink-soft hover:border-ink/20')}>
                      {v}
                      {on && <CheckCircle2 weight="fill" className="h-5 w-5" />}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end"><Button loading={busy} onClick={save}>Save network settings</Button></div>
          </div>
        </Card>
      </div>
      <aside className="space-y-4">
        <p className="eyebrow flex items-center gap-2 text-ink-faint"><Eye className="h-4 w-4" /> Preview</p>
        <Card className="p-5">
          <p className="title-3 font-semibold">{f.headline || 'Your headline appears here'}</p>
          <p className="body-6 mt-2 text-ink-soft">{f.about || 'Tell other schools what you are proud of and what you would like to learn.'}</p>
          <div className="mt-4 flex flex-wrap gap-1">{f.highlights.map((h: string) => <Badge key={h}>{h}</Badge>)}</div>
          <p className="caption-5 mt-4 text-ink-soft">Open to: {f.openTo.map((o: string) => PURPOSE[o]).join(' · ') || 'nothing yet'}</p>
        </Card>
        <Alert tone="ok" title="What is never shared">Learner names, records, attendance rows, staff details, and your school’s exact figures. Contact details only after you accept a request.</Alert>
      </aside>
    </div>
  );
}
