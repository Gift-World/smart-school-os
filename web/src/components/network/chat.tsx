import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { clsx } from 'clsx';
import {
  ArrowLeft,
  Check,
  Checks,
  ChatsCircle,
  DotsThreeVertical,
  Flag,
  MagnifyingGlass,
  NotePencil,
  PaperPlaneRight,
  Prohibit,
  SignOut,
  UsersThree,
  LockSimple,
  HandWaving,
  Circle,
} from '@phosphor-icons/react';
import { api } from '../../lib/api';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, Skeleton, useToast } from '../ui';
import { ago, SchoolMark, usePolling } from './common';
import { ReportModal } from './feed';

export interface ThreadMember {
  institutionId: string;
  userId: string;
  name: string;
  title: string | null;
  school: { id: string; name: string; primaryColor: string } | null;
  lastReadAt: string | null;
  isMe: boolean;
}
export interface Thread {
  id: string;
  kind: 'direct' | 'group';
  title: string;
  subtitle: string;
  status: 'request' | 'active' | 'declined' | 'blocked';
  incomingRequest: boolean;
  blockedByYou: boolean;
  lastMessageAt: string;
  unread: number;
  last: { body: string; createdAt: string; mine: boolean; authorName: string | null } | null;
  members: ThreadMember[];
}
interface Message {
  id: string;
  body: string;
  createdAt: string;
  mine: boolean;
  author?: { name: string; school: string | null };
  pending?: boolean;
  failed?: boolean;
}

function useMedia(query: string) {
  const get = () => typeof window !== 'undefined' && window.matchMedia(query).matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    const m = window.matchMedia(query);
    const f = () => setOn(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [query]);
  return on;
}

const THREAD_POLL_MS = 10_000;
const MESSAGE_POLL_MS = 5_000;

export function ChatTab({ threadId, onSelect, onUnread }: { threadId: string | null; onSelect: (id: string | null) => void; onUnread?: () => void }) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [q, setQ] = useState('');
  const [composing, setComposing] = useState(false);
  const load = useCallback(() => api.get<Thread[]>('/network/chat/threads').then((t) => { setThreads(t); setError(null); }, setError), []);
  useEffect(() => {
    load();
  }, [load]);
  usePolling(load, THREAD_POLL_MS);

  const desktop = useMedia('(min-width: 1024px)');
  const changed = useCallback(() => {
    load();
    onUnread?.();
  }, [load, onUnread]);
  const active = threads?.find((t) => t.id === threadId) ?? null;
  const filtered = threads?.filter((t) => !q || `${t.title} ${t.subtitle}`.toLowerCase().includes(q.toLowerCase()));
  const requests = filtered?.filter((t) => t.incomingRequest) ?? [];
  const rest = filtered?.filter((t) => !t.incomingRequest) ?? [];

  if (error && !threads) return <ErrorState error={error} onRetry={load} />;
  return (
    <div className="card overflow-hidden lg:grid lg:h-[calc(100dvh-15rem)] lg:min-h-[520px] lg:grid-cols-[340px_1fr]">
      {/* Thread list */}
      <div className="flex min-h-[420px] flex-col border-surface-line lg:min-h-0 lg:border-r">
        <div className="flex items-center gap-2 border-b border-surface-line p-3">
          <div className="relative flex-1">
            <MagnifyingGlass className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" className="h-10 rounded-full pl-9" aria-label="Search conversations" />
          </div>
          <Button size="md" className="h-10 w-10 shrink-0 rounded-full !px-0" onClick={() => setComposing(true)} aria-label="New message" title="New message">
            <NotePencil className="h-5 w-5" />
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto">
          {!threads ? (
            <div className="space-y-1 p-2">{[0, 1, 2, 3].map((i) => <div key={i} className="flex items-center gap-3 p-2"><Skeleton className="h-12 w-12 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-3 w-32" /><Skeleton className="h-3 w-48" /></div></div>)}</div>
          ) : threads.length === 0 ? (
            <EmptyState icon={<ChatsCircle />} title="No conversations yet" description="Message a head teacher you met in the feed or the directory. Connected schools can chat right away." action={<Button onClick={() => setComposing(true)}>Start a conversation</Button>} />
          ) : (
            <>
              {requests.length > 0 && (
                <div className="border-b border-surface-line">
                  <p className="eyebrow px-4 pb-1 pt-3 text-brand">Message requests · {requests.length}</p>
                  {requests.map((t) => <ThreadRow key={t.id} t={t} active={t.id === threadId} onClick={() => onSelect(t.id)} />)}
                </div>
              )}
              {rest.map((t) => <ThreadRow key={t.id} t={t} active={t.id === threadId} onClick={() => onSelect(t.id)} />)}
              {filtered?.length === 0 && <p className="caption-5 p-6 text-center text-ink-faint">No chats match “{q}”.</p>}
            </>
          )}
        </div>
        <p className="caption-5 flex items-center justify-center gap-1.5 border-t border-surface-line p-2.5 text-ink-faint"><LockSimple className="h-3.5 w-3.5" /> Only people in a conversation can read it</p>
      </div>

      {/* Conversation: inline on large screens, full screen on phones (one instance, one poller) */}
      {desktop ? (
        <div className="flex min-h-0">
          {active ? (
            <Conversation key={active.id} thread={active} onBack={() => onSelect(null)} onChanged={changed} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center bg-surface-sunken p-8 text-center">
              <span className="rounded-3xl bg-white p-4 text-brand shadow-card"><ChatsCircle weight="duotone" className="h-10 w-10" /></span>
              <p className="title-2 mt-4 font-semibold">Talk to heads across the network</p>
              <p className="body-6 mt-1 max-w-sm text-ink-soft">Pick a conversation, or start one with a school you’d like to learn from. Messages refresh every few seconds while you’re here.</p>
              <Button className="mt-4" onClick={() => setComposing(true)}><NotePencil className="h-4 w-4" /> New message</Button>
            </div>
          )}
        </div>
      ) : (
        active && (
          <div className="fixed inset-0 z-40 flex animate-fade flex-col bg-white">
            <Conversation key={active.id} thread={active} onBack={() => onSelect(null)} onChanged={changed} />
          </div>
        )
      )}
      <NewConversation open={composing} onClose={() => setComposing(false)} onStarted={(id) => { setComposing(false); load().then(() => onSelect(id)); }} />
    </div>
  );
}

function ThreadAvatar({ t, size = 48 }: { t: Thread; size?: number }) {
  const others = t.members.filter((m) => !m.isMe);
  if (t.kind === 'group')
    return (
      <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
        <span className="absolute left-0 top-0"><SchoolMark school={others[0]?.school ?? null} size={size * 0.68} className="ring-2 ring-white" /></span>
        <span className="absolute bottom-0 right-0"><SchoolMark school={others[1]?.school ?? others[0]?.school ?? null} size={size * 0.68} className="ring-2 ring-white" /></span>
      </span>
    );
  return (
    <span className="relative inline-flex shrink-0">
      <Avatar name={others[0]?.name ?? t.title} size={size} />
      {others[0]?.school && <span className="absolute -bottom-0.5 -right-0.5"><SchoolMark school={others[0].school} size={size * 0.42} className="ring-2 ring-white !rounded-md" /></span>}
    </span>
  );
}

function ThreadRow({ t, active, onClick }: { t: Thread; active: boolean; onClick: () => void }) {
  const preview = t.status === 'blocked' ? 'Conversation blocked' : t.last ? `${t.last.mine ? 'You: ' : t.kind === 'group' && t.last.authorName ? `${t.last.authorName.split(' ')[0]}: ` : ''}${t.last.body}` : 'No messages yet';
  return (
    <button onClick={onClick} className={clsx('flex w-full items-center gap-3 px-3 py-3 text-left transition duration-300 ease-out', active ? 'bg-brand-soft' : 'hover:bg-surface-sunken')}>
      <ThreadAvatar t={t} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className={clsx('truncate text-sm', t.unread ? 'font-bold text-ink' : 'font-semibold text-ink')}>{t.title}</span>
          <span className={clsx('caption-5 shrink-0', t.unread ? 'font-semibold text-brand' : 'text-ink-faint')}>{ago(t.last?.createdAt ?? t.lastMessageAt)}</span>
        </span>
        <span className="caption-5 block truncate text-ink-faint">{t.subtitle}</span>
        <span className="mt-0.5 flex items-center justify-between gap-2">
          <span className={clsx('truncate text-[13px]', t.unread ? 'font-semibold text-ink' : 'text-ink-soft')}>
            {t.incomingRequest ? <span className="text-brand">Wants to message you · </span> : null}
            {preview}
          </span>
          {t.unread > 0 && <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-brand px-1.5 text-[11px] font-bold text-white">{t.unread > 99 ? '99+' : t.unread}</span>}
        </span>
      </span>
    </button>
  );
}

const dayLabel = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(today.getTime() - 86400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return 'Today';
  if (same(d, y)) return 'Yesterday';
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'short' }).format(d);
};
const clock = (iso: string) => new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

function Conversation({ thread, onBack, onChanged }: { thread: Thread; onBack: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [meta, setMeta] = useState<{ thread: Thread; canWrite: boolean } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [text, setText] = useState('');
  const [menu, setMenu] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [info, setInfo] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  const lastAt = useRef<string | null>(null);
  const t = meta?.thread ?? thread;

  const fetchAll = useCallback(async () => {
    try {
      const res = await api.get<{ thread: Thread; messages: Message[]; canWrite: boolean }>(`/network/chat/threads/${thread.id}/messages`);
      setMessages(res.messages);
      setMeta({ thread: res.thread, canWrite: res.canWrite });
      lastAt.current = res.messages.at(-1)?.createdAt ?? null;
      onChanged();
    } catch (e) {
      setError(e as Error);
    }
  }, [thread.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // Poll for new messages (and updated read receipts) while the conversation is open.
  const poll = useCallback(async () => {
    if (!messages) return;
    try {
      const qs = lastAt.current ? `?after=${encodeURIComponent(lastAt.current)}` : '';
      const res = await api.get<{ thread: Thread; messages: Message[]; canWrite: boolean }>(`/network/chat/threads/${thread.id}/messages${qs}`);
      setMeta({ thread: res.thread, canWrite: res.canWrite });
      if (res.messages.length) {
        setMessages((m) => [...(m ?? []).filter((x) => !res.messages.some((y) => y.id === x.id)), ...res.messages]);
        lastAt.current = res.messages.at(-1)!.createdAt;
        onChanged();
      }
    } catch {
      /* transient: try again next tick */
    }
  }, [messages, thread.id, onChanged]);
  usePolling(poll, MESSAGE_POLL_MS, !!messages);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = async (retry?: Message) => {
    const body = (retry?.body ?? text).trim();
    if (!body) return;
    const temp: Message = retry ?? { id: `tmp-${Date.now()}`, body, createdAt: new Date().toISOString(), mine: true, pending: true };
    atBottom.current = true;
    setMessages((m) => [...(m ?? []).filter((x) => x.id !== temp.id), { ...temp, pending: true, failed: false }]);
    if (!retry) setText('');
    try {
      const saved = await api.post<Message>(`/network/chat/threads/${thread.id}/messages`, { body });
      setMessages((m) => (m ?? []).map((x) => (x.id === temp.id ? saved : x)));
      lastAt.current = saved.createdAt;
      onChanged();
    } catch (e) {
      setMessages((m) => (m ?? []).map((x) => (x.id === temp.id ? { ...x, pending: false, failed: true } : x)));
      toast((e as Error).message, 'bad');
    }
  };

  const act = async (path: string, payload: object, done: string) => {
    setMenu(false);
    try {
      await api.post(`/network/chat/threads/${thread.id}/${path}`, payload);
      toast(done);
      await fetchAll();
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };

  const others = t.members.filter((m) => !m.isMe);
  // Read receipts: my latest message is "seen" once every other member has read past it.
  const lastMine = [...(messages ?? [])].reverse().find((m) => m.mine && !m.pending && !m.failed);
  const seenBy = lastMine ? others.filter((m) => m.lastReadAt && new Date(m.lastReadAt).getTime() >= new Date(lastMine.createdAt).getTime()) : [];

  const grouped = useMemo(() => {
    const out: { day: string; items: Message[] }[] = [];
    for (const m of messages ?? []) {
      const day = dayLabel(m.createdAt);
      if (out.at(-1)?.day !== day) out.push({ day, items: [] });
      out.at(-1)!.items.push(m);
    }
    return out;
  }, [messages]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-sunken">
      {/* Header */}
      <header className="flex items-center gap-2 border-b border-surface-line bg-white px-2 py-2 sm:px-3" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <button onClick={onBack} className="rounded-full p-2 text-ink-soft hover:bg-navy/5 lg:hidden" aria-label="Back to chats"><ArrowLeft className="h-5 w-5" /></button>
        <button onClick={() => setInfo(true)} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 text-left hover:bg-surface-sunken">
          <ThreadAvatar t={t} size={40} />
          <span className="min-w-0">
            <span className="body-4 block truncate">{t.title}</span>
            <span className="caption-5 block truncate text-ink-soft">{t.kind === 'group' ? t.members.map((m) => (m.isMe ? 'You' : m.name.split(' ')[0])).join(', ') : `${others[0]?.title ? `${others[0].title} · ` : ''}${t.subtitle}`}</span>
          </span>
        </button>
        <div className="relative">
          <button onClick={() => setMenu((v) => !v)} className="rounded-full p-2 text-ink-soft hover:bg-navy/5" aria-label="Conversation options" aria-expanded={menu}><DotsThreeVertical weight="bold" className="h-5 w-5" /></button>
          {menu && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
              <div className="absolute right-0 z-20 mt-1 w-56 animate-fade overflow-hidden rounded-xl border border-surface-line bg-white py-1 shadow-pop">
                <button onClick={() => { setMenu(false); setInfo(true); }} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm hover:bg-surface-sunken"><UsersThree className="h-4 w-4" /> {t.kind === 'group' ? 'Members' : 'Contact info'}</button>
                {t.kind === 'group' && <button onClick={() => confirm('Leave this group? You will stop receiving its messages.') && act('leave', {}, 'You left the group').then(onBack)} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm hover:bg-surface-sunken"><SignOut className="h-4 w-4" /> Leave group</button>}
                {t.status === 'blocked' ? (
                  t.blockedByYou && <button onClick={() => act('block', { blocked: false }, 'Conversation unblocked')} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm hover:bg-surface-sunken"><Prohibit className="h-4 w-4" /> Unblock</button>
                ) : (
                  <button onClick={() => confirm('Block this conversation? Nobody will be able to send messages in it until you unblock it.') && act('block', { blocked: true }, 'Conversation blocked')} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-bad hover:bg-red-50"><Prohibit className="h-4 w-4" /> Block</button>
                )}
                <button onClick={() => { setMenu(false); setReporting(true); }} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-bad hover:bg-red-50"><Flag className="h-4 w-4" /> Report</button>
              </div>
            </>
          )}
        </div>
      </header>

      {/* Messages */}
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6"
      >
        {error && !messages ? (
          <ErrorState error={error} onRetry={fetchAll} />
        ) : !messages ? (
          <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className={clsx('h-12', i % 2 ? 'ml-auto w-2/3' : 'w-1/2')} />)}</div>
        ) : (
          <>
            {t.status === 'request' && !t.incomingRequest && (
              <div className="mx-auto mb-4 max-w-sm rounded-2xl bg-white p-3 text-center shadow-card">
                <p className="caption-4 text-ink-soft">Your schools aren’t connected yet, so this is a message request. {others[0]?.name.split(' ')[0] ?? 'They'} can accept it to start chatting.</p>
              </div>
            )}
            {grouped.map((g) => (
              <div key={g.day}>
                <div className="sticky top-0 z-[1] my-3 flex justify-center">
                  <span className="rounded-full bg-white/90 px-3 py-1 text-[11px] font-semibold text-ink-soft shadow-card backdrop-blur">{g.day}</span>
                </div>
                <ul className="space-y-1.5">
                  {g.items.map((m, i) => {
                    const prev = g.items[i - 1];
                    const firstOfRun = !prev || prev.mine !== m.mine || prev.author?.name !== m.author?.name;
                    return (
                      <li key={m.id} className={clsx('flex', m.mine ? 'justify-end' : 'justify-start', firstOfRun && i > 0 && 'pt-2')}>
                        <div
                          className={clsx(
                            'max-w-[82%] animate-fade rounded-2xl px-3 py-2 shadow-card sm:max-w-[70%]',
                            m.mine ? 'rounded-br-md bg-brand text-white' : 'rounded-bl-md bg-white text-ink',
                            m.failed && 'bg-red-50 !text-bad ring-1 ring-bad/30',
                          )}
                        >
                          {!m.mine && t.kind === 'group' && firstOfRun && (
                            <p className="mb-0.5 text-[11px] font-bold" style={{ color: t.members.find((x) => x.name === m.author?.name)?.school?.primaryColor ?? undefined }}>
                              {m.author?.name} <span className="font-medium opacity-70">· {m.author?.school}</span>
                            </p>
                          )}
                          <p className="whitespace-pre-line break-words text-[15px] leading-snug">{m.body}</p>
                          <p className={clsx('mt-0.5 flex items-center justify-end gap-1 text-[10px]', m.mine ? 'text-white/75' : 'text-ink-faint')}>
                            {m.failed ? (
                              <button onClick={() => send(m)} className="font-semibold underline">Not sent · Retry</button>
                            ) : (
                              <>
                                {clock(m.createdAt)}
                                {m.mine && (m.pending ? <Circle className="h-3 w-3" /> : m.id === lastMine?.id && seenBy.length === others.length && others.length > 0 ? <Checks weight="bold" className="h-3.5 w-3.5 text-sky-200" /> : <Check weight="bold" className="h-3.5 w-3.5" />)}
                              </>
                            )}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {lastMine && seenBy.length > 0 && t.kind === 'group' && (
              <p className="caption-5 mt-1 text-right text-ink-faint">Seen by {seenBy.map((m) => m.name.split(' ')[0]).join(', ')}</p>
            )}
          </>
        )}
      </div>

      {/* Composer / state */}
      <div className="border-t border-surface-line bg-white p-2 sm:p-3" style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
        {t.incomingRequest && t.status === 'request' ? (
          <div className="space-y-2 p-1">
            <p className="body-6 flex items-start gap-2 text-ink-soft"><HandWaving weight="duotone" className="mt-0.5 h-5 w-5 shrink-0 text-brand" /> {others[0]?.name} from {others[0]?.school?.name} would like to message you. They won’t know you’ve read this until you reply.</p>
            <div className="grid grid-cols-3 gap-2">
              <Button variant="secondary" onClick={() => act('block', { blocked: true }, 'Blocked')}>Block</Button>
              <Button variant="secondary" onClick={() => act('respond', { action: 'decline' }, 'Request declined').then(onBack)}>Decline</Button>
              <Button onClick={() => act('respond', { action: 'accept' }, 'Request accepted. Say hello!')}>Accept</Button>
            </div>
          </div>
        ) : t.status === 'blocked' ? (
          <p className="caption-4 flex items-center justify-center gap-2 p-3 text-ink-soft"><Prohibit className="h-4 w-4" /> {t.blockedByYou ? 'You blocked this conversation.' : 'This conversation is closed.'}</p>
        ) : t.status === 'declined' ? (
          <p className="caption-4 p-3 text-center text-ink-soft">Your message request was declined.</p>
        ) : meta && !meta.canWrite ? (
          <p className="caption-4 p-3 text-center text-ink-soft">Waiting for {others[0]?.name.split(' ')[0] ?? 'them'} to accept your request.</p>
        ) : (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(min-width: 1024px)').matches) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={1}
              maxLength={2000}
              placeholder="Message"
              className="input max-h-36 min-h-[44px] flex-1 resize-none rounded-3xl bg-surface-sunken px-4 py-2.5 text-[15px]"
              aria-label="Type a message"
            />
            <button type="submit" disabled={!text.trim()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand text-white shadow-sm transition duration-300 ease-out hover:bg-brand/90 active:scale-95 disabled:opacity-50" aria-label="Send">
              <PaperPlaneRight weight="fill" className="h-5 w-5" />
            </button>
          </form>
        )}
      </div>

      <ReportModal open={reporting} onClose={() => setReporting(false)} path={`/network/chat/threads/${thread.id}/report`} what="conversation" />
      <Modal open={info} onClose={() => setInfo(false)} title={t.kind === 'group' ? t.title : 'Contact info'}>
        <ul className="divide-y divide-surface-line">
          {t.members.map((m) => (
            <li key={`${m.institutionId}:${m.userId}`} className="flex items-center gap-3 py-3">
              <Avatar name={m.name} size={40} />
              <div className="min-w-0 flex-1">
                <p className="body-5 truncate">{m.isMe ? `${m.name} (you)` : m.name}</p>
                <p className="caption-5 truncate text-ink-soft">{[m.title, m.school?.name].filter(Boolean).join(' · ')}</p>
              </div>
              <SchoolMark school={m.school} size={28} />
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  );
}

interface Contact {
  institutionId: string;
  userId: string;
  name: string;
  title: string | null;
  bio: string | null;
  connected: boolean;
  school: { id: string; name: string; primaryColor: string; region: string | null; type: string } | null;
}

export function NewConversation({ open, onClose, onStarted, preset }: { open: boolean; onClose: () => void; onStarted: (id: string) => void; preset?: { institutionId: string; userId: string } | null }) {
  const toast = useToast();
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [err, setErr] = useState<Error | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Contact[]>([]);
  const [group, setGroup] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setPicked([]);
    setGroup(false);
    setTitle('');
    setMessage('');
    setQ('');
    api.get<Contact[]>('/network/chat/contacts').then((c) => {
      setContacts(c);
      const p = preset && c.find((x) => x.institutionId === preset.institutionId && x.userId === preset.userId);
      if (p) setPicked([p]);
    }, setErr);
  }, [open, preset]);
  const key = (c: Contact) => `${c.institutionId}:${c.userId}`;
  const toggle = (c: Contact) => {
    if (!group) return setPicked([c]);
    setPicked((p) => (p.some((x) => key(x) === key(c)) ? p.filter((x) => key(x) !== key(c)) : [...p, c]));
  };
  const shown = contacts?.filter((c) => (!group || c.connected) && (!q || `${c.name} ${c.school?.name} ${c.school?.region} ${c.title}`.toLowerCase().includes(q.toLowerCase())));
  const start = async () => {
    setBusy(true);
    try {
      const res = await api.post<{ id: string }>(
        '/network/chat/threads',
        group ? { kind: 'group', title, members: picked.map((p) => ({ institutionId: p.institutionId, userId: p.userId })), message } : { kind: 'direct', to: { institutionId: picked[0].institutionId, userId: picked[0].userId }, message },
      );
      toast(!group && !picked[0].connected ? `Message request sent to ${picked[0].name}` : 'Message sent');
      onStarted(res.id);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const ready = message.trim() && (group ? picked.length >= 2 && title.trim().length >= 2 : picked.length === 1);
  return (
    <Modal open={open} onClose={onClose} title={group ? 'New group' : 'New message'}>
      <div className="space-y-4">
        <div className="inline-flex rounded-xl bg-navy/5 p-1">
          <button onClick={() => { setGroup(false); setPicked(picked.slice(0, 1)); }} className={clsx('rounded-lg px-3 py-1.5 text-sm font-semibold', !group ? 'bg-white shadow-card' : 'text-ink-soft')}>Direct</button>
          <button onClick={() => { setGroup(true); setPicked(picked.filter((p) => p.connected)); }} className={clsx('rounded-lg px-3 py-1.5 text-sm font-semibold', group ? 'bg-white shadow-card' : 'text-ink-soft')}>Group</button>
        </div>
        {group && (
          <Field label="Group name">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="e.g. Nakuru heads" />
          </Field>
        )}
        <div className="relative">
          <MagnifyingGlass className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, school or county" className="pl-9" />
        </div>
        {group && <p className="caption-5 text-ink-soft">Groups can include people from schools you’re connected with.</p>}
        <div className="max-h-64 overflow-y-auto rounded-xl border border-surface-line">
          {err ? <Alert tone="bad">{err.message}</Alert> : !shown ? (
            <div className="space-y-2 p-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : shown.length === 0 ? (
            <p className="caption-5 p-6 text-center text-ink-soft">{contacts?.length ? 'Nobody matches your search.' : 'Nobody at other schools has opened their inbox yet. Check back soon.'}</p>
          ) : (
            shown.map((c) => {
              const on = picked.some((p) => key(p) === key(c));
              return (
                <button key={key(c)} onClick={() => toggle(c)} className={clsx('flex w-full items-center gap-3 border-b border-surface-line px-3 py-2.5 text-left last:border-0', on ? 'bg-brand-soft' : 'hover:bg-surface-sunken')}>
                  <Avatar name={c.name} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="body-5 block truncate">{c.name}</span>
                    <span className="caption-5 block truncate text-ink-soft">{[c.title, c.school?.name].filter(Boolean).join(' · ')}</span>
                  </span>
                  {c.connected ? <Badge tone="ok">Connected</Badge> : <Badge>Request</Badge>}
                </button>
              );
            })
          )}
        </div>
        {!group && picked[0] && !picked[0].connected && (
          <Alert tone="brand">Your schools aren’t connected, so this will arrive as a message request. {picked[0].name.split(' ')[0]} can accept or decline.</Alert>
        )}
        <Field label="Message">
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={2000} className="input" placeholder={picked[0] ? `Say hello to ${group ? 'the group' : picked[0].name.split(' ')[0]}…` : 'Introduce yourself and your school…'} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} disabled={!ready} onClick={start}><PaperPlaneRight weight="fill" className="h-4 w-4" /> Send</Button>
        </div>
      </div>
    </Modal>
  );
}

export function ChatCardEmpty() {
  return <Card><EmptyState icon={<ChatsCircle />} title="Chat isn’t available for your role" description="Ask your principal for network chat access." /></Card>;
}
