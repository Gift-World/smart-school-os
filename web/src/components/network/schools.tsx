import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import {
  ArrowLeft,
  ChartBar,
  ChatCircleDots,
  CheckCircle,
  Eye,
  Flag,
  Handshake,
  Lock,
  MapPin,
  Plus,
  Check,
  Envelope,
  Phone,
  ShareNetwork,
  ShieldCheck,
  MagnifyingGlass,
  UsersThree,
  Sparkle,
} from '@phosphor-icons/react';
import { useApi } from '../../lib/hooks';
import { api, fieldError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate } from '../../lib/format';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Spinner, Toggle, useToast, Reveal } from '../ui';
import { Cover, PURPOSE, SchoolMark, typeShort, type Post } from './common';
import { FeedSkeleton, PostCard } from './feed';

// ───── Directory
export function Directory({ onSent, onOpenProfile, onOpenSchool }: { onSent: () => void; onOpenProfile: () => void; onOpenSchool: (id: string) => void }) {
  const { data, error, reload, setData } = useApi<any>('/network/directory');
  const { can, me } = useAuth();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [purpose, setPurpose] = useState('');
  const [target, setTarget] = useState<any>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data)
    return (
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-56" />)}</div>
    );
  const schools = data.schools.filter(
    (s: any) =>
      (!q || `${s.name} ${s.region ?? ''} ${s.headline ?? ''} ${s.highlights.join(' ')}`.toLowerCase().includes(q.toLowerCase())) && (!purpose || s.openTo.includes(purpose)),
  );
  const follow = async (s: any) => {
    const next = !s.following;
    setData({ ...data, schools: data.schools.map((x: any) => (x.id === s.id ? { ...x, following: next, followers: x.followers + (next ? 1 : -1) } : x)) });
    try {
      await (next ? api.post(`/network/schools/${s.id}/follow`) : fetch(`/api/network/schools/${s.id}/follow`, { method: 'DELETE', credentials: 'same-origin' }));
      if (next) toast(`Following ${s.name}. Their posts will show first in your feed.`);
    } catch (e) {
      toast((e as Error).message, 'bad');
      reload();
    }
  };
  return (
    <div className="space-y-4">
      {!data.you.listed && (
        <Alert tone="brand" title="Your school isn’t listed yet">
          You can browse, but other schools can’t find you and you can’t follow, post or send requests until you list your school.{' '}
          {can('network.manage') && <button onClick={onOpenProfile} className="font-semibold text-brand underline underline-offset-4">Set up your profile</button>}
        </Alert>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <MagnifyingGlass className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search by name, ${me?.country?.regionLabel?.toLowerCase() ?? 'county'} or strength`} className="pl-9" aria-label="Search schools" />
        </div>
        <Select value={purpose} onChange={(e) => setPurpose(e.target.value)} className="sm:w-56" aria-label="Filter by collaboration">
          <option value="">Open to anything</option>
          {Object.entries(PURPOSE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </div>
      {schools.length === 0 ? (
        <Card><EmptyState icon={<ShareNetwork />} title="No schools match" description="Try a different search or collaboration type." /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {schools.map((s: any, i: number) => (
            <Reveal key={s.id} delay={Math.min(i * 50, 300)}>
              <Card className="flex h-full flex-col overflow-hidden transition duration-500 ease-out hover:-translate-y-1 hover:shadow-pop">
                <button onClick={() => onOpenSchool(s.id)} className="h-14 w-full" style={{ background: `linear-gradient(135deg, ${s.primaryColor}, ${s.primaryColor}cc)` }} aria-label={`Open ${s.name}`} />
                <div className="flex flex-1 flex-col p-4 pt-0">
                  <div className="-mt-6 flex items-end justify-between gap-2">
                    <button onClick={() => onOpenSchool(s.id)}><SchoolMark school={s} size={52} className="ring-4 ring-white" /></button>
                    {!s.isYou && s.followers > 0 && <span className="caption-5 pb-1 text-ink-faint">{s.followers} follower{s.followers === 1 ? '' : 's'}</span>}
                  </div>
                  <button onClick={() => onOpenSchool(s.id)} className="mt-2 text-left">
                    <p className="title-3 font-semibold hover:underline">{s.name}</p>
                    <p className="caption-5 text-ink-soft">{typeShort(s.type)} · {s.region ?? '—'} · {s.size}</p>
                  </button>
                  {s.headline && <p className="body-6 mt-3 line-clamp-2 text-ink-soft">{s.headline}</p>}
                  {s.highlights.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1">{s.highlights.slice(0, 3).map((h: string) => <Badge key={h}>{h}</Badge>)}</div>
                  )}
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
                    {s.isYou ? (
                      <Badge tone="brand">Your school</Badge>
                    ) : (
                      <>
                        {can('network.manage') && data.you.listed && (
                          <Button size="sm" variant={s.following ? 'secondary' : 'primary'} onClick={() => follow(s)} aria-pressed={s.following}>
                            {s.following ? <><Check className="h-4 w-4" /> Following</> : <><Plus className="h-4 w-4" /> Follow</>}
                          </Button>
                        )}
                        {s.connection === 'accepted' ? (
                          <Badge tone="ok"><CheckCircle className="h-4 w-4" /> Connected</Badge>
                        ) : s.connection === 'pending' ? (
                          <Badge tone="warn">Request pending</Badge>
                        ) : can('network.manage') && data.you.listed && s.openTo.length > 0 ? (
                          <Button variant="secondary" size="sm" onClick={() => setTarget(s)}><Handshake className="h-4 w-4" /> Connect</Button>
                        ) : null}
                      </>
                    )}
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

export function RequestModal({ school, onClose, onSent }: { school: any; onClose: () => void; onSent: () => void }) {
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
    <Modal open onClose={onClose} title={`Connect with ${school.name}`}>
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
        <p className="caption-5 flex items-start gap-2 text-ink-soft"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> Your school’s email and phone are shared with {school.name} only if they accept. Connected schools can also chat directly.</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} disabled={message.trim().length < 10} onClick={send}>Send request</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───── Connections
export function Connections({ state, onOpenSchool }: { state: { data: any[] | null; error: Error | null; reload: () => void }; onOpenSchool: (id: string) => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-32" />)}</div>;
  if (state.data.length === 0)
    return <Card><EmptyState icon={<Handshake />} title="No connections yet" description="Find a school in the directory and suggest a peer visit, resource sharing or a joint event. Connected schools can chat freely." /></Card>;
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
  const pending = state.data.filter((c) => c.status === 'pending');
  const rest = state.data.filter((c) => c.status !== 'pending');
  const row = (c: any) => (
    <Card key={c.id} className="p-4 sm:p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 gap-3">
          <button onClick={() => c.school.id && onOpenSchool(c.school.id)} className="shrink-0"><SchoolMark school={{ name: c.school.name ?? '?', primaryColor: '#2563eb' }} size={44} /></button>
          <div className="min-w-0">
            <button onClick={() => c.school.id && onOpenSchool(c.school.id)} className="title-3 text-left font-semibold hover:underline">{c.school.name}</button>
            <p className="caption-5 text-ink-soft">{typeShort(c.school.type)} · {c.school.region ?? '—'}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Badge tone={c.direction === 'incoming' ? 'brand' : 'neutral'}>{c.direction === 'incoming' ? 'Received' : 'Sent'}</Badge>
              <Badge>{PURPOSE[c.purpose]}</Badge>
              <Badge tone={c.status === 'accepted' ? 'ok' : c.status === 'pending' ? 'warn' : 'neutral'}>{c.status[0].toUpperCase() + c.status.slice(1)}</Badge>
              <span className="caption-5 text-ink-faint">{fmtDate(c.createdAt)}</span>
            </div>
            <p className="body-6 mt-3 max-w-2xl text-ink-soft">“{c.message}”</p>
            {c.status === 'accepted' && (
              <div className="mt-3 flex flex-wrap gap-4 rounded-xl bg-growth-soft px-4 py-3 text-sm">
                {c.school.email && <a href={`mailto:${c.school.email}`} className="flex items-center gap-2 font-semibold text-growth"><Envelope className="h-4 w-4" />{c.school.email}</a>}
                {c.school.phone && <a href={`tel:${c.school.phone}`} className="flex items-center gap-2 font-semibold text-growth"><Phone className="h-4 w-4" />{c.school.phone}</a>}
                {!c.school.email && !c.school.phone && <span className="text-ink-soft">This school hasn’t added contact details yet.</span>}
              </div>
            )}
          </div>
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
  );
  return (
    <div className="space-y-6">
      {pending.length > 0 && (
        <section className="space-y-2">
          <p className="eyebrow text-ink-faint">Waiting for an answer · {pending.length}</p>
          {pending.map(row)}
        </section>
      )}
      {rest.length > 0 && (
        <section className="space-y-2">
          <p className="eyebrow text-ink-faint">History</p>
          {rest.map(row)}
        </section>
      )}
    </div>
  );
}

// ───── Benchmarks
export function Benchmarks({ onOpenProfile }: { onOpenProfile: () => void }) {
  const { data, error, reload } = useApi<any>('/network/benchmarks');
  const { can } = useAuth();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (data.status === 'not_sharing')
    return (
      <Card>
        <EmptyState
          icon={<ChartBar />}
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

// ───── School profile
export function SchoolProfile({ id, onBack, onOpenSchool, onMessage }: { id: string; onBack: () => void; onOpenSchool: (id: string) => void; onMessage: (p: { institutionId: string; userId: string }) => void }) {
  const { data, error, reload, setData } = useApi<any>(`/network/schools/${id}`);
  const { can } = useAuth();
  const toast = useToast();
  const [connect, setConnect] = useState(false);
  const back = (
    <button onClick={onBack} className="mb-4 inline-flex items-center gap-2 rounded-xl px-2 py-1.5 text-sm font-semibold text-ink-soft hover:bg-navy/5 hover:text-ink">
      <ArrowLeft className="h-4 w-4" /> Back
    </button>
  );
  if (error) return <div>{back}<ErrorState error={error} onRetry={reload} /></div>;
  if (!data)
    return (
      <div className="mx-auto max-w-3xl">
        {back}
        <Skeleton className="h-40 w-full rounded-3xl" />
        <Skeleton className="mt-4 h-6 w-64" />
        <Skeleton className="mt-2 h-4 w-40" />
        <div className="mt-6"><FeedSkeleton n={1} /></div>
      </div>
    );
  const follow = async () => {
    const next = !data.following;
    setData({ ...data, following: next, followers: data.followers + (next ? 1 : -1) });
    try {
      await (next ? api.post(`/network/schools/${id}/follow`) : fetch(`/api/network/schools/${id}/follow`, { method: 'DELETE', credentials: 'same-origin' }));
    } catch (e) {
      toast((e as Error).message, 'bad');
      reload();
    }
  };
  return (
    <div className="mx-auto max-w-3xl animate-fade">
      {back}
      <div className="card overflow-hidden">
        <div className="relative h-36 sm:h-48" style={{ background: `linear-gradient(135deg, ${data.primaryColor}, #101B2D)` }}>
          {data.coverUrl && <Cover src={data.coverUrl} alt="" className="absolute inset-0 h-full opacity-80" />}
        </div>
        <div className="px-4 pb-5 sm:px-6">
          <div className="-mt-10 flex flex-wrap items-end justify-between gap-3">
            <SchoolMark school={data} size={80} className="ring-4 ring-white" />
            <div className="flex flex-wrap gap-2">
              {!data.isYou && can('network.manage') && (
                <Button variant={data.following ? 'secondary' : 'primary'} onClick={follow}>
                  {data.following ? <><Check className="h-4 w-4" /> Following</> : <><Plus className="h-4 w-4" /> Follow</>}
                </Button>
              )}
              {!data.isYou && data.connection === null && can('network.manage') && data.openTo.length > 0 && (
                <Button variant="secondary" onClick={() => setConnect(true)}><Handshake className="h-4 w-4" /> Connect</Button>
              )}
            </div>
          </div>
          <h2 className="heading-6 mt-3">{data.name}</h2>
          <p className="body-6 text-ink-soft">{typeShort(data.type)} · {data.region ?? '—'} · {data.size}</p>
          <div className="caption-5 mt-2 flex flex-wrap items-center gap-3 text-ink-soft">
            <span><span className="font-semibold text-ink">{data.followers}</span> follower{data.followers === 1 ? '' : 's'}</span>
            {data.connection === 'accepted' && <Badge tone="ok"><CheckCircle className="h-3.5 w-3.5" /> Connected</Badge>}
            {data.connection === 'pending' && <Badge tone="warn">Connection pending</Badge>}
            {data.followsYou && <Badge>Follows you</Badge>}
          </div>
          {data.headline && <p className="title-3 mt-4 font-semibold">{data.headline}</p>}
          {data.about && <p className="body-6 mt-2 whitespace-pre-line text-ink-soft">{data.about}</p>}
          {data.highlights.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5">{data.highlights.map((h: string) => <Badge key={h} tone="brand"><Sparkle className="h-3.5 w-3.5" /> {h}</Badge>)}</div>
          )}
          {data.openTo.length > 0 && <p className="caption-5 mt-4 text-ink-soft">Open to: {data.openTo.map((o: string) => PURPOSE[o]).join(' · ')}</p>}
        </div>
      </div>

      {data.people.length > 0 && (
        <section className="mt-6">
          <p className="eyebrow mb-2 text-ink-faint">People to contact</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {data.people.map((p: any) => (
              <Card key={p.userId} className="flex items-center gap-3 p-3">
                <Avatar name={p.name} size={44} />
                <div className="min-w-0 flex-1">
                  <p className="body-5 truncate">{p.name}</p>
                  <p className="caption-5 truncate text-ink-soft">{p.title ?? 'Staff'}</p>
                  {p.bio && <p className="caption-5 mt-0.5 line-clamp-2 text-ink-faint">{p.bio}</p>}
                </div>
                {!p.isYou && !data.isYou && can('network.chat') && (
                  <Button size="sm" variant="secondary" onClick={() => onMessage({ institutionId: id, userId: p.userId })} aria-label={`Message ${p.name}`}>
                    <ChatCircleDots className="h-4 w-4" /> <span className="hidden min-[400px]:inline">Message</span>
                  </Button>
                )}
              </Card>
            ))}
          </div>
        </section>
      )}

      <section className="mt-6 space-y-4">
        <p className="eyebrow text-ink-faint">Recent posts</p>
        {data.posts.length === 0 ? (
          <Card><EmptyState icon={<ShareNetwork />} title="No posts you can see yet" description={data.isYou ? 'Share your first update from the Feed tab.' : 'Follow this school to see its updates first when it posts.'} /></Card>
        ) : (
          data.posts.map((p: Post) => (
            <PostCard key={p.id} post={p} onOpenSchool={onOpenSchool} onChange={(x) => setData({ ...data, posts: data.posts.map((y: Post) => (y.id === x.id ? x : y)) })} onDeleted={() => setData({ ...data, posts: data.posts.filter((y: Post) => y.id !== p.id) })} />
          ))
        )}
      </section>
      <RequestModal school={connect ? data : null} onClose={() => setConnect(false)} onSent={() => { setConnect(false); reload(); }} />
    </div>
  );
}

// ───── Moderation queue for the author school's leaders
export function Moderation() {
  const { data, error, reload } = useApi<any[]>('/network/reports');
  const toast = useToast();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Skeleton className="h-24" />;
  const open = data.filter((r) => r.status === 'open');
  if (open.length === 0) return null;
  const resolve = async (id: string, action: 'dismiss' | 'remove') => {
    try {
      await api.post(`/network/reports/${id}/resolve`, { action });
      toast(action === 'remove' ? 'Removed from the network' : 'Report dismissed');
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  return (
    <Card title={<span className="flex items-center gap-2"><Flag className="h-4 w-4 text-bad" /> Reported content · {open.length}</span>} subtitle="Another school flagged something your school posted. Review it and keep the network welcoming.">
      <ul className="divide-y divide-surface-line">
        {open.map((r) => (
          <li key={r.id} className="space-y-2 p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="bad">{r.reason}</Badge>
              <span className="caption-5 text-ink-faint">{r.reporter?.name ?? 'A school'} · {fmtDate(r.createdAt)}</span>
            </div>
            <p className="body-6 line-clamp-3 text-ink">“{r.commentBody ?? r.title ?? r.body}”</p>
            {r.details && <p className="caption-5 text-ink-soft">Note: {r.details}</p>}
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => resolve(r.id, 'dismiss')}>Keep it</Button>
              <Button size="sm" variant="danger" onClick={() => resolve(r.id, 'remove')}>Remove {r.commentId ? 'comment' : 'post'}</Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───── Profile & consent
export function ProfileSettings() {
  const { data, error, reload } = useApi<any>('/network/profile');
  const people = useApi<any>('/network/people/me');
  const { can, me } = useAuth();
  const [f, setF] = useState<any>(null);
  const [card, setCard] = useState<any>(null);
  const [highlight, setHighlight] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [cardBusy, setCardBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (data) setF({ listed: data.listed, shareBenchmarks: data.shareBenchmarks, headline: data.headline ?? '', about: data.about ?? '', highlights: data.highlights, openTo: data.openTo, coverUrl: data.coverUrl ?? '' });
  }, [data]);
  useEffect(() => {
    if (people.data) setCard({ openToChat: people.data.openToChat, title: people.data.title ?? '', bio: people.data.bio ?? '' });
  }, [people.data]);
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
  const saveCard = async () => {
    setCardBusy(true);
    try {
      await api.put('/network/people/me', card);
      toast(card.openToChat ? 'Other schools can now message you' : 'You are no longer listed as a contact');
      people.reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setCardBusy(false);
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
        <Moderation />
        <Card title="Consent" subtitle="Both are off until you switch them on. Changes are recorded in your audit log.">
          <div className="space-y-6 p-5">
            <Toggle checked={f.listed} onChange={(v) => setF({ ...f, listed: v })} label="List our school in the network" description="Other schools on Owlbrain can see your name, type, county, size band, profile and posts. Never learner or staff records." />
            <Toggle
              checked={f.shareBenchmarks}
              onChange={(v) => setF({ ...f, shareBenchmarks: v })}
              label="Contribute anonymised figures to benchmarks"
              description="Only school level totals (attendance rate, register completion, staff punctuality) are used, and only in groups of five or more schools. In return, you see how you compare."
            />
          </div>
        </Card>
        <Card title="Public profile" subtitle="What other schools see on your profile page">
          <div className="space-y-4 p-5">
            {err instanceof Error && !fieldError(err, 'headline') && <Alert tone="bad">{err.message}</Alert>}
            <Field label="Headline" error={fieldError(err, 'headline')} hint={`${f.headline.length}/140`}>
              <Input value={f.headline} maxLength={140} onChange={(e) => setF({ ...f, headline: e.target.value })} placeholder="e.g. A comprehensive CBE school in Embakasi, Grades 4 to 9" />
            </Field>
            <Field label="About" hint={`${f.about.length}/1200`}>
              <textarea value={f.about} maxLength={1200} rows={4} onChange={(e) => setF({ ...f, about: e.target.value })} className="input" />
            </Field>
            <Field label="Cover photo link (optional)" error={fieldError(err, 'coverUrl')} hint="A secure https:// image link, shown at the top of your profile">
              <Input value={f.coverUrl} onChange={(e) => setF({ ...f, coverUrl: e.target.value })} placeholder="https://…/our-school.jpg" inputMode="url" />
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
                      {on && <CheckCircle weight="fill" className="h-5 w-5" />}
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
        {can('network.chat') && card && (
          <Card title={<span className="flex items-center gap-2"><UsersThree className="h-4 w-4" /> Your contact card</span>} subtitle="Just for you, not the whole school">
            <div className="space-y-4 p-5">
              <Toggle checked={card.openToChat} onChange={(v) => setCard({ ...card, openToChat: v })} label="Other schools can message me" description="You appear under “People to contact” on your school’s profile. Schools you’re not connected with send a request first." />
              <Field label="Your role">
                <Input value={card.title} maxLength={80} onChange={(e) => setCard({ ...card, title: e.target.value })} placeholder="e.g. Principal" />
              </Field>
              <Field label="A line about you" hint={`${card.bio.length}/280`}>
                <textarea value={card.bio} maxLength={280} rows={2} onChange={(e) => setCard({ ...card, bio: e.target.value })} className="input" placeholder="What can other heads ask you about?" />
              </Field>
              <Button variant="secondary" className="w-full" loading={cardBusy} onClick={saveCard}>Save contact card</Button>
            </div>
          </Card>
        )}
        <p className="eyebrow flex items-center gap-2 text-ink-faint"><Eye className="h-4 w-4" /> Preview</p>
        <Card className="overflow-hidden">
          <div className="h-16" style={{ background: `linear-gradient(135deg, ${me?.institution?.primaryColor ?? '#2563eb'}, #101B2D)` }} />
          <div className="p-5 pt-0">
            <SchoolMark school={me?.institution ? { name: me.institution.name, primaryColor: me.institution.primaryColor } : null} size={48} className="-mt-6 ring-4 ring-white" />
            <p className="title-3 mt-2 font-semibold">{f.headline || 'Your headline appears here'}</p>
            <p className="body-6 mt-2 text-ink-soft">{f.about || 'Tell other schools what you are proud of and what you would like to learn.'}</p>
            <div className="mt-4 flex flex-wrap gap-1">{f.highlights.map((h: string) => <Badge key={h}>{h}</Badge>)}</div>
            <p className="caption-5 mt-4 text-ink-soft">Open to: {f.openTo.map((o: string) => PURPOSE[o]).join(' · ') || 'nothing yet'}</p>
          </div>
        </Card>
        <Alert tone="ok" title="What is never shared">Learner names, records, attendance rows, staff details, and your school’s exact figures. Contact details only after you accept a connection.</Alert>
      </aside>
    </div>
  );
}
