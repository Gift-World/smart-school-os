import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Bell, Buildings, CalendarBlank, ChatsCircle, GearSix, Newspaper } from '@phosphor-icons/react';
import { useApi } from '../lib/hooks';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EventsTab, FeedTab, PostView } from '../components/network/feed';
import { ChatTab, NewConversation, ChatCardEmpty } from '../components/network/chat';
import { NotificationsTab, type NetworkNotification } from '../components/network/notifications';
import { Benchmarks, Connections, Directory, ProfileSettings, SchoolProfile } from '../components/network/schools';
import { usePolling } from '../components/network/common';

/**
 * Owlbrain Network hub: a social layer for schools.
 *
 *   /app/network?tab=feed            ranked feed with composer (network.manage posts)
 *   /app/network?tab=events          upcoming events, RSVP, add to calendar
 *   /app/network?tab=schools         directory (follow, connect), connections, benchmarks
 *   /app/network?tab=chat&thread=…   WhatsApp-style chat between schools
 *   /app/network?tab=activity        notifications
 *   /app/network?tab=settings        profile, consent and personal contact card
 *   /app/network?school=<id>         a school's profile; ?post=<id> a single post
 */
type Tab = 'feed' | 'events' | 'schools' | 'chat' | 'activity' | 'settings';
type SchoolsView = 'directory' | 'connections' | 'benchmarks';

export interface NetworkUnread {
  messages: number;
  notifications: number;
}

/** Unread chat messages and network notifications, refreshed every 30 s. Usable by the app shell for a badge. */
export function useNetworkUnread(enabled = true, intervalMs = 30_000) {
  const [unread, setUnread] = useState<NetworkUnread>({ messages: 0, notifications: 0 });
  const refresh = useCallback(() => {
    if (!enabled) return;
    api.get<NetworkUnread>('/network/unread').then(setUnread, () => {});
  }, [enabled]);
  useEffect(() => {
    refresh();
  }, [refresh]);
  usePolling(refresh, intervalMs, enabled);
  return { ...unread, total: unread.messages + unread.notifications, refresh };
}

export function NetworkPage() {
  const { can, me } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'feed';
  const schoolsView = (params.get('view') as SchoolsView) || 'directory';
  const schoolId = params.get('school');
  const postId = params.get('post');
  const threadId = params.get('thread');
  const compose = params.get('compose') as 'event' | null;
  const [messageTo, setMessageTo] = useState<{ institutionId: string; userId: string } | null>(null);
  const chat = can('network.chat');
  const unread = useNetworkUnread(true, 15_000);
  const conns = useApi<any[]>('/network/connections');
  const pendingIn = conns.data?.filter((c) => c.direction === 'incoming' && c.status === 'pending').length ?? 0;

  const go = useCallback(
    (next: Record<string, string | null>) => {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(next)) if (v) p.set(k, v);
      setParams(p);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [setParams],
  );
  const openSchool = (id: string) => go({ tab, school: id });
  const openProfile = () => go({ tab: 'settings' });
  const openNotification = (n: NetworkNotification) => {
    if (n.threadId) return go({ tab: 'chat', thread: n.threadId });
    if (n.postId) return go({ tab: 'feed', post: n.postId });
    if (n.kind === 'connection_request' || n.kind === 'connection_accepted') return go({ tab: 'schools', view: 'connections' });
    if (n.actor.school) return go({ tab: 'activity', school: n.actor.school.id });
  };

  const tabs: { key: Tab; label: string; icon: JSX.Element; badge?: number }[] = [
    { key: 'feed', label: 'Feed', icon: <Newspaper /> },
    { key: 'events', label: 'Events', icon: <CalendarBlank /> },
    { key: 'schools', label: 'Schools', icon: <Buildings />, badge: pendingIn },
    ...(chat ? [{ key: 'chat' as Tab, label: 'Chat', icon: <ChatsCircle />, badge: unread.messages }] : []),
    { key: 'activity', label: 'Activity', icon: <Bell />, badge: unread.notifications },
    ...(can('network.manage') ? [{ key: 'settings' as Tab, label: 'Settings', icon: <GearSix /> }] : []),
  ];

  const body = (() => {
    if (schoolId)
      return <SchoolProfile key={schoolId} id={schoolId} onBack={() => go({ tab })} onOpenSchool={openSchool} onMessage={(p) => setMessageTo(p)} />;
    if (postId) return <PostView id={postId} onBack={() => go({ tab })} onOpenSchool={openSchool} />;
    switch (tab) {
      case 'events':
        return <EventsTab onOpenSchool={openSchool} onCompose={can('network.manage') ? () => go({ tab: 'feed', compose: 'event' }) : undefined} />;
      case 'schools':
        return (
          <div className="space-y-4">
            <div className="inline-flex rounded-xl bg-navy/5 p-1" role="tablist" aria-label="Schools">
              {([['directory', 'Directory'], ['connections', 'Connections'], ['benchmarks', 'How we compare']] as [SchoolsView, string][]).map(([k, l]) => (
                <button
                  key={k}
                  role="tab"
                  aria-selected={schoolsView === k}
                  onClick={() => go({ tab: 'schools', view: k })}
                  className={clsx('flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-semibold transition duration-300 ease-out sm:px-4', schoolsView === k ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}
                >
                  {l}
                  {k === 'connections' && pendingIn > 0 && <span className="rounded-full bg-brand px-1.5 text-[11px] text-white">{pendingIn}</span>}
                </button>
              ))}
            </div>
            {schoolsView === 'directory' && <Directory onSent={conns.reload} onOpenProfile={openProfile} onOpenSchool={openSchool} />}
            {schoolsView === 'connections' && <Connections state={conns} onOpenSchool={openSchool} />}
            {schoolsView === 'benchmarks' && <Benchmarks onOpenProfile={openProfile} />}
          </div>
        );
      case 'chat':
        return chat ? <ChatTab threadId={threadId} onSelect={(id) => setParams(id ? { tab: 'chat', thread: id } : { tab: 'chat' })} onUnread={unread.refresh} /> : <ChatCardEmpty />;
      case 'activity':
        return <NotificationsTab onOpen={openNotification} onSeen={unread.refresh} />;
      case 'settings':
        return can('network.manage') ? <ProfileSettings /> : null;
      default:
        return <FeedTab key={compose ?? 'feed'} onOpenSchool={openSchool} onOpenProfile={can('network.manage') ? openProfile : undefined} compose={compose} />;
    }
  })();

  return (
    <div className="pb-8">
      <header className="mb-4 flex animate-fade flex-col gap-1 sm:mb-6">
        <p className="eyebrow text-brand">Owlbrain Network</p>
        <h1 className="heading-5 sm:heading-4">{tab === 'chat' ? 'Chat' : tab === 'events' ? 'Events' : tab === 'schools' ? 'Schools' : tab === 'activity' ? 'Activity' : tab === 'settings' ? 'Network settings' : 'What schools are sharing'}</h1>
        {tab === 'feed' && !schoolId && !postId && (
          <p className="body-6 max-w-2xl text-ink-soft">
            Wins, events, resources and questions from {me?.institution?.region ? `schools near ${me.institution.region} and` : ''} schools across the network. Everything is opt in, and learner data is never shared.
          </p>
        )}
      </header>

      <nav className="sticky top-16 z-10 -mx-4 mb-5 border-b border-surface-line bg-surface-sunken/90 px-4 backdrop-blur-xl sm:mx-0 sm:rounded-2xl sm:border sm:bg-white/90 sm:px-2" aria-label="Network sections">
        <div className="flex gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist">
          {tabs.map((t) => {
            const on = tab === t.key && !schoolId && !postId;
            return (
              <button
                key={t.key}
                role="tab"
                aria-selected={on}
                onClick={() => go({ tab: t.key })}
                className={clsx(
                  'relative flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-3 text-sm font-semibold transition duration-300 ease-out [&>svg]:h-5 [&>svg]:w-5',
                  on ? 'text-brand' : 'text-ink-soft hover:text-ink',
                )}
              >
                {t.icon}
                {t.label}
                {!!t.badge && <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-brand px-1.5 text-[11px] font-bold text-white">{t.badge > 99 ? '99+' : t.badge}</span>}
                <span className={clsx('absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-brand transition-transform duration-300 ease-out', on ? 'scale-x-100' : 'scale-x-0')} />
              </button>
            );
          })}
        </div>
      </nav>

      {body}

      <NewConversation
        open={!!messageTo}
        preset={messageTo}
        onClose={() => setMessageTo(null)}
        onStarted={(id) => {
          setMessageTo(null);
          go({ tab: 'chat', thread: id });
        }}
      />
    </div>
  );
}
