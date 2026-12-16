import { say } from '../lib/say';
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import { useApi } from '../lib/hooks';
import { Card, Skeleton } from './ui';
import { Sparkles, ArrowUpRight, CheckCircle2 } from './icons';
import { AssistantPanel } from './assistant/Panel';
import type { ChatMsg } from './assistant/types';

/**
 * Owlbrain AI assistant: floating launcher + chat panel (Ctrl/⌘+J). Mounted once in
 * AppShell and PortalShell. Conversation and open state live in sessionStorage, so the
 * panel stays open when it navigates to a page, and history is kept for the session.
 */
const MAX_KEPT = 40;

function storageKey(userId: string, institutionId: string) {
  return `eduos.assistant.${userId}.${institutionId}`;
}
function load(key: string): { open: boolean; messages: ChatMsg[] } {
  try {
    const v = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (v && Array.isArray(v.messages)) return { open: !!v.open, messages: v.messages };
  } catch {
    /* storage unavailable */
  }
  return { open: false, messages: [] };
}

/** Opens or closes the assistant from anywhere (the phone tab bar uses it). */
export const toggleAssistant = () => window.dispatchEvent(new Event('eduos:assistant'));

/** inTabBar: on phones and tablets the tab bar holds the button, so nothing floats over the page. */
export function Assistant({ inTabBar }: { inTabBar?: boolean } = {}) {
  const t = useT();
  const { me, can } = useAuth();
  const inChat = useLocation().pathname === '/app/chat'; // the button would sit on top of Send; Ctrl+J still opens it
  const key = me?.user && me.institution ? storageKey(me.user.id, me.institution.id) : null;
  const [state, setState] = useState<{ open: boolean; messages: ChatMsg[] }>(() => (key ? load(key) : { open: false, messages: [] }));

  // Switching person or school starts a fresh conversation.
  useEffect(() => {
    if (key) setState(load(key));
  }, [key]);

  useEffect(() => {
    if (!key) return;
    try {
      sessionStorage.setItem(key, JSON.stringify({ open: state.open, messages: state.messages.slice(-MAX_KEPT) }));
    } catch {
      /* storage full or unavailable */
    }
  }, [key, state]);

  const setOpen = useCallback((open: boolean | ((o: boolean) => boolean)) => setState((s) => ({ ...s, open: typeof open === 'function' ? open(s.open) : open })), []);
  const setMessages = useCallback((fn: (m: ChatMsg[]) => ChatMsg[]) => setState((s) => ({ ...s, messages: fn(s.messages) })), []);

  const enabled = !!key && can('ai.use');
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setOpen((o) => !o);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    const onToggle = () => setOpen((o) => !o);
    window.addEventListener('keydown', onKey);
    window.addEventListener('eduos:assistant', onToggle);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('eduos:assistant', onToggle);
    };
  }, [enabled, setOpen]);

  if (!enabled) return null;
  return (
    <>
      {state.open && <AssistantPanel messages={state.messages} setMessages={setMessages} onClose={() => setOpen(false)} />}
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={state.open ? 'Close the Owlbrain assistant' : 'Open the Owlbrain assistant'}
        aria-expanded={state.open}
        title="Owlbrain assistant (Ctrl+J)"
        className={clsx(
          'fixed right-4 z-40 flex h-14 w-14 items-center justify-center gap-2 rounded-full bg-navy text-white sm:w-auto sm:justify-start sm:pl-4 sm:pr-5 shadow-pop transition duration-300 ease-out hover:-translate-y-0.5 hover:bg-navy-800 sm:right-6',
          state.open && 'hidden sm:flex',
          inTabBar && 'max-lg:!hidden',
          inChat && !state.open && '!hidden',
        )}
        style={{ bottom: 'calc(env(safe-area-inset-bottom) + var(--assistant-offset, 1rem))' }}
      >
        <Sparkles className="h-5 w-5 text-sky" weight="fill" />
        <span className="hidden text-sm font-semibold sm:inline">{state.open ? t('ai.close') : t('ai.ask')}</span>
      </button>
    </>
  );
}

interface BriefItem {
  key: string;
  title: string;
  detail: string;
  severity: 1 | 2 | 3;
  href: string | null;
  owner?: string;
}

/** Daily brief for leaders: the three things to act on today, each one click away. */
export function AiBriefCard() {
  const { can } = useAuth();
  const allowed = can('ai.use') && can('insights.view', 'leave.manage', 'timetable.manage');
  const { data, loading, error } = useApi<{ items: BriefItem[]; total: number; sources: { label: string }[] }>(allowed ? '/assistant/brief' : null, { live: true });
  if (!allowed || error) return null;
  const n = data?.items.length ?? 0;
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-brand" weight="fill" /> {n ? `${n === 1 ? '1 thing' : `${n} things`} to act on today` : 'Today at a glance'}
        </span>
      }
      subtitle={data?.sources.length ? `From: ${data.sources.map((s) => s.label).join(' · ')}` : 'From insights, lesson cover and leave'}
    >
      {loading && !data ? (
        <div className="space-y-3 p-5">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : n === 0 ? (
        <p className="flex items-center gap-2 p-5 text-sm text-ink-soft">
          <CheckCircle2 className="h-5 w-5 text-growth" /> Nothing urgent today. Registers, staffing and leave are on track.
        </p>
      ) : (
        <ol className="divide-y divide-surface-line">
          {data!.items.map((i, idx) => (
            <li key={i.key} className="flex items-start gap-3 px-5 py-3.5">
              <span className={clsx('mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold', i.severity === 3 ? 'bg-red-50 text-bad' : i.severity === 2 ? 'bg-amber-50 text-warn' : 'bg-brand-soft text-brand')}>{idx + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink">{say(i.title)}</p>
                <p className="caption-5 mt-0.5 text-ink-soft">
                  {say(i.detail)}
                  {i.owner ? ` Owner: ${i.owner}.` : ''}
                </p>
              </div>
              {i.href && (
                <Link to={i.href} className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-surface-line px-2.5 py-1.5 text-xs font-semibold text-ink transition duration-300 ease-out hover:border-brand/30 hover:text-brand">
                  Open <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              )}
            </li>
          ))}
        </ol>
      )}
      {data && data.total > n && <p className="caption-5 border-t border-surface-line px-5 py-2.5 text-ink-faint">{data.total - n} more on the insights panel below.</p>}
    </Card>
  );
}
