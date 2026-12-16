import { say } from '../../lib/say';
import { useEffect, useMemo, useState } from 'react';
import { clsx } from 'clsx';
import { Check, Checks, Clock, FileDoc, FilePdf, FilePpt, FileXls, File as FileIcon, Megaphone, TreeStructure, UsersThree, MagnifyingGlass } from '@phosphor-icons/react';
import { Alert, Avatar, Button, Input, Modal, Skeleton } from '../ui';
import { useApi } from '../../lib/hooks';
import type { PersonCard } from '../../pages/colleagues';

/** Shared pieces of the staff chat. */
export interface Ticks { delivered: string | null; read: string | null }
export interface ThreadRow {
  id: string; kind: 'direct' | 'group' | 'channel'; title: string; subtitle: string | null; photoUrl: string | null; departmentId: string | null; crossSchool: boolean; people: number; muted: boolean; unread: number; asking: number;
  online: boolean; typing: string[]; lastAt: string; ticks: Ticks; last: null | { text: string; file: 'photo' | 'file' | null; mine: boolean; by: string | null; note: boolean; createdAt: string };
}
export interface ChatFile { id: string; name: string; mime: string; size: number; url: string }
export interface Message {
  id: string; kind: 'text' | 'note'; body: string; createdAt: string; mine: boolean; userId: string | null; by: string; school: string | null; edited: boolean; deleted: boolean;
  file: ChatFile | null; reply: { id: string; by: string; body: string } | null; reactions: { emoji: string; by: string; mine: boolean }[];
  /** Only on this phone, until the server has it. */
  state?: 'sending' | 'failed'; why?: string; payload?: { body: string; replyTo?: string | null; file?: { name: string; data: string } | null; sure?: boolean };
}
export interface MemberRow { userId: string; name: string; title: string | null; photoUrl: string | null; school: string | null; role: 'admin' | 'member'; me: boolean; read: string | null; delivered: string | null; online: boolean }
export interface Open {
  cursor: string; more: boolean; messages: Message[]; members: MemberRow[]; asking: { userId: string; name: string; title: string | null; photoUrl: string | null }[];
  thread: {
    id: string; kind: ThreadRow['kind']; title: string; about: string | null; subtitle: string | null; photoUrl: string | null; userId: string | null; departmentId: string | null; openToAsk: boolean; role: 'admin' | 'member'; muted: boolean; crossSchool: boolean;
    canWrite: boolean; online: boolean; lastSeen: string | null; typing: string[]; ticks: Ticks;
  };
}

export const EMOJI = ['👍', '❤️', '😂', '😮', '🙏', '👏', '🎉', '✅'];
const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
export const clock = (iso: string) => new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
/** "Today", "Yesterday", "Tuesday", then a date. */
export function dayName(iso: string) {
  const n = Math.round((day(new Date()) - day(new Date(iso))) / 86400_000);
  if (n <= 0) return 'Today';
  if (n === 1) return 'Yesterday';
  if (n < 7) return new Intl.DateTimeFormat('en', { weekday: 'long' }).format(new Date(iso));
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }).format(new Date(iso));
}
export const shortTime = (iso: string) => (dayName(iso) === 'Today' ? clock(iso) : dayName(iso));
export function lastSeen(iso: string | null) {
  if (!iso) return 'has not opened chat yet';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 2) return 'last seen just now';
  if (min < 60) return `last seen ${min} min ago`;
  const d = dayName(iso);
  return `last seen ${d === 'Today' ? 'today' : d === 'Yesterday' ? 'yesterday' : d} at ${clock(iso)}`;
}

/** One tick: sent. Two: it reached them. Two green: they have read it. */
export function Tick({ at, ticks, state, light }: { at: string; ticks: Ticks; state?: Message['state']; light?: boolean }) {
  const grey = light ? 'text-ink-faint' : 'text-ink-soft/70';
  if (state) return <Clock className={clsx('h-3.5 w-3.5 shrink-0', grey)} aria-label="Sending" />;
  if (ticks.read && ticks.read >= at) return <Checks weight="bold" className="h-4 w-4 shrink-0 text-growth" aria-label="Read" />;
  if (ticks.delivered && ticks.delivered >= at) return <Checks weight="bold" className={clsx('h-4 w-4 shrink-0', grey)} aria-label="Reached them" />;
  return <Check weight="bold" className={clsx('h-4 w-4 shrink-0', grey)} aria-label="Sent" />;
}

export function Face({ t, size = 48 }: { t: Pick<ThreadRow, 'kind' | 'title' | 'photoUrl' | 'departmentId' | 'online'>; size?: number }) {
  if (t.kind === 'direct')
    return (
      <span className="relative shrink-0">
        <Avatar art name={t.title} src={t.photoUrl} size={size} />
        {t.online && <span className="absolute bottom-0 right-0 h-3.5 w-3.5 rounded-full border-2 border-white bg-growth" aria-label="Online" />}
      </span>
    );
  return (
    <span className={clsx('inline-flex shrink-0 items-center justify-center rounded-full [&>svg]:h-1/2 [&>svg]:w-1/2', t.kind === 'channel' ? 'bg-amber-50 text-amber-700' : t.departmentId ? 'bg-growth-soft text-growth' : 'bg-sky-soft text-brand')} style={{ width: size, height: size }} aria-hidden>
      {t.kind === 'channel' ? <Megaphone weight="fill" /> : t.departmentId ? <TreeStructure weight="fill" /> : <UsersThree weight="fill" />}
    </span>
  );
}

const kb = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);
export function FileCard({ f }: { f: ChatFile }) {
  const icon = /pdf/.test(f.mime) ? <FilePdf className="text-red-600" /> : /word/.test(f.mime) ? <FileDoc className="text-brand" /> : /sheet/.test(f.mime) ? <FileXls className="text-growth" /> : /presentation/.test(f.mime) ? <FilePpt className="text-orange-600" /> : <FileIcon />;
  return (
    <a href={f.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="mb-1 flex min-w-[13rem] items-center gap-3 rounded-xl bg-white/80 p-3 ring-1 ring-navy/5 hover:bg-white [&>svg]:h-8 [&>svg]:w-8 [&>svg]:shrink-0">
      {icon}
      <span className="min-w-0"><span className="body-6 block truncate font-semibold">{f.name}</span><span className="caption-5 block text-ink-soft">{kb(f.size)}</span></span>
    </a>
  );
}

/** Phone photos are huge. 1600 px is plenty on any screen and sends in a moment on a weak signal. */
export async function prepareFile(file: File): Promise<{ name: string; data: string }> {
  const read = (b: Blob) =>
    new Promise<string>((ok, no) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result));
      r.onerror = () => no(new Error('That file could not be read'));
      r.readAsDataURL(b);
    });
  if (file.type.startsWith('image/')) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((ok, no) => {
        const i = new Image();
        i.onload = () => ok(i);
        i.onerror = () => no(new Error('That picture could not be opened'));
        i.src = url;
      });
      const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return { name: `${file.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`.slice(-120), data: canvas.toDataURL('image/jpeg', 0.82) };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (!/\.(pdf|docx|xlsx|pptx)$/i.test(file.name)) throw new Error('Send a photo, PDF, Word, Excel or PowerPoint file');
  if (file.size > 3_000_000) throw new Error('That file is too big. Send one under 3 MB.');
  return { name: file.name.slice(-120), data: await read(file) };
}

/** Choose people: colleagues first, then people you are connected with. */
export function PeoplePicker({ chosen, onChange, exclude, single }: { chosen: Set<string>; onChange: (s: Set<string>) => void; exclude?: Set<string>; single?: (p: PersonCard) => void }) {
  const here = useApi<{ available: boolean; people: PersonCard[] }>('/people?where=school');
  const links = useApi<{ connected: { person: PersonCard }[] }>('/people/connections');
  const [q, setQ] = useState('');
  const people = useMemo(() => {
    const all = [...(here.data?.people ?? []).map((p) => ({ ...p, away: false })), ...(links.data?.connected ?? []).map((c) => ({ ...c.person, away: true }))].filter((p) => !exclude?.has(p.userId));
    const w = q.trim().toLowerCase();
    return w ? all.filter((p) => [p.name, ...p.titles, ...p.departments.map((d) => d.name), p.away ? p.school?.name : ''].some((x) => x?.toLowerCase().includes(w))) : all;
  }, [here.data, links.data, q, exclude]);
  const toggle = (id: string) => {
    const n = new Set(chosen);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    onChange(n);
  };
  return (
    <div>
      <div className="relative mb-2">
        <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" placeholder={say('Name, title or department')} aria-label="Find people" />
      </div>
      {here.error && <Alert tone="bad">{here.error.message}</Alert>}
      <ul className="max-h-[45vh] divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
        {!here.data && !here.error && [0, 1, 2, 3].map((i) => <li key={i} className="p-3"><Skeleton className="h-9" /></li>)}
        {people.map((p) => {
          const on = chosen.has(p.userId);
          return (
            <li key={p.userId}>
              <button type="button" onClick={() => (single ? single(p) : toggle(p.userId))} aria-pressed={single ? undefined : on} className={clsx('flex min-h-[3.5rem] w-full items-center gap-3 px-3 py-2 text-left transition hover:bg-surface-sunken', on && 'bg-brand-soft')}>
                <Avatar name={p.name} src={p.photoUrl} size={40} />
                <span className="min-w-0 flex-1"><span className="body-5 block truncate font-semibold">{p.name}</span><span className="caption-5 block truncate text-ink-soft">{[p.title, p.away ? p.school?.name : null].filter(Boolean).join(' · ') || 'Staff'}</span></span>
                {!single && <span className={clsx('flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-brand bg-brand text-white' : 'border-surface-line')}>{on && <Check weight="bold" className="h-3.5 w-3.5" />}</span>}
              </button>
            </li>
          );
        })}
        {here.data && !people.length && <li className="body-6 px-3 py-6 text-center text-ink-soft">{q ? 'Nobody matches that' : 'Nobody to add'}</li>}
      </ul>
    </div>
  );
}

export function Confirm({ open, title, text, yes, onYes, onClose, danger, busy }: { open: boolean; title: string; text: string; yes: string; onYes: () => void; onClose: () => void; danger?: boolean; busy?: boolean }) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <p className="body-5 text-ink-soft">{text}</p>
      <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={onYes}>{yes}</Button></div>
    </Modal>
  );
}

/** True while the person has been active in the last two minutes and the page is showing. */
export function useActive() {
  const [active, setActive] = useState(true);
  useEffect(() => {
    let last = Date.now();
    const on = () => { last = Date.now(); setActive(true); };
    const id = setInterval(() => setActive(Date.now() - last < 120_000), 10_000);
    const events = ['pointerdown', 'keydown', 'scroll', 'focus', 'visibilitychange'];
    events.forEach((e) => window.addEventListener(e, on, true));
    return () => { clearInterval(id); events.forEach((e) => window.removeEventListener(e, on, true)); };
  }, []);
  return active;
}
