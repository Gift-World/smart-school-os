import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Bell } from './icons';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

interface Item {
  id: string;
  kind: 'message' | 'announcement';
  title: string;
  body: string;
  at: string;
  link: string | null;
  unread: boolean;
}

function ago(at: string) {
  const s = Math.max(0, (Date.now() - new Date(at).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** Bell with an unread count; opens the latest messages and announcements for this person. */
export function NotificationBell() {
  const { me } = useAuth();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ items: Item[]; unread: number } | null>(null);
  const institutionId = me?.institution?.id;

  const load = useCallback(() => {
    api.get<{ items: Item[]; unread: number }>('/me/notifications').then(setData).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!institutionId) return;
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 60_000);
    return () => clearInterval(t);
  }, [institutionId, load]);

  if (!institutionId) return null;
  const unread = data?.unread ?? 0;

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && unread > 0) {
      api.post('/me/notifications/read').catch(() => undefined);
      // keep the dots visible while open; clear the badge
      setData((d) => (d ? { ...d, unread: 0 } : d));
    }
    if (!next) setData((d) => (d ? { ...d, items: d.items.map((i) => ({ ...i, unread: false })) } : d));
  };

  return (
    <div className="relative">
      <button
        onClick={toggle}
        aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'}
        aria-expanded={open}
        className="relative flex h-9 w-9 items-center justify-center rounded-full text-ink-soft transition duration-300 ease-out hover:bg-surface-sunken hover:text-ink"
      >
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-bad px-1 text-[10px] font-semibold text-white ring-2 ring-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={toggle} />
          <div className="fixed inset-x-3 top-16 z-40 animate-rise overflow-hidden rounded-2xl border border-surface-line bg-white shadow-pop sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-96">
            <div className="flex items-center justify-between border-b border-surface-line px-4 py-3">
              <p className="text-sm font-semibold">Notifications</p>
              {data && data.items.length > 0 && <span className="caption-5 text-ink-faint">Latest {data.items.length}</span>}
            </div>
            <ul className="max-h-[70vh] divide-y divide-surface-line overflow-y-auto">
              {!data && <li className="caption-4 px-4 py-6 text-center text-ink-soft">Loading…</li>}
              {data && data.items.length === 0 && (
                <li className="px-4 py-10 text-center">
                  <Bell className="mx-auto h-8 w-8 text-ink-faint" />
                  <p className="body-5 mt-2">You're all caught up</p>
                  <p className="caption-5 text-ink-soft">Messages from the school will show here.</p>
                </li>
              )}
              {data?.items.map((i) => {
                const inner = (
                  <div className="flex gap-3 px-4 py-3">
                    <span className={clsx('mt-1.5 h-2 w-2 shrink-0 rounded-full', i.unread ? 'bg-brand' : 'bg-transparent')} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="truncate text-sm font-medium">{i.title}</p>
                        <span className="caption-5 shrink-0 text-ink-faint">{ago(i.at)}</span>
                      </div>
                      <p className="caption-4 mt-0.5 line-clamp-3 text-ink-soft">{i.body}</p>
                    </div>
                  </div>
                );
                return (
                  <li key={i.id} className="transition duration-300 ease-out hover:bg-surface-sunken">
                    {i.link ? <Link to={i.link} onClick={toggle}>{inner}</Link> : inner}
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
