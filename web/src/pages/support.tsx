import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { HandHeart } from '@phosphor-icons/react';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, PageHeader, Spinner, useToast } from '../components/ui';
import { NeedsTab } from '../components/opportunities/Needs';
import { ScholarshipsTab } from '../components/opportunities/Scholarships';
import { JobsTab } from '../components/opportunities/Jobs';
import { useApi } from '../lib/hooks';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { timeAgo } from '../lib/format';
import { useT, type Key } from '../lib/i18n';

type Tab = 'support' | 'scholarships' | 'jobs';
const LABEL: Record<Tab, Key> = { support: 'bell.topic.support', scholarships: 'opp.s.offers', jobs: 'bell.topic.jobs' };

/** /app/support: help for learners, scholarships and jobs. Staff who only look see the open jobs. */
export function SupportPage() {
  const t = useT();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const support = can('institution.manage', 'students.manage', 'finance.manage');
  const jobs = can('staff.manage', 'attendance.clock', 'staff.view');
  const tabs: Tab[] = [...(support ? (['support', 'scholarships'] as Tab[]) : []), ...(jobs ? (['jobs'] as Tab[]) : [])];
  const tab = tabs.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : tabs[0];
  return (
    <div>
      <PageHeader title={support ? t('nav.support') : t('bell.topic.jobs')} />
      {tabs.length > 1 && (
        <div className="-mx-4 mb-5 flex gap-1 overflow-x-auto border-b border-surface-line px-4 sm:mx-0 sm:px-0" role="tablist">
          {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams({ tab: k }, { replace: true })} className={clsx('-mb-px min-h-11 whitespace-nowrap border-b-2 px-3 text-sm font-semibold transition', tab === k ? 'border-brand text-brand' : 'border-transparent text-ink-soft hover:text-ink')}>{t(LABEL[k])}</button>)}
        </div>
      )}
      {tab === 'support' ? <NeedsTab /> : tab === 'scholarships' ? <ScholarshipsTab /> : tab === 'jobs' ? <JobsTab /> : null}
    </div>
  );
}

// ═════════════ /platform/posts: Owlbrain looks at what the public sees
interface Post { kind: 'need' | 'offer' | 'job'; id: string; title: string; text: string; school: string; at: string; status: string; takenDownAt: string | null; takenDownReason: string | null; reports: number; why: { reason: string; detail: string | null; at: string }[] }
const KIND = { need: 'Support', offer: 'Scholarship', job: 'Job' };
const WHY: Record<string, string> = { asks_money: 'Asks for money strangely', names_child: 'Shows who a child is', not_true: 'Not true', other: 'Something else' };
export function PlatformPostsPage() {
  const { me } = useAuth();
  const { data, error, reload } = useApi<{ available: boolean; posts: Post[] }>(me?.user?.isPlatformAdmin ? '/platform/opportunities' : null);
  if (!me?.user?.isPlatformAdmin) return <div className="p-6"><ErrorState error={new Error('Platform administrators only')} /></div>;
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <PageHeader title="Public posts" description="Support, scholarships and jobs from every school. Reported ones come first." actions={<Link to="/platform"><Button variant="secondary" className="min-h-11">Back</Button></Link>} />
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Spinner /> : !data.posts.length ? <Card><EmptyState icon={<HandHeart />} title={data.available ? 'Nothing published yet' : 'Needs database update 0037'} /></Card> : <ul className="space-y-3">{data.posts.map((p) => <li key={p.id}><PostRow p={p} reload={reload} /></li>)}</ul>}
    </div>
  );
}
function PostRow({ p, reload }: { p: Post; reload: () => void }) {
  const toast = useToast();
  const [taking, setTaking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (action: 'take_down' | 'restore' | 'fine', said: string) => {
    setBusy(true);
    try { await api.post(`/platform/opportunities/${p.kind}/${p.id}`, { action, reason }); toast(said); setTaking(false); reload(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <div className="card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><p className="font-semibold">{p.title}</p><p className="caption-5 text-ink-soft">{KIND[p.kind]} · {p.school} · {timeAgo(p.at)}</p></div><div className="flex gap-1.5">{p.takenDownAt && <Badge tone="bad">Taken down</Badge>}{p.reports > 0 && <Badge tone="warn">{p.reports} {p.reports === 1 ? 'report' : 'reports'}</Badge>}</div></div>
      {p.text && <p className="body-6 mt-2 line-clamp-4 whitespace-pre-line">{p.text}</p>}
      {p.why.length > 0 && <ul className="mt-2 space-y-1">{p.why.map((w, i) => <li key={i} className="body-6 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">{WHY[w.reason] ?? w.reason}{w.detail && `: ${w.detail}`}</li>)}</ul>}
      {p.takenDownReason && <div className="mt-2"><Alert tone="bad">{p.takenDownReason}</Alert></div>}
      {taking ? (
        <div className="mt-3 space-y-3"><Field label="Why? The school will read this."><Input className="min-h-11" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field><div className="flex gap-2"><Button variant="danger" className="min-h-11" loading={busy} disabled={!reason.trim()} onClick={() => act('take_down', 'Taken down')}>Take it down</Button><Button variant="ghost" className="min-h-11" onClick={() => setTaking(false)}>Cancel</Button></div></div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">{p.takenDownAt ? <Button variant="secondary" className="min-h-11" loading={busy} onClick={() => act('restore', 'Back online')}>Put it back</Button> : <Button variant="secondary" className="min-h-11" onClick={() => setTaking(true)}>Take down</Button>}{p.reports > 0 && !p.takenDownAt && <Button variant="ghost" className="min-h-11" loading={busy} onClick={() => act('fine', 'Reports cleared')}>It is fine</Button>}</div>
      )}
    </div>
  );
}
