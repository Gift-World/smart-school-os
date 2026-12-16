import { say } from '../lib/say';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  BookOpen, Briefcase, Buildings, ChatCircleText, Envelope, GlobeHemisphereEast, GraduationCap, Handshake, IdentificationCard, MagnifyingGlass, Medal, PencilSimple, Phone, Plus, Prohibit, SealCheck, Trash, Trophy, UserPlus, UsersThree,
} from '@phosphor-icons/react';
import { ArrowLeft, Check } from '../components/icons';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Skeleton, Spinner, Toggle, useToast } from '../components/ui';
import { ProfilePhoto } from '../components/ProfilePhoto';
import { NotReady } from './departments';
import { useApi } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { api, fieldError } from '../lib/api';
import { fmtDate } from '../lib/format';

/**
 * Colleagues: a professional page for every member of staff. People write their own story; their
 * titles come from the school. Teachers at other schools can be found and connected with here.
 */
export type Relation = 'me' | 'colleague' | 'connected' | 'asked' | 'asks_me' | 'blocked' | 'none';
export interface PersonCard {
  userId: string; institutionId: string; name: string; photoUrl: string | null; titles: string[]; title: string | null; subjects: string[];
  departments: { id: string; name: string; role: string }[]; school: { id: string; name: string; primaryColor: string; region: string | null } | null;
  relation?: Relation; connectionId?: string | null; why?: string | null;
}
interface Connection { id: string; note: string | null; createdAt: string; person: PersonCard }
interface Connections { waiting: Connection[]; asked: Connection[]; connected: Connection[]; blocked: Connection[] }

/** "Work together" goes straight to chat; others are asked first. */
export function ConnectButton({ p, onChanged, size }: { p: PersonCard; onChanged: () => void; size?: 'sm' }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error | null>(null);
  const first = p.name.split(' ')[0];
  const ask = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ status: string }>(`/people/${p.userId}/connect`, { note: note || undefined });
      toast(r.status === 'connected' ? `You and ${first} are connected` : `${first} has been asked`);
      setAsking(false);
      onChanged();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };
  const answer = async (a: 'accept' | 'decline' | 'remove') => {
    setBusy(true);
    try {
      await api.post(`/people/connections/${p.connectionId}/answer`, { answer: a });
      toast(a === 'accept' ? `You and ${first} are connected` : a === 'decline' ? 'Declined. They are not told.' : 'Request taken back');
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  if (p.relation === 'me' || p.relation === 'blocked') return null;
  if (p.relation === 'colleague' || p.relation === 'connected')
    return <Button size={size} variant={size ? 'secondary' : 'primary'} onClick={() => navigate(`/app/chat?with=${p.userId}`)}><ChatCircleText className="h-4 w-4" /> Chat</Button>;
  if (p.relation === 'asks_me')
    return <span className="flex gap-2"><Button size={size} loading={busy} onClick={() => answer('accept')}><Check className="h-4 w-4" /> Accept</Button><Button size={size} variant="secondary" disabled={busy} onClick={() => answer('decline')}>No</Button></span>;
  if (p.relation === 'asked') return <Button size={size} variant="secondary" loading={busy} title="Tap to take your request back" onClick={() => answer('remove')}>Asked · undo</Button>;
  return (
    <>
      <Button size={size} onClick={() => setAsking(true)}><UserPlus className="h-4 w-4" /> Connect</Button>
      <Modal open={asking} onClose={() => setAsking(false)} title={`Connect with ${p.name}`}>
        <div className="space-y-4">
          {err && <Alert tone="bad">{err.message}</Alert>}
          <div className="flex items-center gap-3"><Avatar art name={p.name} src={p.photoUrl} size={48} /><div className="min-w-0"><p className="title-4 font-semibold">{p.name}</p><p className="caption-5 text-ink-soft">{[p.title, p.school?.name].filter(Boolean).join(' · ')}</p></div></div>
          <Field label="Say hello (optional)"><textarea className="input min-h-[5rem] py-2" maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} placeholder="I would like to share Grade 7 science ideas." /></Field>
          <p className="caption-5 text-ink-soft">Once they accept, you can chat. They will see your profile. Your phone number and email stay private.</p>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setAsking(false)}>Cancel</Button><Button loading={busy} onClick={ask}>Ask to connect</Button></div>
        </div>
      </Modal>
    </>
  );
}

type Tab = 'school' | 'others' | 'connections';
export function ColleaguesPage() {
  const { me, can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (['others', 'connections'].includes(params.get('tab') ?? '') ? params.get('tab') : 'school') as Tab;
  const [q, setQ] = useState('');
  const [word, setWord] = useState('');
  useEffect(() => { const id = setTimeout(() => setWord(q.trim()), 250); return () => clearTimeout(id); }, [q]);
  const list = useApi<{ available: boolean; listed: boolean; visible: boolean; people: PersonCard[]; total: number }>(tab === 'connections' ? null : `/people?where=${tab}&q=${encodeURIComponent(word)}`);
  const links = useApi<Connections>('/people/connections', { live: true });
  const changed = () => { list.reload(); links.reload(); };
  const waiting = links.data?.waiting.length ?? 0;
  if (list.data && !list.data.available) return <NotReady what="Connect" />;
  const tabs: [Tab, string, number][] = [['school', 'My school', 0], ['others', 'Other schools', 0], ['connections', 'My connections', waiting]];
  return (
    <div>
      <PageHeader title="Connect" description={say('Find teachers in other schools, ask to connect, then chat.')} actions={<Link to={`/app/people/${me?.user?.id}`}><Button variant="secondary"><PencilSimple className="h-4 w-4" /> My profile</Button></Link>} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-1 overflow-x-auto rounded-xl bg-surface-sunken p-1" role="tablist">
          {tabs.map(([k, label, n]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setParams(k === 'school' ? {} : { tab: k }, { replace: true })} className={clsx('body-6 flex min-h-[2.5rem] items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 font-medium transition', tab === k ? 'bg-white text-ink shadow-sm' : 'text-ink-soft hover:text-ink')}>
              {label}{n > 0 && <span className="rounded-full bg-brand px-1.5 text-[11px] font-bold text-white">{n}</span>}
            </button>
          ))}
        </div>
        {tab !== 'connections' && (
          <div className="relative sm:w-80">
            <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" placeholder={say('Name, subject or department')} aria-label="Find a colleague" />
          </div>
        )}
      </div>

      {tab === 'connections' ? <ConnectionLists data={links.data} error={links.error} onChanged={changed} /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-36" />)}</div>
      ) : tab === 'others' && !list.data.listed ? (
        <Card><EmptyState icon={<GlobeHemisphereEast />} title="Your school is not in the Network yet" description={say('Once a school leader turns it on, you can find teachers in other schools.')} action={can('institution.manage') ? <Link to="/app/network?tab=settings"><Button>Open Network settings</Button></Link> : undefined} /></Card>
      ) : !list.data.people.length ? (
        <Card><EmptyState icon={<UsersThree />} title={word ? 'Nobody matches that' : tab === 'others' ? 'Nobody to show yet' : 'No colleagues here yet'} description={tab === 'others' && !word ? say('Teachers appear here when they choose to be found by other schools. You can be the first: open your profile and turn it on.') : undefined} /></Card>
      ) : (
        <>
          {tab === 'others' && !list.data.visible && <BeFound onChanged={changed} />}
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{list.data.people.map((p) => <PersonTile key={p.userId} p={p} showSchool={tab === 'others'} onChanged={changed} />)}</ul>
          {list.data.total > list.data.people.length && <p className="caption-5 mt-4 text-center text-ink-soft">Showing {list.data.people.length} of {list.data.total}. Search to find someone else.</p>}
        </>
      )}
    </div>
  );
}

/** Asking only works if people can be found, so this is one tap rather than a setting deep in a form. */
function BeFound({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const on = async () => {
    setBusy(true);
    try { await api.put('/people/me/visible', { on: true }); toast('Other schools can now find you'); onChanged(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-brand-soft p-4">
      <GlobeHemisphereEast weight="duotone" className="h-8 w-8 shrink-0 text-brand" />
      <span className="min-w-[12rem] flex-1"><span className="body-5 block font-semibold">Other schools cannot find you yet</span><span className="caption-5 block text-ink-soft">They will see your profile. Your phone and email stay private.</span></span>
      <Button size="sm" loading={busy} onClick={on}>Let them find me</Button>
    </div>
  );
}

function PersonTile({ p, showSchool, onChanged }: { p: PersonCard; showSchool?: boolean; onChanged: () => void }) {
  return (
    <li className="card flex flex-col p-4 transition duration-300 ease-out hover:shadow-pop">
      <Link to={`/app/people/${p.userId}`} className="group flex flex-1 items-start gap-3">
        <Avatar art name={p.name} src={p.photoUrl} size={60} />
        <span className="min-w-0 flex-1">
          <span className="title-4 block font-semibold leading-snug group-hover:text-brand">{p.name}</span>
          <span className="caption-5 mt-0.5 line-clamp-2 block text-ink-soft">{p.titles.slice(0, 3).join(' · ') || 'Staff'}</span>
          {showSchool && p.school ? <span className="caption-5 mt-1 flex items-center gap-1 text-ink-faint"><Buildings className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{p.school.name}{p.school.region && `, ${p.school.region}`}</span></span>
            : p.departments.length > 0 && <span className="caption-5 mt-1 block truncate text-ink-faint">{p.departments.map((d) => d.name).join(', ')}</span>}
          {p.why && <span className="mt-2 block"><Badge tone="ok">{p.why}</Badge></span>}
        </span>
      </Link>
      <div className="mt-3 flex justify-end"><ConnectButton p={p} size="sm" onChanged={onChanged} /></div>
    </li>
  );
}

function ConnectionLists({ data, error, onChanged }: { data: Connections | null | undefined; error: Error | null | undefined; onChanged: () => void }) {
  const toast = useToast();
  if (error) return <ErrorState error={error} onRetry={onChanged} />;
  if (!data) return <Spinner />;
  const unblock = async (id: string) => {
    try { await api.post(`/people/connections/${id}/answer`, { answer: 'unblock' }); toast('Unblocked'); onChanged(); } catch (e) { toast((e as Error).message, 'bad'); }
  };
  const group = (title: string, list: Connection[], relation: Relation) =>
    list.length > 0 && (
      <Card title={title}>
        <ul className="divide-y divide-surface-line">
          {list.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <Link to={`/app/people/${c.person.userId}`} className="flex min-w-[12rem] flex-1 items-center gap-3">
                <Avatar art name={c.person.name} src={c.person.photoUrl} size={48} />
                <span className="min-w-0"><span className="body-5 block font-semibold">{c.person.name}</span><span className="caption-5 block text-ink-soft">{[c.person.title, c.person.school?.name].filter(Boolean).join(' · ')}</span>{c.note && <span className="body-6 mt-1 block">“{c.note}”</span>}</span>
              </Link>
              {relation === 'blocked' ? <Button size="sm" variant="secondary" onClick={() => unblock(c.id)}>Unblock</Button> : <ConnectButton size="sm" p={{ ...c.person, relation, connectionId: c.id }} onChanged={onChanged} />}
            </li>
          ))}
        </ul>
      </Card>
    );
  if (!data.waiting.length && !data.asked.length && !data.connected.length && !data.blocked.length)
    return <Card><EmptyState icon={<Handshake />} title="No connections yet" description={say('Look under Other schools, and ask a teacher to connect. When they accept, you can chat.')} /></Card>;
  return <div className="space-y-4">{group('Waiting for your answer', data.waiting, 'asks_me')}{group('Connected', data.connected, 'connected')}{group('You asked', data.asked, 'asked')}{group('Blocked', data.blocked, 'blocked')}</div>;
}

// ═════════════ One person
interface Full extends PersonCard {
  here: boolean; headline: string | null; about: string | null; skills: string[]; since: string | null; staffId: string | null; phone: string | null; email: string | null; canChat: boolean; note: string | null;
  qualifications: { title: string; place: string; year: number | null }[]; experience: { role: string; place: string; from: number | null; to: number | null }[]; achievements: { title: string; year: number | null }[];
  recognitions: { id: string; title: string; reason: string; createdAt: string }[];
  counts: { connections: number; classes: number }; both: PersonCard[]; also: PersonCard[];
}

export function PersonPage() {
  const { userId } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { data: p, error, reload } = useApi<Full>(`/people/${userId}`);
  const [editing, setEditing] = useState(false);
  const [blocking, setBlocking] = useState(false);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!p) return <Spinner />;
  const mine = p.relation === 'me';
  const color = p.school?.primaryColor ?? '#2563EB';
  const empty = !p.about && !p.qualifications.length && !p.experience.length && !p.achievements.length && !p.skills.length;
  const first = p.name.replace(/^(Dr|Prof|Mr|Mrs|Ms|Rev|Sr|Fr)\.? /i, '').split(' ')[0];
  const start = Math.min(...p.experience.map((e) => e.from ?? Infinity));
  const years = Number.isFinite(start) ? new Date().getFullYear() - start : 0;
  const facts = ([
    [<Briefcase key="i" />, years, years === 1 ? 'year working' : 'years working'],
    [<BookOpen key="i" />, p.subjects.length, p.subjects.length === 1 ? 'subject' : 'subjects'],
    [<UsersThree key="i" />, p.counts.classes, p.counts.classes === 1 ? 'class' : 'classes'],
    [<Handshake key="i" />, p.counts.connections, p.counts.connections === 1 ? 'connection' : 'connections'],
  ] as [ReactNode, number, string][]).filter(([, n]) => n > 0);
  const todo = ([['one line about you', p.headline], ['about me', p.about], ['experience', p.experience.length], ['qualifications', p.qualifications.length], ['what you are good at', p.skills.length]] as [string, unknown][]).filter(([, v]) => !v).map(([k]) => k);
  const act = async (answer: 'remove' | 'block') => {
    try {
      await api.post(`/people/connections/${p.connectionId}/answer`, { answer });
      toast(answer === 'block' ? 'Blocked. You will not see each other.' : 'Connection removed');
      if (answer === 'block') navigate('/app/people?tab=connections'); else reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <button onClick={() => navigate(-1)} className="inline-flex min-h-[2.25rem] items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back</button>
      <section className="card animate-fade overflow-hidden">
        <div className="relative h-24 sm:h-32" style={{ background: `linear-gradient(115deg, ${color}, color-mix(in srgb, ${color} 55%, #101B2D))` }} aria-hidden>
          <svg className="absolute inset-0 h-full w-full opacity-[0.14]" preserveAspectRatio="xMaxYMid slice" viewBox="0 0 600 120"><g fill="none" stroke="#fff" strokeWidth="1.5">{[40, 70, 100, 130, 160].map((r) => <circle key={r} cx="520" cy="20" r={r} />)}</g></svg>
        </div>
        <div className="px-5 pb-5 sm:px-7">
          <div className="relative -mt-12 flex flex-wrap items-end justify-between gap-3 sm:-mt-14">
            <span className="rounded-full border-4 border-white bg-white">{mine ? <ProfilePhoto size={112} /> : <Avatar art name={p.name} src={p.photoUrl} size={112} />}</span>
            <div className="flex flex-wrap gap-2">{mine ? <Button onClick={() => setEditing(true)}><PencilSimple className="h-4 w-4" /> Edit profile</Button> : <ConnectButton p={p} onChanged={reload} />}</div>
          </div>
          <h1 className="heading-5 sm:heading-4 mt-3">{p.name}</h1>
          {p.titles.length > 0 && <p className="body-4 mt-1">{p.titles.join(' · ')} <SealCheck weight="fill" className="inline h-4 w-4 align-[-2px] text-brand" aria-label="Titles confirmed by the school" /></p>}
          <p className="body-6 mt-1 text-ink-soft">{p.school?.name}{p.school?.region && `, ${p.school.region}`}{p.since && ` · on Owlbrain since ${new Date(p.since).getFullYear()}`}</p>
          {p.headline && <p className="body-5 mt-3 italic text-ink-soft">“{p.headline}”</p>}
          {p.relation === 'asks_me' && p.note && <div className="mt-3"><Alert tone="brand" title={`${p.name.split(' ')[0]} wrote`}>{p.note}</Alert></div>}
          {p.departments.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{p.departments.map((d) => (p.here ? <Link key={d.id} to={`/app/departments/${d.id}`}><Badge tone="brand" className="py-1 hover:underline">{d.name}</Badge></Link> : <Badge key={d.id} tone="brand" className="py-1">{d.name}</Badge>))}</div>}
          {(p.phone || p.email) && (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-surface-line pt-4">
              {p.phone && <a href={`tel:${p.phone}`}><Button size="sm" variant="secondary"><Phone className="h-4 w-4" /> {p.phone}</Button></a>}
              {p.email && <a href={`mailto:${p.email}`}><Button size="sm" variant="secondary"><Envelope className="h-4 w-4" /> Email</Button></a>}
              {p.staffId && <Link to={`/app/staff/${p.staffId}`}><Button size="sm" variant="ghost">Staff record</Button></Link>}
            </div>
          )}
        </div>
      </section>

      {facts.length > 0 && (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {facts.map(([icon, n, label]) => (
            <div key={label} className="card flex items-center gap-3 p-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand [&>svg]:h-5 [&>svg]:w-5" aria-hidden>{icon}</span>
              <div className="flex min-w-0 flex-col-reverse"><dt className="caption-5 text-ink-soft">{say(label)}</dt><dd className="title-2 font-semibold tabular-nums">{n}</dd></div>
            </div>
          ))}
        </dl>
      )}

      {mine && todo.length > 0 && (
        <div className="flex flex-wrap items-center gap-4 rounded-2xl bg-brand-soft p-4">
          <span className="min-w-[14rem] flex-1">
            <span className="body-5 block font-semibold">Your profile is {(5 - todo.length) * 20}% ready</span>
            <span className="mt-2 block h-2 overflow-hidden rounded-full bg-white" aria-hidden><span className="block h-full rounded-full bg-brand transition-all duration-500" style={{ width: `${(5 - todo.length) * 20}%` }} /></span>
            <span className="caption-5 mt-2 block text-ink-soft">Still to add: {todo.join(', ')}</span>
          </span>
          <Button size="sm" onClick={() => setEditing(true)}>Add now</Button>
        </div>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {p.about && <Card title="About"><p className="body-5 whitespace-pre-line p-5">{p.about}</p></Card>}
          {p.experience.length > 0 && <Timeline title="Experience" icon={<Briefcase />} rows={p.experience.map((e) => ({ a: e.role, b: e.place, c: e.from ? `${e.from} to ${e.to ?? 'now'}` : e.to ? `Until ${e.to}` : null }))} />}
          {p.qualifications.length > 0 && <Timeline title="Qualifications" icon={<GraduationCap />} rows={p.qualifications.map((e) => ({ a: e.title, b: e.place, c: e.year ? String(e.year) : null }))} />}
          {!mine && empty && !p.recognitions.length && <Card><EmptyState icon={<IdentificationCard />} title={`${first} has not written a profile yet`} description={p.canChat ? 'Say hello in chat instead.' : undefined} /></Card>}
        </div>
        <div className="space-y-5">
          {p.subjects.length > 0 && <Card title="Teaches"><p className="flex flex-wrap gap-2 p-5">{p.subjects.map((s) => <Badge key={s} tone="brand" className="py-1">{s}</Badge>)}</p></Card>}
          {p.recognitions.length > 0 && (
            <Card title="Recognised by the school">
              <ul className="divide-y divide-surface-line">{p.recognitions.map((r) => <li key={r.id} className="flex gap-3 px-5 py-3"><Medal weight="fill" className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" /><span><span className="body-5 block font-semibold">{r.title}</span><span className="caption-5 block text-ink-soft">{r.reason}</span><span className="caption-5 block text-ink-faint">{fmtDate(r.createdAt, { month: 'short', year: 'numeric' })}</span></span></li>)}</ul>
            </Card>
          )}
          {p.achievements.length > 0 && <Timeline title="Achievements" icon={<Trophy />} rows={p.achievements.map((e) => ({ a: e.title, b: '', c: e.year ? String(e.year) : null }))} />}
          {p.skills.length > 0 && <Card title="Good at"><p className="flex flex-wrap gap-2 p-5">{p.skills.map((s) => <Badge key={s} className="py-1">{s}</Badge>)}</p></Card>}
          <Faces title="You both know" people={p.both} />
          <Faces title={p.here ? 'Works with' : `Also at ${p.school?.name ?? 'this school'}`} people={p.also} />
          {p.relation === 'connected' && <div className="flex flex-wrap gap-2"><Button size="sm" variant="ghost" onClick={() => act('remove')}>Remove connection</Button><Button size="sm" variant="ghost" onClick={() => setBlocking(true)}><Prohibit className="h-4 w-4" /> Block</Button></div>}
        </div>
      </div>
      {editing && <EditProfile onClose={() => setEditing(false)} onSaved={reload} />}
      <Modal open={blocking} onClose={() => setBlocking(false)} title={`Block ${p.name}?`}>
        <p className="body-5 text-ink-soft">You will not see each other, and your chat closes. They are not told. You can undo this under Connections.</p>
        <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setBlocking(false)}>Cancel</Button><Button variant="danger" onClick={() => act('block')}>Block</Button></div>
      </Modal>
    </div>
  );
}

function Faces({ title, people }: { title: string; people: PersonCard[] }) {
  if (!people.length) return null;
  return (
    <Card title={title}>
      <ul className="p-2">
        {people.map((x) => (
          <li key={x.userId}>
            <Link to={`/app/people/${x.userId}`} className="flex items-center gap-3 rounded-xl p-2.5 transition duration-200 hover:bg-surface-sunken">
              <Avatar art name={x.name} src={x.photoUrl} size={40} />
              <span className="min-w-0"><span className="body-5 block truncate font-semibold">{x.name}</span><span className="caption-5 block truncate text-ink-soft">{x.title ?? 'Staff'}</span></span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Timeline({ title, icon, rows }: { title: string; icon: ReactNode; rows: { a: string; b: string; c: string | null }[] }) {
  return (
    <Card title={title}>
      <ul className="divide-y divide-surface-line">
        {rows.map((r, i) => (
          <li key={i} className="flex gap-3 px-5 py-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-sunken text-ink-soft [&>svg]:h-5 [&>svg]:w-5" aria-hidden>{icon}</span>
            <span className="min-w-0"><span className="body-5 block font-semibold">{r.a}</span>{r.b && <span className="body-6 block text-ink-soft">{r.b}</span>}{r.c && <span className="caption-5 block text-ink-faint">{r.c}</span>}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ═════════════ Editing my own
interface Mine {
  available: boolean; card: PersonCard; onStaffList: boolean; confirmsTitles: boolean; schoolListed: boolean; titleRequests: { id: string; title: string; status: 'asked' | 'confirmed' | 'declined' }[];
  profile: { headline: string; about: string; qualifications: Full['qualifications']; experience: Full['experience']; achievements: Full['achievements']; skills: string[]; visibleToSchools: boolean };
}
const num = (v: string) => (v.replace(/\D/g, '').slice(0, 4) ? Number(v.replace(/\D/g, '').slice(0, 4)) : null);

function EditProfile({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { data, error, reload } = useApi<Mine>('/people/me/profile');
  const [f, setF] = useState<Mine['profile'] | null>(null);
  const [skill, setSkill] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState<'save' | 'title' | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { if (data?.available && !f) setF(data.profile); }, [data, f]);
  const save = async () => {
    setBusy('save');
    setErr(null);
    try {
      // A row someone added and left empty is not a mistake: drop it.
      const full = { ...f!, qualifications: f!.qualifications.filter((q) => q.title.trim()), experience: f!.experience.filter((e) => e.role.trim()), achievements: f!.achievements.filter((a) => a.title.trim()) };
      await api.put('/people/me/profile', { headline: full.headline, about: full.about, qualifications: full.qualifications, experience: full.experience, achievements: full.achievements, skills: full.skills, visibleToSchools: full.visibleToSchools });
      toast('Profile saved');
      onSaved();
      onClose();
    } catch (e) {
      setErr(e);
      top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } finally {
      setBusy(null);
    }
  };
  const ask = async () => {
    setBusy('title');
    try {
      const r = await api.post<{ status: string }>('/people/me/titles', { title });
      toast(r.status === 'confirmed' ? 'Title added' : 'Sent to the school office to confirm');
      setTitle('');
      reload();
      onSaved();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const drop = async (id: string) => {
    try { await api.del(`/people/me/titles/${id}`); reload(); onSaved(); } catch (e) { toast((e as Error).message, 'bad'); }
  };
  const addSkill = () => {
    const s = skill.trim();
    if (s && f && !f.skills.includes(s) && f.skills.length < 20) setF({ ...f, skills: [...f.skills, s] });
    setSkill('');
  };
  const row = <K extends 'qualifications' | 'experience' | 'achievements'>(k: K, i: number, patch: Partial<Mine['profile'][K][number]>) => setF({ ...f!, [k]: f![k].map((x, n) => (n === i ? { ...x, ...patch } : x)) });
  const remove = (k: 'qualifications' | 'experience' | 'achievements', i: number) => setF({ ...f!, [k]: (f![k] as unknown[]).filter((_, n) => n !== i) } as Mine['profile']);
  const bin = (label: string, onClick: () => void) => <button type="button" onClick={onClick} aria-label={label} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-faint hover:bg-red-50 hover:text-bad"><Trash className="h-4 w-4" /></button>;
  const section = (label: string, add: () => void, what: string, children: ReactNode) => (
    <div><div className="mb-2 flex items-center justify-between"><p className="label mb-0">{label}</p><Button size="sm" variant="ghost" onClick={add}><Plus className="h-4 w-4" /> {what}</Button></div><div className="space-y-2">{children}</div></div>
  );
  return (
    <Modal open onClose={onClose} title="Edit my profile" wide>
      {error ? <Alert tone="bad">{error.message}</Alert> : !f || !data ? <Spinner /> : (
        <div className="space-y-6" ref={top}>
          {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
          <div className="rounded-xl bg-surface-sunken p-4">
            <p className="label">My titles</p>
            <p className="caption-5 text-ink-soft">These come from your school, so people can trust them.</p>
            <p className="mt-2 flex flex-wrap gap-1.5">{data.card.titles.map((x) => <Badge key={x} tone="brand" className="py-1"><SealCheck weight="fill" className="h-3.5 w-3.5" /> {x}</Badge>)}</p>
            {data.titleRequests.filter((r) => r.status !== 'confirmed' || data.card.titles.includes(r.title)).map((r) => (
              <p key={r.id} className="body-6 mt-2 flex items-center justify-between gap-2"><span>{r.title} <Badge tone={r.status === 'asked' ? 'warn' : r.status === 'confirmed' ? 'ok' : 'bad'}>{r.status === 'asked' ? 'Waiting for the school' : r.status === 'confirmed' ? 'Confirmed' : 'Not confirmed'}</Badge></span><button type="button" onClick={() => drop(r.id)} className="caption-4 min-h-[2rem] px-2 text-ink-soft hover:text-bad">Remove</button></p>
            ))}
            {data.onStaffList && (
              <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim()) ask(); }}>
                <Input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} placeholder="Director of Studies" aria-label="Another title" />
                <Button variant="secondary" type="submit" className="shrink-0" loading={busy === 'title'} disabled={title.trim().length < 2}>{data.confirmsTitles ? 'Add' : 'Ask for it'}</Button>
              </form>
            )}
          </div>
          <Field label="In one line" error={fieldError(err, 'headline')} hint="What you care about, in your own words"><Input value={f.headline} maxLength={120} onChange={(e) => setF({ ...f, headline: e.target.value })} placeholder="I help children fall in love with reading" /></Field>
          <Field label="About me" error={fieldError(err, 'about')}><textarea className="input min-h-[7rem] py-2" value={f.about} maxLength={1500} onChange={(e) => setF({ ...f, about: e.target.value })} placeholder="How long you have taught, what you run, what you can help others with." /></Field>
          {section('Experience', () => setF({ ...f, experience: [...f.experience, { role: '', place: '', from: null, to: null }] }), 'Add', f.experience.map((e, i) => (
            <div key={i} className="flex gap-1 rounded-xl border border-surface-line p-2">
              <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_5rem_5rem]">
                <Input className="col-span-2 sm:col-span-1" aria-label="Job" placeholder="Job" value={e.role} onChange={(x) => row('experience', i, { role: x.target.value })} />
                <Input className="col-span-2 sm:col-span-1" aria-label="School" placeholder="School" value={e.place} onChange={(x) => row('experience', i, { place: x.target.value })} />
                <Input aria-label="From year" placeholder="From" inputMode="numeric" value={e.from ?? ''} onChange={(x) => row('experience', i, { from: num(x.target.value) })} />
                <Input aria-label="To year" placeholder="Now" inputMode="numeric" value={e.to ?? ''} onChange={(x) => row('experience', i, { to: num(x.target.value) })} />
              </div>
              {bin('Remove this job', () => remove('experience', i))}
            </div>
          )))}
          {section('Qualifications', () => setF({ ...f, qualifications: [...f.qualifications, { title: '', place: '', year: null }] }), 'Add', f.qualifications.map((e, i) => (
            <div key={i} className="flex gap-1 rounded-xl border border-surface-line p-2">
              <div className="grid flex-1 gap-2 sm:grid-cols-[1fr_1fr_5rem]">
                <Input aria-label="Qualification" placeholder="Bachelor of Education" value={e.title} onChange={(x) => row('qualifications', i, { title: x.target.value })} />
                <Input aria-label="Where" placeholder="University or college" value={e.place} onChange={(x) => row('qualifications', i, { place: x.target.value })} />
                <Input aria-label="Year" placeholder="Year" inputMode="numeric" value={e.year ?? ''} onChange={(x) => row('qualifications', i, { year: num(x.target.value) })} />
              </div>
              {bin('Remove this qualification', () => remove('qualifications', i))}
            </div>
          )))}
          {section('Achievements', () => setF({ ...f, achievements: [...f.achievements, { title: '', year: null }] }), 'Add', f.achievements.map((e, i) => (
            <div key={i} className="flex gap-1 rounded-xl border border-surface-line p-2">
              <div className="grid flex-1 grid-cols-[1fr_5rem] gap-2">
                <Input aria-label="Achievement" placeholder="County drama festival, first place" value={e.title} onChange={(x) => row('achievements', i, { title: x.target.value })} />
                <Input aria-label="Year" placeholder="Year" inputMode="numeric" value={e.year ?? ''} onChange={(x) => row('achievements', i, { year: num(x.target.value) })} />
              </div>
              {bin('Remove this achievement', () => remove('achievements', i))}
            </div>
          )))}
          <div>
            <p className="label">Good at</p>
            {f.skills.length > 0 && <p className="mb-2 flex flex-wrap gap-1.5">{f.skills.map((s) => <button key={s} type="button" onClick={() => setF({ ...f, skills: f.skills.filter((x) => x !== s) })} className="caption-4 min-h-[2rem] rounded-full bg-navy/5 px-3 hover:bg-red-50 hover:text-bad" aria-label={`Remove ${s}`}>{s} ×</button>)}</p>}
            <div className="flex gap-2"><Input value={skill} maxLength={40} onChange={(e) => setSkill(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSkill(); } }} placeholder="Drama, coding club, football" aria-label="Something you are good at" /><Button variant="secondary" className="shrink-0" onClick={addSkill}>Add</Button></div>
          </div>
          <div className="rounded-xl border border-surface-line p-4">
            <Toggle checked={f.visibleToSchools} onChange={(v) => setF({ ...f, visibleToSchools: v })} label="Other schools can find me" description={say`Teachers at other schools see this page and can ask to connect. Your phone and email stay private.${data.schoolListed ? '' : ' This starts working once your school joins the Network.'}`} />
          </div>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy === 'save'} onClick={save}>Save profile</Button></div>
        </div>
      )}
    </Modal>
  );
}

/** For the school office: titles people have asked for. Shown on the Staff page and Home. */
export function TitleRequests() {
  const toast = useToast();
  const { can } = useAuth();
  const { data, reload } = useApi<{ id: string; title: string; name: string; jobTitle: string; userId: string | null }[]>(can('staff.manage') ? '/people/titles/asked' : null, { live: true });
  if (!data?.length) return null;
  const answer = async (id: string, yes: boolean) => {
    try { await api.post(`/people/titles/${id}/answer`, { yes }); toast(yes ? 'Title confirmed' : 'Not confirmed'); reload(); } catch (e) { toast((e as Error).message, 'bad'); }
  };
  return (
    <Card className="mb-5" title="Titles to confirm" subtitle="They show beside the person’s name once you say yes">
      <ul className="divide-y divide-surface-line">
        {data.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <span className="min-w-[12rem] flex-1"><span className="body-5 block font-semibold">{r.name}: {r.title}</span><span className="caption-5 block text-ink-soft">Now: {r.jobTitle}</span></span>
            <span className="flex gap-2"><Button size="sm" onClick={() => answer(r.id, true)}><Check className="h-4 w-4" /> Confirm</Button><Button size="sm" variant="secondary" onClick={() => answer(r.id, false)}>No</Button></span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
