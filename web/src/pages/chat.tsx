import { say } from '../lib/say';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { BellSlash, Camera, ChatsCircle, Compass, File as FileIcon, Flag, Handshake, MagnifyingGlass, Megaphone, NotePencil, UserPlus, UsersThree } from '@phosphor-icons/react';
import { Alert, Avatar, Badge, Button, EmptyState, Field, Input, Modal, Skeleton, Spinner, Toggle, useToast } from '../components/ui';
import { Conversation, reasonText } from '../components/chat/Conversation';
import { Face, PeoplePicker, shortTime, Tick, useActive, type ThreadRow } from '../components/chat/parts';
import { usePolling } from '../components/network/common';
import { NotReady } from './departments';
import { api, fieldError } from '../lib/api';
import { useApi } from '../lib/hooks';

/**
 * Chat for staff.
 *   /app/chat                     all chats
 *   /app/chat?c=<id>              one chat (&m=<message> jumps to a message)
 *   /app/chat?with=<person>       opens or starts the chat with a person
 *   /app/chat?department=<id>     the department's group
 */
type Filter = 'all' | 'unread' | 'groups' | 'schools';
interface List { available: boolean; threads: ThreadRow[]; reports: number; canReview: boolean }

export function ChatPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const active = useActive();
  const [params, setParams] = useSearchParams();
  const id = params.get('c');
  const focus = params.get('m');
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [starting, setStarting] = useState<null | 'menu' | 'direct' | 'group' | 'channel' | 'find' | 'reports'>(null);
  const load = useCallback(() => api.get<List>('/chat/threads').then((l) => { setList(l); setError(null); }, (e) => setList((old) => { if (!old) setError(e); return old; })), []);
  useEffect(() => void load(), [load]);
  usePolling(load, active ? 4000 : 15000, !!list?.available);

  const go = useCallback((c: string | null, m?: string) => setParams(c ? { c, ...(m ? { m } : {}) } : {}, { replace: !!id === !!c }), [setParams, id]);
  // Links from a profile or a department page.
  const asked = useRef<string | null>(null);
  useEffect(() => {
    const who = params.get('with');
    const dep = params.get('department');
    const key = who ?? dep;
    if (!key || asked.current === key) return;
    asked.current = key;
    (who ? api.post<{ id: string }>('/chat/direct', { userId: who }) : api.get<{ id: string }>(`/chat/department/${dep}`)).then(
      (r) => { setParams({ c: r.id }, { replace: true }); void load(); },
      (e) => { toast((e as Error).message, 'bad'); setParams({}, { replace: true }); },
    );
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const word = q.trim().toLowerCase();
  const [found, setFound] = useState<{ id: string; threadId: string; body: string; createdAt: string; by: string }[]>([]);
  useEffect(() => {
    if (word.length < 2) return setFound([]);
    let on = true;
    const t = setTimeout(() => api.get<typeof found>(`/chat/search?q=${encodeURIComponent(word)}`).then((r) => on && setFound(r), () => {}), 300);
    return () => { on = false; clearTimeout(t); };
  }, [word]);

  if (error) return <div className="card p-6"><Alert tone="bad">{error.message}</Alert></div>;
  if (list && !list.available) return <NotReady what="Chat" />;
  const rows = (list?.threads ?? []).filter((t) => (!word || t.title.toLowerCase().includes(word) || t.subtitle?.toLowerCase().includes(word)) && (filter === 'all' || (filter === 'unread' ? t.unread > 0 || t.asking > 0 : filter === 'groups' ? t.kind !== 'direct' : t.crossSchool)));
  const filters: [Filter, string][] = [['all', 'All'], ['unread', 'Unread'], ['groups', 'Groups'], ...(list?.threads.some((t) => t.crossSchool) ? [['schools', 'Other schools'] as [Filter, string]] : [])];
  const pick = (t: ThreadRow) => { sessionStorage.setItem(`chat.unread.${t.id}`, String(t.unread)); go(t.id); };
  return (
    <div className={clsx('card overflow-hidden lg:grid lg:h-[calc(100dvh-8rem)] lg:min-h-[30rem] lg:grid-cols-[22rem_1fr]', 'min-h-[60vh]')}>
      <section className="flex min-h-0 flex-col border-surface-line lg:border-r" aria-label="Chats">
        <div className="space-y-3 border-b border-surface-line p-4">
          <div className="flex items-center justify-between gap-2">
            <h1 className="heading-5">Chat</h1>
            <span className="flex gap-1.5">
              {list?.canReview && list.reports > 0 && <Button size="sm" variant="secondary" onClick={() => setStarting('reports')}><Flag weight="fill" className="h-4 w-4 text-bad" /> {list.reports}<span className="sr-only"> reports to look at</span></Button>}
              <Link to="/app/people?tab=others"><Button size="sm" variant="secondary"><UserPlus className="h-4 w-4" /> Connect</Button></Link>
              <Button size="sm" onClick={() => setStarting('menu')}><NotePencil className="h-4 w-4" /> New</Button>
            </span>
          </div>
          <div className="relative">
            <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" placeholder="Search chats and messages" aria-label="Search chats and messages" />
          </div>
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">{filters.map(([k, l]) => <button key={k} onClick={() => setFilter(k)} aria-pressed={filter === k} className={clsx('caption-4 min-h-[2rem] whitespace-nowrap rounded-full px-3 transition', filter === k ? 'bg-brand text-white' : 'bg-navy/5 text-ink-soft hover:text-ink')}>{l}</button>)}</div>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {!list && [0, 1, 2, 3, 4].map((i) => <li key={i} className="flex gap-3 p-4"><Skeleton className="h-12 w-12 rounded-full" /><div className="flex-1 space-y-2 pt-1"><Skeleton className="h-3 w-1/2" /><Skeleton className="h-3 w-3/4" /></div></li>)}
          {rows.map((t) => (
            <li key={t.id}>
              <button onClick={() => pick(t)} aria-current={t.id === id} className={clsx('flex w-full items-center gap-3 px-4 py-3 text-left transition duration-200', t.id === id ? 'bg-brand-soft' : 'hover:bg-surface-sunken')}>
                <Face t={t} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2"><span className={clsx('body-5 min-w-0 flex-1 truncate', t.unread ? 'font-bold' : 'font-semibold')}>{t.title}</span>{t.last && <span className={clsx('shrink-0 text-[11px]', t.unread && !t.muted ? 'font-semibold text-growth' : 'text-ink-faint')}>{shortTime(t.lastAt)}</span>}</span>
                  {t.subtitle && <span className="block truncate text-[11px] leading-tight text-ink-faint">{t.subtitle}</span>}
                  <span className="mt-0.5 flex items-center gap-1">
                    {t.typing.length ? <span className="caption-4 min-w-0 flex-1 truncate text-growth">{t.kind === 'direct' ? 'typing…' : `${t.typing[0]} is typing…`}</span> : (
                      <>
                        {t.last?.mine && !t.last.note && <Tick at={t.last.createdAt} ticks={t.ticks} light />}
                        {t.last?.file === 'photo' && <Camera className="h-4 w-4 shrink-0 text-ink-faint" />}{t.last?.file === 'file' && <FileIcon className="h-4 w-4 shrink-0 text-ink-faint" />}
                        <span className={clsx('caption-5 min-w-0 flex-1 truncate', t.unread ? 'text-ink' : 'text-ink-soft')}>{t.last ? `${t.last.by && !t.last.mine ? `${t.last.by}: ` : ''}${t.last.text}` : t.kind === 'direct' ? 'Say hello' : 'No messages yet'}</span>
                      </>
                    )}
                    {t.muted && <BellSlash className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-label="Muted" />}
                    {t.asking > 0 && <Badge tone="brand">{t.asking} asking</Badge>}
                    {t.unread > 0 && <span className={clsx('flex h-5 min-w-[1.25rem] shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white', t.muted ? 'bg-ink-faint' : 'bg-growth')} aria-label={`${t.unread} unread`}>{t.unread > 99 ? '99+' : t.unread}</span>}
                  </span>
                </span>
              </button>
            </li>
          ))}
          {found.length > 0 && <li className="eyebrow px-4 pb-1 pt-4 text-ink-faint">Messages</li>}
          {found.map((m) => {
            const t = list?.threads.find((x) => x.id === m.threadId);
            return <li key={m.id}><button onClick={() => go(m.threadId, m.id)} className="block w-full px-4 py-2.5 text-left hover:bg-surface-sunken"><span className="flex items-baseline gap-2"><span className="caption-3 min-w-0 flex-1 truncate">{t?.title}</span><span className="text-[11px] text-ink-faint">{shortTime(m.createdAt)}</span></span><span className="caption-5 line-clamp-2 text-ink-soft">{m.by}: {m.body}</span></button></li>;
          })}
          {list && !rows.length && !found.length && <li><EmptyState icon={<ChatsCircle />} title={word ? 'Nothing found' : filter === 'unread' ? 'You are up to date' : 'No chats yet'} description={word || filter === 'unread' ? undefined : 'Start one with a colleague.'} action={!word && filter !== 'unread' ? <Button size="sm" onClick={() => setStarting('direct')}>Start a chat</Button> : undefined} /></li>}
        </ul>
      </section>

      {/* On a phone an open chat takes the whole screen. */}
      <section className={clsx(id ? 'fixed inset-0 z-40 bg-white lg:static lg:z-auto' : 'hidden lg:block', 'min-h-0 min-w-0')} aria-label="Conversation">
        {id ? <Conversation key={`${id}${focus ?? ''}`} id={id} focusId={focus} onBack={() => go(null)} onChanged={load} onGone={() => { go(null); void load(); }} /> : (
          <div className="chat-paper flex h-full flex-col items-center justify-center p-8 text-center">
            <span className="mb-4 rounded-full bg-white p-5 text-brand shadow-card"><ChatsCircle weight="duotone" className="h-10 w-10" /></span>
            <p className="title-2 font-semibold">Pick a chat, or start a new one</p>
            <p className="body-6 mt-1 max-w-sm text-ink-soft">{say('Colleagues can chat straight away. For teachers at other schools, connect with them first.')}</p>
            <Link to="/app/people?tab=others" className="mt-4"><Button variant="secondary"><UserPlus className="h-4 w-4" /> {say('Find teachers')}</Button></Link>
          </div>
        )}
      </section>

      <Modal open={starting === 'menu'} onClose={() => setStarting(null)} title="New">
        <div className="space-y-2">
          <Choice icon={<UserPlus />} title="Chat with someone" text="A colleague, or a person you are connected with" onClick={() => setStarting('direct')} />
          <Choice icon={<Handshake />} title={say('Find a teacher at another school')} text="Ask to connect. When they say yes, you can chat." onClick={() => navigate('/app/people?tab=others')} />
          <Choice icon={<UsersThree />} title="Group" text="Everyone can write. Only people you add can see it." onClick={() => setStarting('group')} />
          <Choice icon={<Megaphone />} title="Channel" text="For notices. Only admins write; others read and react." onClick={() => setStarting('channel')} />
          <Choice icon={<Compass />} title="Find a group to join" text="Groups in your school that accept requests" onClick={() => setStarting('find')} />
        </div>
      </Modal>
      <Modal open={starting === 'direct'} onClose={() => setStarting(null)} title="Chat with">
        <PeoplePicker chosen={new Set()} onChange={() => {}} single={async (p) => { try { const r = await api.post<{ id: string }>('/chat/direct', { userId: p.userId }); setStarting(null); go(r.id); void load(); } catch (e) { toast((e as Error).message, 'bad'); } }} />
        <p className="caption-5 mt-3 text-ink-soft">{say('Looking for a teacher at another school? ')}<Link to="/app/people?tab=others" className="font-semibold text-brand">Find and connect</Link></p>
      </Modal>
      {(starting === 'group' || starting === 'channel') && <NewGroup kind={starting} onClose={() => setStarting(null)} onMade={(g) => { setStarting(null); go(g); void load(); }} />}
      {starting === 'find' && <FindGroups onClose={() => setStarting(null)} />}
      {starting === 'reports' && <Reports onClose={() => { setStarting(null); void load(); }} />}
    </div>
  );
}

function Choice({ icon, title, text, onClick }: { icon: JSX.Element; title: string; text: string; onClick: () => void }) {
  return <button onClick={onClick} className="flex w-full items-center gap-4 rounded-2xl border border-surface-line p-4 text-left transition duration-300 ease-out hover:border-brand/40 hover:bg-brand-soft"><span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand [&>svg]:h-6 [&>svg]:w-6">{icon}</span><span><span className="title-4 block font-semibold">{title}</span><span className="caption-5 block text-ink-soft">{text}</span></span></button>;
}

function NewGroup({ kind, onClose, onMade }: { kind: 'group' | 'channel'; onClose: () => void; onMade: (id: string) => void }) {
  const [title, setTitle] = useState('');
  const [about, setAbout] = useState('');
  const [chosen, setChosen] = useState(new Set<string>());
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const make = async () => {
    setBusy(true);
    setErr(null);
    try { onMade((await api.post<{ id: string }>('/chat/groups', { kind, title, about: about || null, userIds: [...chosen], openToAsk: ask })).id); } catch (e) { setErr(e); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={kind === 'group' ? 'New group' : 'New channel'}>
      <div className="space-y-4">
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Name" error={fieldError(err, 'title')}><Input autoFocus value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'group' ? say('Grade 9 teachers') : 'Games fixtures'} /></Field>
        <Field label="What it is for (optional)"><Input value={about} maxLength={300} onChange={(e) => setAbout(e.target.value)} /></Field>
        <div><p className="label">People{chosen.size > 0 && ` (${chosen.size})`}</p><PeoplePicker chosen={chosen} onChange={setChosen} /></div>
        <Toggle checked={ask} onChange={setAsk} label="Colleagues can ask to join" description="They see the name only. You say yes or no." />
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={title.trim().length < 2 || !chosen.size} onClick={make}>Make {kind}</Button></div>
      </div>
    </Modal>
  );
}

function FindGroups({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const { data, reload } = useApi<{ id: string; kind: string; title: string; about: string | null; asked: boolean; people: number }[]>('/chat/discover');
  const ask = async (id: string) => { try { await api.post(`/chat/threads/${id}/ask`); toast('Asked. An admin will answer.'); reload(); } catch (e) { toast((e as Error).message, 'bad'); } };
  return (
    <Modal open onClose={onClose} title="Groups you can ask to join">
      {!data ? <Spinner /> : !data.length ? <EmptyState icon={<Compass />} title="None right now" description="When someone makes a group that accepts requests, it shows here." /> : (
        <ul className="divide-y divide-surface-line">{data.map((g) => <li key={g.id} className="flex items-center gap-3 py-3"><Face t={{ kind: g.kind as 'group', title: g.title, photoUrl: null, departmentId: null, online: false }} size={44} /><span className="min-w-0 flex-1"><span className="body-5 block font-semibold">{g.title}</span><span className="caption-5 block text-ink-soft">{[g.about, `${g.people} people`].filter(Boolean).join(' · ')}</span></span>{g.asked ? <Badge tone="warn">Asked</Badge> : <Button size="sm" onClick={() => ask(g.id)}>Ask to join</Button>}</li>)}</ul>
      )}
    </Modal>
  );
}

interface Report { id: string; reason: string; details: string | null; status: string; by: string | null; handledBy: string | null; createdAt: string; copy: { id: string; by: string; school: string | null; body: string; createdAt: string; reported: boolean }[] }
function Reports({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const { data, error, reload } = useApi<Report[]>('/chat/reports');
  const act = async (id: string, action: 'handled' | 'remove') => { try { await api.post(`/chat/reports/${id}`, { action }); toast(action === 'remove' ? 'Message removed' : 'Marked as dealt with'); reload(); } catch (e) { toast((e as Error).message, 'bad'); } };
  return (
    <Modal open onClose={onClose} title="Reported messages" wide>
      {error ? <Alert tone="bad">{error.message}</Alert> : !data ? <Spinner /> : !data.length ? <EmptyState icon={<Flag />} title="No reports" /> : (
        <div className="space-y-4">
          <p className="caption-5 text-ink-soft">You see the reported message and up to ten before it. You cannot open the rest of the chat.</p>
          {data.map((r) => (
            <article key={r.id} className="rounded-2xl border border-surface-line p-4">
              <div className="flex flex-wrap items-center justify-between gap-2"><p className="body-5 font-semibold">{reasonText(r.reason)}</p><Badge tone={r.status === 'open' ? 'warn' : 'ok'}>{r.status === 'open' ? 'Waiting' : r.status === 'removed' ? 'Message removed' : 'Dealt with'}</Badge></div>
              <p className="caption-5 text-ink-soft">Reported by {r.by ?? 'someone'}, {shortTime(r.createdAt)}{r.handledBy && ` · answered by ${r.handledBy}`}</p>
              {r.details && <p className="body-6 mt-2">“{r.details}”</p>}
              <ul className="mt-3 max-h-56 space-y-1.5 overflow-y-auto rounded-xl bg-surface-sunken p-3">{r.copy.map((m) => <li key={m.id} className={clsx('rounded-lg px-3 py-1.5', m.reported ? 'bg-red-50 ring-1 ring-red-200' : 'bg-white')}><span className="caption-3">{m.by}</span> <span className="caption-5 text-ink-faint">{m.school}</span><span className="body-6 block">{m.body}</span></li>)}</ul>
              {r.status === 'open' && <div className="mt-3 flex justify-end gap-2"><Button size="sm" variant="secondary" onClick={() => act(r.id, 'handled')}>Dealt with</Button><Button size="sm" variant="danger" onClick={() => act(r.id, 'remove')}>Remove message</Button></div>}
            </article>
          ))}
        </div>
      )}
    </Modal>
  );
}
