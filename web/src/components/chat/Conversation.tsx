import { say } from '../../lib/say';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  ArrowBendUpLeft, ArrowDown, ArrowLeft, BellSlash, Copy, DotsThreeVertical, Flag, Info, LockSimple, PaperPlaneRight, Paperclip, PencilSimple, Plus, Trash, WarningCircle, X, SignOut, UserPlus, Crown,
} from '@phosphor-icons/react';
import { Alert, Avatar, Badge, Button, Field, Input, Modal, Select, Skeleton, Toggle, useToast } from '../ui';
import { api, ApiError } from '../../lib/api';
import { RichText, usePolling } from '../network/common';
import { clock, Confirm, dayName, EMOJI, Face, FileCard, lastSeen, PeoplePicker, prepareFile, shortTime, Tick, useActive, type MemberRow, type Message, type Open } from './parts';

/** What was being typed in each chat, kept while the app is open. */
const drafts = new Map<string, string>();
const visible = () => document.visibilityState === 'visible';

export function Conversation({ id, focusId, onBack, onChanged, onGone }: { id: string; focusId: string | null; onBack: () => void; onChanged: () => void; onGone: () => void }) {
  const toast = useToast();
  const active = useActive();
  const [open, setOpen] = useState<Open | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [waiting, setWaiting] = useState<Message[]>([]); // on this phone only
  const [error, setError] = useState<Error | null>(null);
  const [older, setOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [text, setText] = useState(drafts.get(id) ?? '');
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [menu, setMenu] = useState<Message | null>(null);
  const [info, setInfo] = useState<Message | null>(null);
  const [details, setDetails] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [report, setReport] = useState<Message | null>(null);
  const [sure, setSure] = useState<{ message: string; m: Message } | null>(null);
  const [away, setAway] = useState(false); // scrolled up
  const [fresh, setFresh] = useState(0); // new messages while scrolled up
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const cursor = useRef<string | null>(null);
  const stick = useRef(true);
  const keep = useRef<number | null>(null);
  const typed = useRef(0);
  const busy = useRef(false);
  const firstUnread = useRef<string | null | undefined>(undefined);

  const merge = useCallback((list: Message[], replace = false) => {
    setMessages((old) => {
      const m = new Map((replace ? [] : old).map((x) => [x.id, x]));
      for (const x of list) m.set(x.id, x);
      return [...m.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
    const got = new Set(list.map((x) => x.id));
    setWaiting((w) => (w.some((x) => got.has(x.id)) ? w.filter((x) => !got.has(x.id)) : w));
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await api.get<Open>(`/chat/threads/${id}?${new URLSearchParams({ ...(focusId ? { around: focusId } : {}), ...(visible() ? {} : { peek: '1' }) })}`);
      if (firstUnread.current === undefined) {
        const me = r.members.find((m) => m.me);
        // The read time has just moved to now; the list told us how many were new.
        const n = Number(sessionStorage.getItem(`chat.unread.${id}`) ?? 0);
        const others = r.messages.filter((m) => !m.mine && m.kind === 'text');
        firstUnread.current = me && n > 0 ? (others[Math.max(0, others.length - n)]?.id ?? null) : null;
      }
      cursor.current = r.cursor;
      setOpen(r);
      setOlder(r.more || !!focusId);
      stick.current = !focusId;
      merge(r.messages, true);
      setError(null);
      onChanged();
      if (focusId) setTimeout(() => document.getElementById(`m-${focusId}`)?.scrollIntoView({ block: 'center' }), 60);
    } catch (e) {
      setError(e as Error);
    }
  }, [id, focusId, merge]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void load(), [load]);

  const poll = useCallback(async () => {
    if (!cursor.current || busy.current) return;
    busy.current = true;
    try {
      const r = await api.get<Open>(`/chat/threads/${id}?after=${encodeURIComponent(cursor.current)}`);
      cursor.current = r.cursor;
      setOpen((o) => ({ ...r, more: o?.more ?? false }));
      if (r.messages.length) {
        setMessages((old) => {
          const had = new Set(old.map((m) => m.id));
          const n = r.messages.filter((m) => !had.has(m.id) && !m.mine).length;
          if (n && !stick.current) setFresh((f) => f + n);
          if (n) onChanged();
          return old;
        });
        merge(r.messages);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) onGone(); // removed from the group meanwhile
    } finally {
      busy.current = false;
    }
  }, [id, merge]); // eslint-disable-line react-hooks/exhaustive-deps
  usePolling(poll, active ? 2000 : 8000, !!open);

  const all = useMemo(() => [...messages, ...waiting], [messages, waiting]);
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    if (keep.current != null) {
      b.scrollTop = b.scrollHeight - keep.current; // stay on the same message when older ones load above
      keep.current = null;
    } else if (stick.current) b.scrollTop = b.scrollHeight;
  }, [all, open?.thread.typing.length]);
  const onScroll = () => {
    const b = box.current!;
    stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80;
    setAway(!stick.current);
    if (stick.current) setFresh(0);
  };
  const toBottom = () => { stick.current = true; setFresh(0); box.current?.scrollTo({ top: box.current.scrollHeight, behavior: 'smooth' }); };
  const more = async () => {
    setLoadingOlder(true);
    try {
      const r = await api.get<Open>(`/chat/threads/${id}?peek=1&before=${encodeURIComponent(messages[0].createdAt)}`);
      keep.current = box.current!.scrollHeight - box.current!.scrollTop;
      setOlder(r.more);
      merge(r.messages);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setLoadingOlder(false);
    }
  };

  const write = (v: string) => {
    setText(v);
    if (!editing) drafts.set(id, v);
    if (v && !editing && Date.now() - typed.current > 3000) {
      typed.current = Date.now();
      api.post(`/chat/threads/${id}/typing`).catch(() => {});
    }
  };
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text, open]);

  const deliver = async (m: Message, yes = false) => {
    setWaiting((w) => [...w.filter((x) => x.id !== m.id), { ...m, state: 'sending' }]);
    try {
      const r = await api.post<{ id: string; createdAt: string }>(`/chat/threads/${id}/messages`, { id: m.id, ...m.payload, sure: yes });
      merge([{ ...m, createdAt: r.createdAt, state: undefined, payload: undefined }]);
      onChanged();
      void poll(); // a photo gets its real address
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 428) {
        setWaiting((w) => w.filter((x) => x.id !== m.id));
        setSure({ message: err.message, m });
      } else setWaiting((w) => w.map((x) => (x.id === m.id ? { ...x, state: 'failed', why: err.message } : x)));
    }
  };
  const send = async () => {
    const body = text.trim();
    if (editing) {
      if (!body) return;
      try {
        await api.patch(`/chat/messages/${editing.id}`, { body });
        merge([{ ...editing, body, edited: true }]);
        setEditing(null);
        setText(drafts.get(id) ?? '');
      } catch (e) {
        toast((e as Error).message, 'bad');
      }
      return;
    }
    if (!body && !file) return;
    const m: Message = {
      id: crypto.randomUUID(), kind: 'text', body, createdAt: new Date().toISOString(), mine: true, userId: null, by: 'You', school: null, edited: false, deleted: false, reactions: [],
      file: file ? { id: '', name: file.name, mime: file.data.slice(5, file.data.indexOf(';')), size: Math.round(file.data.length * 0.75), url: file.data } : null,
      reply: replyTo ? { id: replyTo.id, by: replyTo.by, body: replyTo.body || replyTo.file?.name || '' } : null, payload: { body, replyTo: replyTo?.id, file },
    };
    setText('');
    drafts.delete(id);
    setFile(null);
    setReplyTo(null);
    typed.current = 0;
    stick.current = true;
    input.current?.focus();
    await deliver(m);
  };
  const choose = async (f?: File | null) => {
    if (!f) return;
    try { setFile(await prepareFile(f)); input.current?.focus(); } catch (e) { toast((e as Error).message, 'bad'); }
  };
  const react = async (m: Message, emoji: string) => {
    const mine = m.reactions.find((r) => r.mine)?.emoji;
    const next = mine === emoji ? null : emoji;
    setMenu(null);
    merge([{ ...m, reactions: [...m.reactions.filter((r) => !r.mine), ...(next ? [{ emoji: next, by: 'You', mine: true }] : [])] }]);
    try { await api.post(`/chat/messages/${m.id}/react`, { emoji: next }); } catch (e) { merge([m]); toast((e as Error).message, 'bad'); }
  };
  const remove = async (m: Message) => {
    setMenu(null);
    try { await api.del(`/chat/messages/${m.id}`); merge([{ ...m, deleted: true, body: '', file: null, reactions: [] }]); onChanged(); } catch (e) { toast((e as Error).message, 'bad'); }
  };
  const jump = (mid: string) => {
    const el = document.getElementById(`m-${mid}`);
    if (!el) return toast('That message is further up. Load earlier messages to see it.');
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('ring-2', 'ring-brand');
    setTimeout(() => el.classList.remove('ring-2', 'ring-brand'), 1400);
  };

  if (error)
    return <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"><p className="title-4 font-semibold">{error.message}</p><Button variant="secondary" onClick={onBack}>Back to chats</Button></div>;
  const t = open?.thread;
  const group = t && t.kind !== 'direct';
  const presence = !t ? '' : t.typing.length ? (t.kind === 'direct' ? 'typing…' : `${t.typing.slice(0, 2).join(' and ')} ${t.typing.length > 1 ? 'are' : 'is'} typing…`) : t.kind === 'direct' ? (t.online ? 'online' : lastSeen(t.lastSeen)) : `${open!.members.length} people${open!.members.filter((m) => m.online && !m.me).length ? `, ${open!.members.filter((m) => m.online && !m.me).length} online` : ''}`;
  const head = t && (
    <>
      <Face t={t} size={44} />
      <span className="min-w-0 flex-1 text-left">
        <span className="title-4 flex items-center gap-1.5 font-semibold leading-tight"><span className="truncate">{t.title}</span>{t.muted && <BellSlash className="h-4 w-4 shrink-0 text-ink-faint" aria-label="Muted" />}</span>
        {t.subtitle && <span className="caption-5 block truncate text-ink-soft">{t.subtitle}</span>}
        <span className={clsx('caption-5 block truncate', t.typing.length || (t.kind === 'direct' && t.online) ? 'font-semibold text-growth' : 'text-ink-faint')}>{presence}</span>
      </span>
    </>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center gap-1 border-b border-surface-line bg-white px-2 py-2 sm:px-4">
        <button onClick={onBack} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-soft hover:bg-navy/5 lg:hidden" aria-label="Back to chats"><ArrowLeft className="h-5 w-5" /></button>
        {!t ? <Skeleton className="h-11 w-56" /> : t.kind === 'direct' && t.userId ? <Link to={`/app/people/${t.userId}`} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 hover:bg-surface-sunken" aria-label={`${t.title}, open profile`}>{head}</Link> : <button onClick={() => setDetails(true)} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 hover:bg-surface-sunken">{head}</button>}
        {t && <button onClick={() => setDetails(true)} className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-soft hover:bg-navy/5" aria-label="Chat details"><DotsThreeVertical weight="bold" className="h-5 w-5" />{!!open?.asking.length && <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-brand" />}</button>}
      </header>
      {t?.crossSchool && <p className="caption-5 flex shrink-0 items-center justify-center gap-1.5 border-b border-amber-100 bg-amber-50 px-3 py-1.5 text-center text-amber-800"><LockSimple weight="fill" className="h-3.5 w-3.5 shrink-0" />{say(' Another school is in this chat. Keep learners’ names and details out of it.')}</p>}

      <div className="relative min-h-0 flex-1">
        <div ref={box} onScroll={onScroll} className="chat-paper h-full overflow-y-auto overscroll-contain px-3 py-3 sm:px-6" role="log" aria-label="Messages">
          {!open && <div className="space-y-3">{[60, 40, 70, 50].map((w, i) => <Skeleton key={i} className={clsx('h-12', i % 2 && 'ml-auto')} />)}</div>}
          {older && open && <div className="mb-3 text-center"><Button size="sm" variant="secondary" loading={loadingOlder} onClick={more}>Earlier messages</Button></div>}
          {open && !all.length && <p className="body-6 mx-auto mt-10 max-w-xs rounded-2xl bg-white/90 px-4 py-3 text-center text-ink-soft shadow-card">{t!.kind === 'direct' ? `Say hello to ${t!.title.split(' ')[0]}.` : 'Nothing here yet. Write the first message.'}</p>}
          {all.map((m, i) => {
            const prev = all[i - 1];
            const newDay = !prev || dayName(prev.createdAt) !== dayName(m.createdAt);
            const joined = !newDay && prev.kind === 'text' && m.kind === 'text' && prev.userId === m.userId && prev.mine === m.mine && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 300_000;
            return (
              <Fragment key={m.id}>
                {newDay && <p className="my-3 text-center"><span className="caption-4 rounded-full bg-white/90 px-3 py-1 text-ink-soft shadow-card">{dayName(m.createdAt)}</span></p>}
                {firstUnread.current === m.id && <p className="caption-3 my-3 flex items-center gap-3 text-brand before:h-px before:flex-1 before:bg-brand/25 after:h-px after:flex-1 after:bg-brand/25">New</p>}
                {m.kind === 'note' ? <p className="my-2 text-center"><span className="caption-5 inline-block rounded-lg bg-navy/5 px-3 py-1 text-ink-soft">{m.body}</span></p> : (
                  <Bubble m={m} joined={joined} group={!!group} ticks={t!.ticks} onMenu={() => (m.state === 'failed' ? deliver(m) : !m.state && !m.deleted && setMenu(m))} onReply={() => { setReplyTo(m); input.current?.focus(); }} onPhoto={setPhoto} onJump={jump} onReact={(e) => react(m, e)} canReply={t!.canWrite} />
                )}
              </Fragment>
            );
          })}
          {!!t?.typing.length && <div className="mt-2 flex w-fit items-center gap-1 rounded-2xl rounded-tl-md bg-white px-4 py-3 shadow-card" aria-label={presence}>{[0, 1, 2].map((i) => <span key={i} className="h-2 w-2 animate-bounce rounded-full bg-ink-faint" style={{ animationDelay: `${i * 140}ms`, animationDuration: '900ms' }} />)}</div>}
        </div>
        {away && <button onClick={toBottom} className="absolute bottom-3 right-4 flex h-11 min-w-[2.75rem] items-center justify-center gap-1 rounded-full bg-white px-3 text-ink-soft shadow-pop" aria-label="Go to the newest message">{fresh > 0 && <span className="caption-3 text-brand">{fresh} new</span>}<ArrowDown weight="bold" className="h-4 w-4" /></button>}
      </div>

      {t && (t.canWrite ? (
        <div className="shrink-0 border-t border-surface-line bg-white px-2 pt-2 sm:px-4" style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
          {(replyTo || editing) && (
            <div className="mb-2 flex items-center gap-2 rounded-xl border-l-4 border-brand bg-brand-soft py-1.5 pl-3 pr-1">
              <span className="min-w-0 flex-1"><span className="caption-3 block text-brand">{editing ? 'Changing your message' : `Replying to ${replyTo!.mine ? 'yourself' : replyTo!.by}`}</span><span className="caption-5 block truncate text-ink-soft">{(editing ?? replyTo)!.body || (replyTo?.file?.name ?? '')}</span></span>
              <button onClick={() => { setReplyTo(null); if (editing) { setEditing(null); setText(drafts.get(id) ?? ''); } }} className="flex h-10 w-10 items-center justify-center rounded-xl text-ink-soft hover:bg-navy/5" aria-label="Cancel"><X className="h-4 w-4" /></button>
            </div>
          )}
          {file && (
            <div className="mb-2 flex items-center gap-3 rounded-xl bg-surface-sunken p-2">
              {file.data.startsWith('data:image') ? <img src={file.data} alt="" className="h-16 w-16 rounded-lg object-cover" /> : <Paperclip className="ml-2 h-6 w-6 text-ink-soft" />}
              <span className="body-6 min-w-0 flex-1 truncate">{file.name}</span>
              <button onClick={() => setFile(null)} className="flex h-10 w-10 items-center justify-center rounded-xl text-ink-soft hover:bg-navy/5" aria-label="Remove the file"><X className="h-4 w-4" /></button>
            </div>
          )}
          <form className="flex items-end gap-1.5" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <input ref={picker} type="file" accept="image/*,.pdf,.docx,.xlsx,.pptx" className="hidden" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
            {!editing && <button type="button" onClick={() => picker.current?.click()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-soft hover:bg-navy/5 hover:text-ink" aria-label="Send a photo or file"><Paperclip className="h-5 w-5" /></button>}
            <textarea
              ref={input} rows={1} value={text} maxLength={4000} placeholder="Message" aria-label="Message"
              onChange={(e) => write(e.target.value)}
              onPaste={(e) => { const f = [...e.clipboardData.files][0]; if (f) { e.preventDefault(); void choose(f); } }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); void send(); } if (e.key === 'Escape') { setReplyTo(null); setEditing(null); } }}
              className="min-h-[2.75rem] flex-1 resize-none rounded-[1.4rem] border border-surface-line bg-surface-sunken px-4 py-2.5 text-base leading-snug outline-none transition focus:border-brand/40 focus:bg-white sm:text-[0.95rem]"
            />
            <button type="submit" disabled={!text.trim() && !file} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand text-white shadow-card transition duration-300 ease-out hover:brightness-110 active:scale-95 disabled:bg-navy/10 disabled:text-ink-faint disabled:shadow-none" aria-label="Send"><PaperPlaneRight weight="fill" className="h-5 w-5" /></button>
          </form>
        </div>
      ) : (
        <p className="caption-4 shrink-0 border-t border-surface-line bg-white px-4 py-4 text-center text-ink-soft">{t.kind === 'channel' ? 'Only admins write here. You can react to messages.' : 'This chat is closed because you are no longer connected.'}</p>
      ))}

      {/* What you can do with one message */}
      <Modal open={!!menu} onClose={() => setMenu(null)} title="Message">
        {menu && (
          <div>
            <div className="mb-3 flex justify-between gap-1">{EMOJI.map((e) => <button key={e} onClick={() => react(menu, e)} className={clsx('flex h-11 w-11 items-center justify-center rounded-full text-2xl transition hover:scale-110 hover:bg-navy/5', menu.reactions.some((r) => r.mine && r.emoji === e) && 'bg-brand-soft ring-2 ring-brand/40')} aria-label={`React ${e}`}>{e}</button>)}</div>
            <ul className="divide-y divide-surface-line rounded-xl border border-surface-line">
              {t?.canWrite && <Act icon={<ArrowBendUpLeft />} label="Reply" onClick={() => { setReplyTo(menu); setMenu(null); setTimeout(() => input.current?.focus(), 50); }} />}
              {menu.body && <Act icon={<Copy />} label="Copy" onClick={() => { navigator.clipboard?.writeText(menu.body).then(() => toast('Copied'), () => toast('Could not copy', 'bad')); setMenu(null); }} />}
              {menu.mine && group && <Act icon={<Info />} label="Who has read it" onClick={() => { setInfo(menu); setMenu(null); }} />}
              {menu.mine && menu.body && t?.canWrite && Date.now() - new Date(menu.createdAt).getTime() < 15 * 60_000 && <Act icon={<PencilSimple />} label="Change" onClick={() => { setEditing(menu); setText(menu.body); setMenu(null); setTimeout(() => input.current?.focus(), 50); }} />}
              {!menu.mine && <Act icon={<Flag />} label="Report" onClick={() => { setReport(menu); setMenu(null); }} />}
              {(menu.mine || (group && t?.role === 'admin')) && <Act icon={<Trash />} label="Delete for everyone" bad onClick={() => remove(menu)} />}
            </ul>
            {menu.reactions.length > 0 && <p className="caption-5 mt-3 text-ink-soft">{menu.reactions.map((r) => `${r.emoji} ${r.by}`).join('   ')}</p>}
          </div>
        )}
      </Modal>
      <Modal open={!!info} onClose={() => setInfo(null)} title="Who has read it">
        {info && open && <ReadBy m={info} members={open.members.filter((x) => !x.me)} />}
      </Modal>
      {report && <ReportModal m={report} onClose={() => setReport(null)} />}
      <Confirm open={!!sure} title="Send this to another school?" text={say`${sure?.message ?? ''} Learners’ details should stay in your school.`} yes="Send anyway" onYes={() => { const m = sure!.m; setSure(null); void deliver(m, true); }} onClose={() => { setText(sure!.m.body); setSure(null); }} />
      {details && open && <Details open={open} onClose={() => setDetails(false)} onChanged={() => { void poll(); onChanged(); }} onLeft={() => { setDetails(false); onGone(); }} />}
      {photo && (
        <div role="dialog" aria-label="Photo" onClick={() => setPhoto(null)} className="fixed inset-0 z-[80] flex items-center justify-center bg-black/90 p-4">
          <img src={photo} alt="" className="max-h-full max-w-full object-contain" />
          <button className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/95 text-ink" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
      )}
    </div>
  );
}

function Act({ icon, label, onClick, bad }: { icon: JSX.Element; label: string; onClick: () => void; bad?: boolean }) {
  return <li><button onClick={onClick} className={clsx('body-5 flex min-h-[3rem] w-full items-center gap-3 px-4 text-left hover:bg-surface-sunken [&>svg]:h-5 [&>svg]:w-5', bad ? 'text-bad' : '[&>svg]:text-ink-soft')}>{icon}{label}</button></li>;
}

function Bubble({ m, joined, group, ticks, onMenu, onReply, onPhoto, onJump, onReact, canReply }: { m: Message; joined: boolean; group: boolean; ticks: Open['thread']['ticks']; onMenu: () => void; onReply: () => void; onPhoto: (url: string) => void; onJump: (id: string) => void; onReact: (e: string) => void; canReply: boolean }) {
  const photo = m.file?.mime.startsWith('image/');
  const counts = Object.entries(m.reactions.reduce<Record<string, number>>((a, r) => ((a[r.emoji] = (a[r.emoji] ?? 0) + 1), a), {}));
  const only = !m.deleted && !m.file && !m.reply && /^(\p{Extended_Pictographic}|\p{Emoji_Component}){1,8}$/u.test(m.body) && !/^\d+$/.test(m.body);
  return (
    <div className={clsx('group flex items-end gap-1', m.mine ? 'justify-end' : 'justify-start', joined ? 'mt-0.5' : 'mt-2.5', counts.length && 'mb-4')}>
      <div className={clsx('flex max-w-[84%] items-center gap-1 sm:max-w-[70%]', m.mine && 'flex-row-reverse')}>
        <div
          id={`m-${m.id}`} role="button" tabIndex={0} onClick={onMenu} onKeyDown={(e) => e.key === 'Enter' && onMenu()}
          className={clsx('relative min-w-0 cursor-pointer rounded-2xl px-3 py-2 text-left shadow-card transition-shadow duration-300', m.mine ? 'bg-[#DDF3E4]' : 'bg-white', !joined && (m.mine ? 'rounded-tr-md' : 'rounded-tl-md'), m.state === 'failed' && 'ring-2 ring-red-300')}
        >
          {group && !m.mine && !joined && <p className="caption-3 mb-0.5" style={{ color: `hsl(${[...m.by].reduce((a, c) => a + c.charCodeAt(0), 0) % 360} 60% 36%)` }}>{m.by}{m.school && <span className="font-normal text-ink-faint"> · {m.school}</span>}</p>}
          {m.reply && <button onClick={(e) => { e.stopPropagation(); onJump(m.reply!.id); }} className="mb-1 block w-full rounded-lg border-l-4 border-brand/60 bg-navy/5 px-2.5 py-1.5 text-left"><span className="caption-3 block text-brand">{m.reply.by}</span><span className="caption-5 line-clamp-2 block text-ink-soft">{m.reply.body}</span></button>}
          {m.file && (photo ? <button onClick={(e) => { e.stopPropagation(); onPhoto(m.file!.url); }} className="mb-1 block overflow-hidden rounded-xl" aria-label="Open the photo"><img src={m.file.url} alt={m.file.name} loading="lazy" className="max-h-72 min-h-[6rem] w-auto min-w-[8rem] max-w-full bg-navy/5 object-cover" /></button> : <FileCard f={m.file} />)}
          {m.deleted ? <p className="body-6 italic text-ink-faint">Message deleted</p> : m.body && (only ? <p className="text-4xl leading-tight">{m.body}</p> : <RichText text={m.body} className="text-[0.95rem] leading-snug" />)}
          <span className="mt-0.5 flex items-center justify-end gap-1 text-[11px] leading-none text-ink-soft/80">
            {m.state === 'failed' ? <span className="flex items-center gap-1 font-semibold text-bad" title={m.why}><WarningCircle weight="fill" className="h-3.5 w-3.5" /> Not sent. Tap to try again</span> : <>{m.edited && !m.deleted && 'changed '}{clock(m.createdAt)}{m.mine && !m.deleted && <Tick at={m.createdAt} ticks={ticks} state={m.state} />}</>}
          </span>
          {counts.length > 0 && <span className={clsx('absolute -bottom-4 flex gap-0.5', m.mine ? 'right-2' : 'left-2')}>{counts.map(([e, n]) => <button key={e} onClick={(x) => { x.stopPropagation(); onReact(e); }} className={clsx('flex h-6 items-center gap-0.5 rounded-full border bg-white px-1.5 text-sm shadow-card', m.reactions.some((r) => r.mine && r.emoji === e) ? 'border-brand/50' : 'border-surface-line')} title={m.reactions.filter((r) => r.emoji === e).map((r) => r.by).join(', ')}>{e}{n > 1 && <span className="text-[11px] font-semibold text-ink-soft">{n}</span>}</button>)}</span>}
        </div>
        {canReply && !m.deleted && !m.state && <button onClick={onReply} className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-faint opacity-0 transition hover:bg-white hover:text-ink focus:opacity-100 group-hover:opacity-100 lg:flex" aria-label="Reply"><ArrowBendUpLeft className="h-4 w-4" /></button>}
      </div>
    </div>
  );
}

function ReadBy({ m, members }: { m: Message; members: MemberRow[] }) {
  const read = members.filter((x) => x.read && x.read >= m.createdAt);
  const reached = members.filter((x) => !read.includes(x) && x.delivered && x.delivered >= m.createdAt);
  const not = members.filter((x) => !read.includes(x) && !reached.includes(x));
  const part = (title: string, list: MemberRow[], at: (x: MemberRow) => string | null) => list.length > 0 && (
    <div className="mb-4"><p className="label">{title} ({list.length})</p><ul className="space-y-2">{list.map((x) => <li key={x.userId} className="flex items-center gap-3"><Avatar name={x.name} src={x.photoUrl} size={36} /><span className="body-5 min-w-0 flex-1 truncate">{x.name}</span>{at(x) && <span className="caption-5 text-ink-soft">{shortTime(at(x)!)}</span>}</li>)}</ul></div>
  );
  return <div>{part('Read', read, (x) => x.read)}{part('Reached their phone', reached, (x) => x.delivered)}{part('Not yet', not, () => null)}</div>;
}

const REASONS: [string, string][] = [['rude', 'Rude or disrespectful'], ['harassment', 'Harassment or threats'], ['learner_details', 'Shares a learner’s private details'], ['spam', 'Advertising or spam'], ['other', 'Something else']];
export const reasonText = (r: string) => REASONS.find(([k]) => k === r)?.[1] ?? r;
function ReportModal({ m, onClose }: { m: Message; onClose: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState('rude');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try { await api.post(`/chat/messages/${m.id}/report`, { reason, details: details || undefined }); toast('Reported. Your school leaders will look at it.'); onClose(); } catch (e) { toast((e as Error).message, 'bad'); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Report this message">
      <div className="space-y-4">
        <p className="body-6 rounded-xl bg-surface-sunken p-3">{m.by}: {m.body || m.file?.name}</p>
        <Field label="What is wrong?"><Select value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Anything to add? (optional)"><textarea className="input min-h-[4.5rem] py-2" maxLength={500} value={details} onChange={(e) => setDetails(e.target.value)} /></Field>
        <p className="caption-5 text-ink-soft">Your school leaders and the Owlbrain team see this message and up to ten before it. They do not see the rest of your chat. {m.by.split(' ')[0]} is not told who reported it.</p>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={send}>Send report</Button></div>
      </div>
    </Modal>
  );
}

function Details({ open, onClose, onChanged, onLeft }: { open: Open; onClose: () => void; onChanged: () => void; onLeft: () => void }) {
  const toast = useToast();
  const { thread: t, members, asking } = open;
  const admin = t.role === 'admin' && t.kind !== 'direct';
  const free = admin && !t.departmentId; // a department's group follows the department
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState(new Set<string>());
  const [title, setTitle] = useState(t.title);
  const [about, setAbout] = useState(t.about ?? '');
  const [busy, setBusy] = useState(false);
  const [person, setPerson] = useState<MemberRow | null>(null);
  const [leaving, setLeaving] = useState(false);
  const run = async (fn: () => Promise<unknown>, say?: string) => {
    setBusy(true);
    try { await fn(); if (say) toast(say); onChanged(); return true; } catch (e) { toast((e as Error).message, 'bad'); return false; } finally { setBusy(false); }
  };
  const me = members.find((m) => m.me);
  if (adding)
    return (
      <Modal open onClose={() => setAdding(false)} title={`Add people to ${t.title}`}>
        <PeoplePicker chosen={chosen} onChange={setChosen} exclude={new Set(members.map((m) => m.userId))} />
        <p className="caption-5 mt-3 text-ink-soft">New people can read earlier messages.</p>
        <div className="mt-4 flex justify-end gap-2"><Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button><Button loading={busy} disabled={!chosen.size} onClick={async () => { if (await run(() => api.post(`/chat/threads/${t.id}/members`, { userIds: [...chosen] }), 'Added')) { setAdding(false); setChosen(new Set()); } }}>Add{chosen.size ? ` ${chosen.size}` : ''}</Button></div>
      </Modal>
    );
  return (
    <Modal open onClose={onClose} title={t.kind === 'direct' ? t.title : t.kind === 'channel' ? 'Channel' : 'Group'}>
      <div className="space-y-5">
        {t.kind !== 'direct' && (
          <div className="flex items-center gap-4"><Face t={t} size={64} /><div className="min-w-0"><p className="title-2 font-semibold">{t.title}</p><p className="caption-5 text-ink-soft">{members.length} people{t.departmentId && say(' · follows the department')}</p>{t.about && <p className="body-6 mt-1">{t.about}</p>}</div></div>
        )}
        {asking.length > 0 && (
          <div className="rounded-xl border border-brand/20 bg-brand-soft p-3">
            <p className="label">Asking to join</p>
            {asking.map((a) => (
              <div key={a.userId} className="flex items-center gap-3 py-1.5"><Avatar name={a.name} src={a.photoUrl} size={36} /><span className="min-w-0 flex-1"><span className="body-5 block truncate font-semibold">{a.name}</span><span className="caption-5 block truncate text-ink-soft">{a.title}</span></span>
                <Button size="sm" disabled={busy} onClick={() => run(() => api.post(`/chat/threads/${t.id}/members`, { userIds: [a.userId] }), `${a.name.split(' ')[0]} added`)}>Add</Button><Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => api.del(`/chat/threads/${t.id}/requests/${a.userId}`))}>No</Button></div>
            ))}
          </div>
        )}
        <Toggle checked={t.muted} onChange={(v) => run(() => api.patch(`/chat/threads/${t.id}`, { muted: v }))} label="Mute" description="No badge for new messages here" />
        {free && (
          <>
            <div className="space-y-3 rounded-xl border border-surface-line p-4">
              <Field label="Name"><Input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></Field>
              <Field label="What it is for"><Input value={about} maxLength={300} onChange={(e) => setAbout(e.target.value)} /></Field>
              {(title !== t.title || about !== (t.about ?? '')) && <div className="text-right"><Button size="sm" loading={busy} onClick={() => run(() => api.patch(`/chat/threads/${t.id}`, { title, about }), 'Saved')}>Save</Button></div>}
            </div>
            <Toggle checked={t.openToAsk} onChange={(v) => run(() => api.patch(`/chat/threads/${t.id}`, { openToAsk: v }))} label="Colleagues can ask to join" description="They see the name only. You say yes or no." />
          </>
        )}
        {t.kind !== 'direct' && (
          <div>
            <div className="mb-2 flex items-center justify-between"><p className="label mb-0">People</p>{free && <Button size="sm" variant="secondary" onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add people</Button>}</div>
            <ul className="max-h-80 divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
              {[...members].sort((a, b) => Number(b.me) - Number(a.me) || Number(b.role === 'admin') - Number(a.role === 'admin') || a.name.localeCompare(b.name)).map((m) => (
                <li key={m.userId} className="flex min-h-[3.5rem] items-center gap-3 px-3 py-2">
                  <span className="relative"><Avatar name={m.name} src={m.photoUrl} size={40} />{m.online && <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-growth" />}</span>
                  <Link to={`/app/people/${m.userId}`} className="min-w-0 flex-1"><span className="body-5 block truncate font-semibold">{m.name}</span><span className="caption-5 block truncate text-ink-soft">{[m.title, m.school].filter(Boolean).join(' · ') || 'Staff'}</span></Link>
                  {m.role === 'admin' && <Badge tone="brand"><Crown weight="fill" className="h-3 w-3" /> Admin</Badge>}
                  {free && !m.me && <button onClick={() => setPerson(m)} className="flex h-10 w-10 items-center justify-center rounded-xl text-ink-soft hover:bg-navy/5" aria-label={`Options for ${m.name}`}><DotsThreeVertical weight="bold" className="h-5 w-5" /></button>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {t.kind === 'direct' && t.userId && <Link to={`/app/people/${t.userId}`} className="block"><Button variant="secondary" className="w-full">See profile</Button></Link>}
        {t.kind !== 'direct' && !t.departmentId && <Button variant="ghost" className="w-full text-bad" onClick={() => setLeaving(true)}><SignOut className="h-4 w-4" /> Leave</Button>}
        {t.crossSchool && t.kind === 'direct' && <Alert tone="brand">To block this person, open their profile.</Alert>}
      </div>
      <Modal open={!!person} onClose={() => setPerson(null)} title={person?.name ?? ''}>
        <ul className="divide-y divide-surface-line rounded-xl border border-surface-line">
          <Act icon={<Crown />} label={person?.role === 'admin' ? 'Remove as admin' : 'Make an admin'} onClick={async () => { await run(() => api.patch(`/chat/threads/${t.id}/members/${person!.userId}`, { role: person!.role === 'admin' ? 'member' : 'admin' })); setPerson(null); }} />
          <Act icon={<Trash />} label="Remove from here" bad onClick={async () => { await run(() => api.del(`/chat/threads/${t.id}/members/${person!.userId}`), 'Removed'); setPerson(null); }} />
        </ul>
      </Modal>
      <Confirm open={leaving} title={`Leave ${t.title}?`} text="You will no longer see its messages. An admin can add you again." yes="Leave" danger busy={busy} onClose={() => setLeaving(false)} onYes={async () => { if (await run(() => api.del(`/chat/threads/${t.id}/members/${me!.userId}`), 'You left')) onLeft(); }} />
    </Modal>
  );
}
