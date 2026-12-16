import { useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { TYPE_LABEL } from '../../lib/format';

/** Shared types and small building blocks for Owlbrain Network 2.0. */

export interface SchoolCard {
  id: string;
  name: string;
  type: string;
  region: string | null;
  primaryColor: string;
  logoUrl?: string | null;
}
export interface PersonCard {
  name: string;
  title: string | null;
}
export interface Comment {
  id: string;
  parentId: string | null;
  body: string;
  createdAt: string;
  school: SchoolCard | null;
  author: PersonCard | null;
  isMine: boolean;
  canDelete: boolean;
  replies?: Comment[];
}
export type Emoji = 'clap' | 'heart' | 'idea';
export interface JointInfo {
  name: string | null; schoolLimit: number | null; applyBy: string | null; open: boolean; full: boolean; interested: number;
  joined: (SchoolCard & { learners: number | null })[]; mine: 'interested' | 'applied' | 'accepted' | 'declined' | null; waiting: number;
}

export interface Post {
  /** The cover is an uploaded poster: show all of it. */
  poster?: boolean;
  id: string;
  kind: 'update' | 'event' | 'achievement' | 'resource' | 'question';
  title: string | null;
  body: string;
  linkUrl: string | null;
  coverUrl: string | null;
  tags: string[];
  visibility: 'network' | 'connections';
  createdAt: string;
  school: SchoolCard | null;
  author: PersonCard | null;
  isMine: boolean;
  canDelete: boolean;
  reactions: Record<Emoji, number>;
  myReaction: Emoji | null;
  commentCount: number;
  comments: Comment[];
  event: null | {
    startsAt: string;
    endsAt: string | null;
    location: string | null;
    onlineUrl: string | null;
    capacity: number | null;
    going: number;
    interested: number;
    myRsvp: 'going' | 'interested' | null;
    joint?: JointInfo | null;
  };
}

export const EMOJI: { key: Emoji; char: string; label: string }[] = [
  { key: 'clap', char: '👏', label: 'Applaud' },
  { key: 'heart', char: '❤️', label: 'Love' },
  { key: 'idea', char: '💡', label: 'Insightful' },
];

export const KIND_META: Record<Post['kind'], { label: string; tone: string; verb: string }> = {
  update: { label: 'Update', tone: 'bg-sky-soft text-brand', verb: 'shared an update' },
  event: { label: 'Event', tone: 'bg-violet-50 text-violet-700', verb: 'is hosting an event' },
  achievement: { label: 'Achievement', tone: 'bg-amber-50 text-amber-700', verb: 'celebrated an achievement' },
  resource: { label: 'Resource', tone: 'bg-growth-soft text-growth', verb: 'shared a resource' },
  question: { label: 'Asks for help', tone: 'bg-rose-50 text-rose-700', verb: 'is asking for help' },
};

export const PURPOSE: Record<string, string> = {
  peer_visits: 'Peer visits',
  resource_sharing: 'Resource sharing',
  joint_events: 'Joint events',
  teacher_exchange: 'Teacher exchange',
};

export const typeShort = (t: string | undefined | null) => (t ? TYPE_LABEL[t]?.split(' (')[0] ?? t : '');

/** "3 min", "2 h", "4 d", then a date. Compact, like a chat app. */
export function ago(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d`;
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(new Date(iso));
}

export function eventWhen(startsAt: string, endsAt?: string | null) {
  const d = new Date(startsAt);
  const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(d);
  const t = (x: Date) => new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(x);
  return `${day} · ${t(d)}${endsAt ? `–${t(new Date(endsAt))}` : ''}`;
}

/** Rounded school mark in the school's own colour. */
export function SchoolMark({ school, size = 40, className }: { school: Pick<SchoolCard, 'name' | 'primaryColor'> | null; size?: number; className?: string }) {
  const name = school?.name ?? '?';
  const letters = name
    .split(' ')
    .filter((w) => /^[A-Z]/.test(w))
    .slice(0, 2)
    .map((w) => w[0])
    .join('');
  return (
    <span
      className={clsx('inline-flex shrink-0 items-center justify-center font-bold text-white', size >= 56 ? 'rounded-2xl' : 'rounded-xl', className)}
      style={{ width: size, height: size, fontSize: size * 0.36, background: school?.primaryColor ?? '#2563eb' }}
      aria-hidden
    >
      {letters || name[0]}
    </span>
  );
}

/** Calls fn every `ms` while the tab is visible (and once when it becomes visible again). */
export function usePolling(fn: () => void, ms: number, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => document.visibilityState === 'visible' && ref.current(), ms);
    const onVis = () => document.visibilityState === 'visible' && ref.current();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [ms, enabled]);
}

/** Image that quietly disappears if it fails to load. */
export function Cover({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [ok, setOk] = useState(true);
  if (!ok) return null;
  return <img src={src} alt={alt} loading="lazy" onError={() => setOk(false)} className={clsx('w-full object-cover', className)} />;
}

/** Turns bare links in user text into anchors and keeps line breaks. */
export function RichText({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return (
    <p className={clsx('whitespace-pre-line break-words', className)}>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer nofollow" className="font-medium text-brand underline underline-offset-2">
            {p.replace(/^https?:\/\//, '').slice(0, 48)}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </p>
  );
}

export function Pill({ active, onClick, children, count }: { active: boolean; onClick: () => void; children: React.ReactNode; count?: number }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={clsx(
        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition duration-300 ease-out',
        active ? 'border-navy bg-navy text-white' : 'border-surface-line bg-white text-ink-soft hover:border-ink/20 hover:text-ink',
      )}
    >
      {children}
      {!!count && <span className={clsx('rounded-full px-1.5 text-[11px]', active ? 'bg-white/20' : 'bg-navy/5')}>{count}</span>}
    </button>
  );
}
