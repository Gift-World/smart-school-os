import { useCallback, useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { Bell, CalendarCheck, ChatCircleDots, Handshake, HandsClapping, Flag, UserPlus, ChatText, CheckCircle } from '@phosphor-icons/react';
import { api } from '../../lib/api';
import { Button, Card, EmptyState, ErrorState, Skeleton } from '../ui';
import { ago, SchoolMark } from './common';

export interface NetworkNotification {
  id: string;
  kind: 'connection_request' | 'connection_accepted' | 'reaction' | 'comment' | 'rsvp' | 'follow' | 'message_request' | 'report' | 'person_request' | 'person_accepted' | 'event_join' | 'event_answer';
  text: string;
  postId: string | null;
  threadId: string | null;
  createdAt: string;
  unread: boolean;
  actor: { school: { id: string; name: string; primaryColor: string } | null; name: string | null };
}

const ICON: Record<NetworkNotification['kind'], { icon: JSX.Element; tone: string }> = {
  connection_request: { icon: <Handshake weight="fill" />, tone: 'bg-brand text-white' },
  connection_accepted: { icon: <CheckCircle weight="fill" />, tone: 'bg-growth text-white' },
  reaction: { icon: <HandsClapping weight="fill" />, tone: 'bg-amber-500 text-white' },
  comment: { icon: <ChatText weight="fill" />, tone: 'bg-sky text-white' },
  rsvp: { icon: <CalendarCheck weight="fill" />, tone: 'bg-violet-600 text-white' },
  follow: { icon: <UserPlus weight="fill" />, tone: 'bg-navy text-white' },
  message_request: { icon: <ChatCircleDots weight="fill" />, tone: 'bg-brand text-white' },
  person_request: { icon: <UserPlus weight="fill" />, tone: 'bg-brand text-white' },
  person_accepted: { icon: <CheckCircle weight="fill" />, tone: 'bg-growth text-white' },
  event_join: { icon: <Handshake weight="fill" />, tone: 'bg-violet-600 text-white' },
  event_answer: { icon: <CalendarCheck weight="fill" />, tone: 'bg-growth text-white' },
  report: { icon: <Flag weight="fill" />, tone: 'bg-bad text-white' },
};

const bucket = (iso: string) => {
  const days = (Date.now() - new Date(iso).getTime()) / 86400_000;
  return days < 1 ? 'Today' : days < 7 ? 'This week' : 'Earlier';
};

export function NotificationsTab({ onOpen, onSeen }: { onOpen: (n: NetworkNotification) => void; onSeen: () => void }) {
  const [items, setItems] = useState<NetworkNotification[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const load = useCallback(() => api.get<NetworkNotification[]>('/network/notifications').then(setItems, setError), []);
  useEffect(() => {
    load().then(() => api.post('/network/notifications/read').then(onSeen, () => {}));
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <ErrorState error={error} onRetry={load} />;
  if (!items)
    return (
      <div className="mx-auto max-w-2xl space-y-2">
        {[0, 1, 2, 3].map((i) => <div key={i} className="card flex items-center gap-3 p-4"><Skeleton className="h-11 w-11" /><div className="flex-1 space-y-2"><Skeleton className="h-3 w-3/4" /><Skeleton className="h-3 w-20" /></div></div>)}
      </div>
    );
  if (items.length === 0)
    return (
      <Card className="mx-auto max-w-2xl">
        <EmptyState icon={<Bell />} title="No activity yet" description="When schools react to your posts, answer your questions, RSVP to your events or ask to connect, you’ll see it here." />
      </Card>
    );
  const groups = ['Today', 'This week', 'Earlier'].map((b) => ({ b, list: items.filter((n) => bucket(n.createdAt) === b) })).filter((g) => g.list.length);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      {groups.map((g) => (
        <section key={g.b}>
          <p className="eyebrow mb-2 text-ink-faint">{g.b}</p>
          <ul className="card divide-y divide-surface-line overflow-hidden">
            {g.list.map((n) => (
              <li key={n.id}>
                <button onClick={() => onOpen(n)} className={clsx('flex w-full items-start gap-3 p-4 text-left transition duration-300 ease-out hover:bg-surface-sunken', n.unread && 'bg-brand-soft/60')}>
                  <span className="relative shrink-0">
                    <SchoolMark school={n.actor.school} size={44} />
                    <span className={clsx('absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full ring-2 ring-white [&>svg]:h-3 [&>svg]:w-3', ICON[n.kind].tone)}>{ICON[n.kind].icon}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={clsx('block text-sm', n.unread ? 'font-semibold text-ink' : 'text-ink')}>{n.text}</span>
                    <span className="caption-5 mt-0.5 block text-ink-faint">{n.actor.name ? `${n.actor.name} · ` : ''}{ago(n.createdAt)}</span>
                  </span>
                  {n.unread && <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-brand" aria-label="New" />}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <div className="flex justify-center"><Button variant="ghost" size="sm" onClick={load}>Refresh</Button></div>
    </div>
  );
}
