import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { clsx } from 'clsx';
import { Microphone, Stop, PaperPlaneRight, Trash, ArrowsInSimple, Database, ArrowSquareOut } from '@phosphor-icons/react';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useTerms } from '../../lib/terms';
import { useT } from '../../lib/i18n';
import { Badge, Toggle } from '../ui';
import { useDictation } from '../../lib/voice';
import { Sparkles, X, Settings, Info, ArrowLeft } from '../icons';
import { Markdown } from './Markdown';
import { ChatBlocks } from './Blocks';
import { ProposalCard } from './ProposalCard';
import { assistantRole, starterPrompts } from './prompts';
import type { AssistantStatus, ChatMsg, ChatReply, ProposalState } from './types';

const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

function pageTitle() {
  const h1 = document.querySelector('main h1')?.textContent?.trim();
  return (h1 || document.title || '').slice(0, 120);
}

export function AssistantPanel({ messages, setMessages, onClose }: { messages: ChatMsg[]; setMessages: (fn: (m: ChatMsg[]) => ChatMsg[]) => void; onClose: () => void }) {
  const { me } = useAuth();
  const t = useTerms();
  const tr = useT();
  const navigate = useNavigate();
  const location = useLocation();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  // What was said lands in the box, so it can be read and corrected before it is sent.
  const voice = useDictation((said) => setInput(said.slice(0, 1000)));
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savingSetting, setSavingSetting] = useState(false);
  const [settingError, setSettingError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const role = assistantRole(me);
  const starters = starterPrompts(role, t);

  useEffect(() => {
    api.get<AssistantStatus>('/assistant/status').then(setStatus).catch(() => setStatus(null));
    setTimeout(() => inputRef.current?.focus(), 30);
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    // A long answer (cards, tables) is shown from its start; otherwise follow the bottom.
    const all = list.querySelectorAll<HTMLElement>('[data-msg]');
    const last = all[all.length - 1];
    if (!busy && last?.dataset.msg === 'assistant' && last.offsetHeight > list.clientHeight - 48) {
      list.scrollTo({ top: list.scrollTop + last.getBoundingClientRect().top - list.getBoundingClientRect().top - 12, behavior: 'smooth' });
      return;
    }
    list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  }, [messages.length, busy]);

  const go = (path: string) => {
    if (path !== location.pathname) navigate(path);
  };

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setInput('');
    const history = messages.filter((m) => !m.error).slice(-10).map((m) => ({ role: m.role, text: m.text.slice(0, 4000) }));
    setMessages((m) => [...m, { id: uid(), role: 'user', text: message, at: Date.now() }]);
    setBusy(true);
    try {
      const r = await api.post<ChatReply>('/assistant/chat', { message, history, page: { path: location.pathname, title: pageTitle() } });
      const { text: replyText, ...reply } = r;
      setMessages((m) => [...m, { id: uid(), role: 'assistant', text: replyText, at: Date.now(), reply }]);
      // Answers stay in the chat. Only an explicit "open / go to" request changes page by itself.
      if (r.navigate?.auto) go(r.navigate.path);
    } catch (e) {
      setMessages((m) => [...m, { id: uid(), role: 'assistant', text: e instanceof ApiError ? e.message : 'Something went wrong. Please try again.', at: Date.now(), error: true }]);
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  };

  const setProposal = (msgId: string, pid: string, s: ProposalState) =>
    setMessages((m) => m.map((x) => (x.id === msgId ? { ...x, proposalState: { ...x.proposalState, [pid]: s } } : x)));

  const toggleProvider = async (on: boolean) => {
    setSavingSetting(true);
    setSettingError(null);
    try {
      await api.put('/assistant/settings', { externalProvider: on });
      setStatus(await api.get<AssistantStatus>('/assistant/status'));
    } catch (e) {
      setSettingError(e instanceof ApiError ? e.message : 'Could not save the setting.');
    } finally {
      setSavingSetting(false);
    }
  };

  const engine = status?.engine ?? 'builtin';
  const firstName = me?.user?.fullName.split(' ')[0] ?? '';

  return (
    <section
      role="dialog"
      aria-label="Owlbrain assistant"
      className="fixed inset-0 z-50 flex animate-rise flex-col bg-white sm:inset-auto sm:bottom-24 sm:right-6 sm:h-[min(680px,calc(100vh-8rem))] sm:w-[420px] sm:overflow-hidden sm:rounded-3xl sm:border sm:border-surface-line sm:shadow-pop"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <header className="flex items-center gap-2.5 border-b border-surface-line px-4 py-3" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        {settingsOpen ? (
          <button onClick={() => setSettingsOpen(false)} className="rounded-lg p-1.5 text-ink-soft hover:bg-navy/5" aria-label="Back to chat">
            <ArrowLeft className="h-5 w-5" />
          </button>
        ) : (
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-navy text-sky">
            <Sparkles className="h-4 w-4" weight="fill" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="title-4 leading-tight text-ink">{settingsOpen ? 'Assistant settings' : 'Owlbrain assistant'}</p>
          <p className="caption-5 text-ink-faint">Answers only from what you can already see</p>
        </div>
        <Badge tone={engine === 'claude' ? 'brand' : 'neutral'}>{engine === 'claude' ? 'Claude' : 'Built-in'}</Badge>
        {status?.canManage && !settingsOpen && (
          <button onClick={() => setSettingsOpen(true)} className="rounded-lg p-1.5 text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink" aria-label="Assistant settings">
            <Settings className="h-5 w-5" />
          </button>
        )}
        {messages.length > 0 && !settingsOpen && (
          <button onClick={() => setMessages(() => [])} className="rounded-lg p-1.5 text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink" aria-label="Clear conversation" title="Clear conversation">
            <Trash className="h-5 w-5" />
          </button>
        )}
        <button onClick={onClose} className="rounded-lg p-1.5 text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink" aria-label="Close assistant" title="Close (Ctrl+J)">
          <X className="hidden h-5 w-5 sm:block" />
          <ArrowsInSimple className="h-5 w-5 sm:hidden" />
        </button>
      </header>

      {settingsOpen && status ? (
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <Toggle
            checked={status.externalProvider}
            disabled={savingSetting}
            onChange={toggleProvider}
            label="Use Claude (external AI provider)"
            description={
              <>
                When on, questions and the records the assistant reads to answer them (which can include {t.learner} names, attendance, {t.reportCard}s and fee balances) are sent to Anthropic to generate the answer. Only data the person asking can already see is ever sent. When off, the built-in assistant answers inside Owlbrain and no data leaves your school's system.
              </>
            }
          />
          {!status.keyConfigured && (
            <p className="caption-5 flex items-start gap-2 rounded-xl bg-surface-sunken p-3 text-ink-soft">
              <Info className="mt-0.5 h-4 w-4 shrink-0" /> No Claude API key is configured on this Owlbrain server, so the built-in assistant will keep answering even when this is on.
            </p>
          )}
          {settingError && <p className="caption-5 text-bad">{settingError}</p>}
          <p className="caption-5 text-ink-faint">
            Every assistant request is recorded in the audit log (who, when, which data was used; never the question text). Changes such as announcements, SMS or leave decisions always need a person to press Confirm.
          </p>
        </div>
      ) : (
        <>
          <div ref={listRef} className="flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
            {messages.length === 0 && (
              <div className="animate-fade">
                <p className="heading-6 text-ink">Habari {firstName}! How can I help?</p>
                <p className="body-6 mt-1 text-ink-soft">I can answer from your school's records, open pages and prepare actions for you to confirm.</p>
                <div className="mt-4 flex flex-col gap-2">
                  {starters.map((s) => (
                    <button key={s} onClick={() => send(s)} className="rounded-xl border border-surface-line bg-white px-3 py-2 text-left text-sm text-ink transition duration-300 ease-out hover:border-brand/30 hover:bg-brand-soft hover:text-brand">
                      {s}
                    </button>
                  ))}
                  <button onClick={() => send('Summarise this page')} className="rounded-xl border border-dashed border-surface-line px-3 py-2 text-left text-sm text-ink-soft transition duration-300 ease-out hover:border-brand/30 hover:text-brand">
                    Summarise this page
                  </button>
                </div>
              </div>
            )}
            {messages.map((m, i) =>
              m.role === 'user' ? (
                <div key={m.id} data-msg="user" className="flex justify-end">
                  <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand px-3.5 py-2 text-sm text-white">{m.text}</p>
                </div>
              ) : (
                <div key={m.id} data-msg="assistant" className="max-w-full">
                  <div className={clsx('rounded-2xl rounded-bl-md px-3.5 py-2.5', m.error ? 'bg-red-50 text-bad' : 'bg-surface-sunken')}>
                    {m.error ? <p className="text-sm">{m.text}</p> : <Markdown text={m.text} onLink={go} />}
                    {m.reply?.notice && <p className="caption-5 mt-2 text-warn">{m.reply.notice}</p>}
                  </div>
                  {!!m.reply?.blocks?.length && <ChatBlocks blocks={m.reply.blocks} />}
                  {m.reply?.navigate && (
                    <button
                      type="button"
                      onClick={() => go(m.reply!.navigate!.path)}
                      className="caption-5 mt-1.5 inline-flex items-center gap-1 rounded-full bg-brand-soft px-2.5 py-1 font-semibold text-brand transition duration-300 ease-out hover:bg-brand/15"
                    >
                      <ArrowSquareOut className="h-3.5 w-3.5" />
                      {tr(m.reply.navigate.auto && location.pathname === m.reply.navigate.path ? 'assistant.opened' : 'assistant.openPage', { page: m.reply.navigate.label })}
                    </button>
                  )}
                  {m.reply?.proposals.map((p) => (
                    <ProposalCard key={p.id} p={p} state={m.proposalState?.[p.id]} onState={(s) => setProposal(m.id, p.id, s)} />
                  ))}
                  {!!m.reply?.sources.length && (
                    <p className="caption-5 mt-1.5 flex items-center gap-1 text-ink-faint">
                      <Database className="h-3.5 w-3.5" /> From: {m.reply.sources.map((s) => s.label).join(' · ')}
                    </p>
                  )}
                  {i === messages.length - 1 && !busy && !!m.reply?.suggestions.length && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {m.reply.suggestions.slice(0, 3).map((s) => (
                        <button key={s} onClick={() => send(s)} className="caption-5 rounded-full border border-surface-line bg-white px-2.5 py-1 text-ink-soft transition duration-300 ease-out hover:border-brand/30 hover:text-brand">
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ),
            )}
            {busy && (
              <div className="inline-flex items-center gap-1 rounded-2xl rounded-bl-md bg-surface-sunken px-3.5 py-3" aria-label="Assistant is thinking">
                {[0, 1, 2].map((d) => (
                  <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink-faint motion-reduce:animate-none" style={{ animationDelay: `${d * 140}ms` }} />
                ))}
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="border-t border-surface-line p-3"
          >
            <div className="flex items-end gap-2 rounded-2xl border border-surface-line bg-surface-sunken p-1.5 transition duration-300 ease-out focus-within:border-brand focus-within:bg-white focus-within:ring-4 focus-within:ring-brand/10">
              <textarea
                ref={inputRef}
                value={input}
                rows={1}
                maxLength={1000}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send(input);
                  }
                }}
                placeholder={voice.on ? tr('say.listening') : 'Ask, or say what to do…'}
                aria-label="Message the assistant"
                className="max-h-32 min-h-[36px] flex-1 resize-none bg-transparent px-2 py-2 text-sm outline-none !ring-0 !ring-offset-0"
              />
              {voice.ready && (
                <button type="button" onClick={voice.toggle} aria-pressed={voice.on} aria-label={voice.on ? tr('say.stop') : tr('say.speak')} className={clsx('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition duration-300 ease-out', voice.on ? 'animate-pulse bg-bad text-white' : 'text-brand hover:bg-brand-soft')}>
                  {voice.on ? <Stop className="h-4 w-4" weight="fill" /> : <Microphone className="h-5 w-5" weight="fill" />}
                </button>
              )}
              <button type="submit" disabled={!input.trim() || busy} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand text-white transition duration-300 ease-out hover:bg-brand/90 disabled:opacity-40" aria-label="Send">
                <PaperPlaneRight className="h-4 w-4" weight="fill" />
              </button>
            </div>
            <p className="caption-5 mt-1.5 text-center text-ink-faint">{voice.error ? tr('say.noMic') : 'AI can make mistakes. Check before acting.'}</p>
          </form>
        </>
      )}
    </section>
  );
}
