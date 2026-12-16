import { say } from '../lib/say';
import { useEffect, useMemo, useState } from 'react';
import { clsx } from 'clsx';
import { PaperPlaneTilt, ArrowCounterClockwise } from '@phosphor-icons/react';
import { Mail, Phone, Plus, Search, Info, Users, X } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtNum, fmtTime } from '../lib/format';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, Stat, useToast, type Tone } from '../components/ui';

// ───── SMS maths (mirrors server/src/core/messaging/templates.ts)
const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';
const smsSafe = (t: string) => t.replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...');
function segments(text: string) {
  let gsm = true;
  let units = 0;
  for (const ch of text) {
    if (GSM.includes(ch)) units += 1;
    else if (GSM_EXT.includes(ch)) units += 2;
    else { gsm = false; break; }
  }
  if (!gsm) units = [...text].length;
  const single = gsm ? 160 : 70, multi = gsm ? 153 : 67;
  return { characters: [...text].length, units, gsm, segments: units === 0 ? 0 : units <= single ? 1 : Math.ceil(units / multi), limit: units <= single ? single : multi * Math.ceil(units / multi) };
}

const STATUS_TONE: Record<string, Tone> = { simulated: 'brand', sent: 'ok', delivered: 'ok', failed: 'bad', queued: 'warn', skipped: 'neutral' };
const STATUS_LABEL: Record<string, string> = { simulated: 'Simulated', sent: 'Sent', delivered: 'Delivered', failed: 'Failed', queued: 'Queued', skipped: 'Skipped' };

export function MessagesPage() {
  const { can } = useAuth();
  const meta = useApi<any>('/messages/meta');
  const stats = useApi<any>('/messages/stats');
  const [composing, setComposing] = useState(false);
  const [outboxKey, setOutboxKey] = useState(0);

  if (meta.error) return <div><PageHeader title="Messages & SMS" /><ErrorState error={meta.error} onRetry={meta.reload} /></div>;
  if (!meta.data) return <Spinner />;
  const m = meta.data;
  const refresh = () => { stats.reload(); meta.reload(); setOutboxKey((k) => k + 1); };

  return (
    <div>
      <PageHeader
        eyebrow="Communication"
        title="Messages & SMS"
        description={say('Every SMS Owlbrain sends to guardians and staff, including automatic absence alerts.')}
        actions={can('messages.send') && <Button onClick={() => setComposing(true)}><PaperPlaneTilt className="h-4 w-4" /> New SMS</Button>}
      />
      <div className="mb-4">
        {m.provider.live ? (
          <Alert tone="ok" title="Live: Africa's Talking">{m.provider.description}</Alert>
        ) : (
          <Alert tone="warn" title="Simulated: messages are recorded here but not sent">{say('No SMS leaves Owlbrain until an SMS provider (Africa\'s Talking) is connected. Contact guardians directly for anything urgent.')}</Alert>
        )}
      </div>
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Sent this week" value={fmtNum(stats.data?.sent)} sub="Delivered to a provider" />
        <Stat label="Simulated this week" value={fmtNum(stats.data?.simulated)} sub="Recorded, not sent" tone="neutral" />
        <Stat label="Failed this week" value={fmtNum(stats.data?.failed)} tone={stats.data?.failed ? 'bad' : undefined} sub={stats.data?.failedAll ? `${stats.data.failedAll} failed in total` : 'Nothing to retry'} />
        <Stat label="Cost per SMS" value={`${m.currency} ${m.costPerSegment}`} sub={<CostEditor meta={m} onSaved={meta.reload} />} />
      </div>
      <Outbox key={outboxKey} meta={m} onChange={refresh} />
      {composing && <Compose meta={m} onClose={() => setComposing(false)} onSent={() => { setComposing(false); refresh(); }} />}
    </div>
  );
}

function CostEditor({ meta, onSaved }: { meta: any; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(String(meta.costPerSegment));
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  if (!meta.canSend) return <>Used for estimates</>;
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api.put('/messages/settings', { costPerSegment: Number(v) }); toast('SMS cost updated'); setOpen(false); onSaved(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <>
      <button className="text-brand hover:underline" onClick={() => setOpen(true)}>Change estimate</button>
      <Modal open={open} onClose={() => setOpen(false)} title="SMS cost estimate">
        <div className="space-y-4">
          <p className="body-6 text-ink-soft">What your provider charges per SMS segment. Only used to estimate cost before sending.</p>
          <Field label={`${meta.currency} per SMS segment`} error={fieldError(err, 'costPerSegment') ?? (err instanceof Error ? err.message : undefined)}>
            <Input type="number" min={0} step={0.1} value={v} onChange={(e) => setV(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></div>
        </div>
      </Modal>
    </>
  );
}

// ───── Outbox
function Outbox({ meta, onChange }: { meta: any; onChange: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const [f, setF] = useState({ status: '', template: '', from: '', to: '', q: '' });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<any>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => setF((x) => ({ ...x, q: search })), 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => setPage(1), [f]);
  const qs = new URLSearchParams(Object.entries({ ...f, page: String(page) }).filter(([, v]) => v)).toString();
  const { data, error, loading, reload } = useApi<any>(`/messages?${qs}`);
  const retry = async (id: string) => {
    setRetrying(id);
    try { await api.post(`/messages/${id}/retry`); toast(meta.provider.live ? 'Message queued again' : 'Message re-recorded (simulated)'); reload(); onChange(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setRetrying(null); }
  };
  const filtered = Object.values(f).some(Boolean);
  return (
    <Card title="Outbox" subtitle={data ? `${fmtNum(data.total)} message${data.total === 1 ? '' : 's'}` : undefined}>
      <div className="grid gap-2 border-b border-surface-line p-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="relative lg:col-span-2">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-faint" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search recipient name or phone" className="pl-9" aria-label="Search recipient" />
        </div>
        <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status">
          <option value="">All statuses</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Select value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })} aria-label="Template">
          <option value="">All message types</option>
          {meta.templateFilters.map((t: any) => <option key={t.key} value={t.key}>{t.name}</option>)}
        </Select>
        <div className="flex gap-2">
          <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="From date" />
          <Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="To date" />
        </div>
      </div>
      {error ? <div className="p-4"><ErrorState error={error} onRetry={reload} /></div> : loading && !data ? <div className="p-4"><Spinner /></div> : data.rows.length === 0 ? (
        <EmptyState icon={<Mail className="h-5 w-5" />} title={filtered ? 'No messages match these filters' : 'No messages yet'} description={filtered ? 'Try a wider date range or clear the filters.' : 'Absence alerts and messages you send appear here.'} action={filtered && <Button variant="secondary" size="sm" onClick={() => { setSearch(''); setF({ status: '', template: '', from: '', to: '', q: '' }); }}>Clear filters</Button>} />
      ) : (
        <>
          <ul className="divide-y divide-surface-line">
            {data.rows.map((r: any) => (
              <li key={r.id} className="flex items-start gap-3 px-4 py-3 hover:bg-surface-sunken/50 sm:px-5">
                <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(r)}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{r.toName ?? r.to}</span>
                    <span className="text-xs text-ink-faint">{r.to}</span>
                    <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status] ?? r.status}</Badge>
                    <Badge>{r.templateName}</Badge>
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{r.body}</p>
                  {r.error && <p className="mt-1 text-xs text-bad">{r.error}</p>}
                </button>
                <div className="shrink-0 text-right">
                  <p className="text-xs text-ink-soft">{fmtDate(r.createdAt)} · {fmtTime(r.createdAt)}</p>
                  <p className="text-xs text-ink-faint">{r.segments} SMS</p>
                  {r.status === 'failed' && can('messages.send') && <Button size="sm" variant="secondary" className="mt-1" loading={retrying === r.id} onClick={() => retry(r.id)}><ArrowCounterClockwise className="h-3.5 w-3.5" /> Retry</Button>}
                </div>
              </li>
            ))}
          </ul>
          {data.total > data.pageSize && (
            <div className="flex items-center justify-between border-t border-surface-line px-4 py-3 text-sm">
              <span className="text-ink-soft">Page {page} of {Math.ceil(data.total / data.pageSize)}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
                <Button size="sm" variant="secondary" disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Next</Button>
              </div>
            </div>
          )}
        </>
      )}
      <Modal open={!!open} onClose={() => setOpen(null)} title="Message">
        {open && (
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap gap-2"><Badge tone={STATUS_TONE[open.status]}>{STATUS_LABEL[open.status]}</Badge><Badge>{open.templateName}</Badge><Badge>{open.segments} SMS</Badge></div>
            <p><span className="text-ink-soft">To:</span> {open.toName} ({open.to})</p>
            <p className="whitespace-pre-line rounded-xl bg-surface-sunken p-3">{open.body}</p>
            <p className="text-ink-soft">Created {fmtDate(open.createdAt)} at {fmtTime(open.createdAt)}{open.createdBy ? ` by ${open.createdBy}` : ' automatically'}. Provider: {open.provider === 'africastalking' ? "Africa's Talking" : 'simulated'}.</p>
            {open.error && <Alert tone="bad">{open.error}</Alert>}
          </div>
        )}
      </Modal>
    </Card>
  );
}

// ───── Compose
type AudienceType = 'parents_all' | 'parents_classes' | 'parents_levels' | 'staff_all' | 'people';
const AUDIENCES: { key: AudienceType; label: string; hint: string }[] = [
  { key: 'parents_all', get label() { return say('All parents'); }, get hint() { return say('Every guardian of an active learner'); } },
  { key: 'parents_classes', get label() { return say('Parents of classes'); }, get hint() { return say('Pick one or more classes'); } },
  { key: 'parents_levels', get label() { return say('Parents of grades'); }, hint: 'Pick one or more grades' },
  { key: 'staff_all', label: 'All staff', hint: 'Teaching and support staff' },
  { key: 'people', label: 'People or a number', hint: 'Find a name, or type any phone number or email' },
];

function Compose({ meta, onClose, onSent }: { meta: any; onClose: () => void; onSent: () => void }) {
  const toast = useToast();
  const [type, setType] = useState<AudienceType>('parents_all');
  const [classIds, setClassIds] = useState<string[]>([]);
  const [levelIds, setLevelIds] = useState<string[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [template, setTemplate] = useState('general_notice');
  const [text, setText] = useState(meta.templates[0].body);
  const [preview, setPreview] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<'preview' | 'send' | null>(null);

  const audience = useMemo(() => {
    if (type === 'parents_classes') return { type, classIds };
    if (type === 'parents_levels') return { type, levelIds };
    if (type === 'people')
      return {
        type,
        guardianIds: people.filter((p) => p.kind === 'guardian').map((p) => p.id),
        staffIds: people.filter((p) => p.kind === 'staff').map((p) => p.id),
        numbers: people.filter((p) => p.kind === 'number').map((p) => p.id),
        emails: people.filter((p) => p.kind === 'email').map((p) => p.id),
      };
    return { type };
  }, [type, classIds, levelIds, people]);
  useEffect(() => setPreview(null), [audience, text]);

  // Live estimate with typical merge values; the preview shows the exact text per person.
  const sample = smsSafe(text.replace(/\{guardian\}/g, 'Jane').replace(/\{learner\}/g, 'Baraka').replace(/\{school\}/g, meta.school || 'School'));
  const seg = segments(sample);
  const pickTemplate = (key: string) => {
    setTemplate(key);
    const t = meta.templates.find((x: any) => x.key === key);
    if (t) setText(t.body);
  };
  const insert = (field: string) => setText((t: string) => `${t}${t.endsWith(' ') || !t ? '' : ' '}${field}`);

  const run = async (kind: 'preview' | 'send') => {
    setBusy(kind); setErr(null);
    try {
      const payload = { audience, template, body: text };
      if (kind === 'preview') setPreview(await api.post('/messages/preview', payload));
      else {
        const r: any = await api.post('/messages/send', payload);
        toast(meta.provider.live ? `${r.queued} SMS queued` : `${r.queued} SMS recorded (simulated, not sent)`);
        onSent();
      }
    } catch (e) { setErr(e); } finally { setBusy(null); }
  };

  return (
    <Modal open onClose={onClose} title="New SMS" wide>
      <div className="space-y-5">
        {!meta.provider.live && <Alert tone="warn">Simulated: messages will be recorded in the outbox but not sent to phones.</Alert>}
        <div>
          <p className="label">Send to</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {AUDIENCES.map((a) => (
              <button key={a.key} onClick={() => setType(a.key)} aria-pressed={type === a.key}
                className={clsx('rounded-xl border p-3 text-left transition duration-300 ease-out', type === a.key ? 'border-brand bg-brand-soft' : 'border-surface-line hover:bg-surface-sunken')}>
                <p className="body-5 font-semibold">{a.label}</p>
                <p className="caption-5 text-ink-soft">{a.hint}</p>
              </button>
            ))}
          </div>
          {fieldError(err, 'audience') && <p className="caption-4 mt-1 text-bad">{fieldError(err, 'audience')}</p>}
        </div>
        {type === 'parents_classes' && <Chips items={meta.classes} selected={classIds} onChange={setClassIds} />}
        {type === 'parents_levels' && <Chips items={meta.levels} selected={levelIds} onChange={setLevelIds} />}
        {type === 'people' && <PeoplePicker value={people} onChange={setPeople} />}

        <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
          <Field label="Template">
            <Select value={template} onChange={(e) => pickTemplate(e.target.value)}>
              {meta.templates.map((t: any) => <option key={t.key} value={t.key}>{t.name}</option>)}
            </Select>
          </Field>
          <div className="flex items-end gap-1">
            {['{guardian}', '{learner}', '{school}'].map((f) => <Button key={f} size="sm" variant="secondary" onClick={() => insert(f)}>{f}</Button>)}
          </div>
        </div>
        <Field label="Message" error={fieldError(err, 'body')}>
          <textarea className="input min-h-[120px] py-2" value={text} onChange={(e) => setText(e.target.value)} maxLength={918} />
        </Field>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft">
          <span className="tabular-nums">{seg.units} / {seg.limit} characters</span>
          <span className={clsx('tabular-nums', seg.segments > 1 && 'text-warn')}>{seg.segments} SMS per person</span>
          {!seg.gsm && <span className="text-warn">Contains special characters or emoji: each SMS holds only 70 characters</span>}
          <span className="flex items-center gap-1"><Info className="h-3.5 w-3.5" /> Counted with sample names; {'{guardian}'}{say(' becomes each parent’s first name, ')}{'{learner}'} their children at the school.</span>
        </div>

        {preview && <PreviewPanel p={preview} />}
        {err instanceof Error && !fieldError(err, 'body') && !fieldError(err, 'audience') && <Alert tone="bad">{err.message}</Alert>}

        <div className="flex flex-wrap justify-end gap-2 border-t border-surface-line pt-4">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="secondary" loading={busy === 'preview'} onClick={() => run('preview')}><Users className="h-4 w-4" /> Preview recipients</Button>
          <Button loading={busy === 'send'} disabled={!preview || preview.recipients === 0} onClick={() => run('send')} title={!preview ? 'Preview recipients first' : undefined}>
            <PaperPlaneTilt className="h-4 w-4" /> {preview ? `Send to ${fmtNum(preview.recipients)}` : 'Send'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function Chips({ items, selected, onChange }: { items: any[]; selected: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((i) => {
        const on = selected.includes(i.id);
        return (
          <button key={i.id} aria-pressed={on} onClick={() => onChange(on ? selected.filter((x) => x !== i.id) : [...selected, i.id])}
            className={clsx('rounded-full border px-3 py-1 text-sm transition duration-300 ease-out', on ? 'border-brand bg-brand text-white' : 'border-surface-line hover:bg-surface-sunken')}>
            {i.name} <span className={on ? 'text-white/80' : 'text-ink-faint'}>· {i.learners}</span>
          </button>
        );
      })}
    </div>
  );
}

/** A typed phone number or email, to send to someone who is not on the system. */
function typedContact(q: string): { kind: 'number' | 'email'; id: string; name: string } | null {
  const t = q.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return { kind: 'email', id: t.toLowerCase(), name: t.toLowerCase() };
  if (/^\+?[\d\s-]{9,16}$/.test(t) && t.replace(/\D/g, '').length >= 9) return { kind: 'number', id: t.replace(/[\s-]/g, ''), name: t.replace(/[\s-]/g, '') };
  return null;
}

function PeoplePicker({ value, onChange }: { value: any[]; onChange: (v: any[]) => void }) {
  const [q, setQ] = useState('');
  const typed = typedContact(q);
  const addTyped = () => {
    if (!typed) return;
    if (!value.some((v) => v.kind === typed.kind && v.id === typed.id)) onChange([...value, typed]);
    setQ('');
  };
  const [results, setResults] = useState<any[]>([]);
  useEffect(() => {
    if (q.trim().length < 2 || typedContact(q)) { setResults([]); return; }
    const t = setTimeout(() => api.get<any[]>(`/messages/people?q=${encodeURIComponent(q.trim())}`).then(setResults).catch(() => setResults([])), 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {value.map((p) => (
            <span key={p.kind + p.id} className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-3 py-1 text-sm">
              {p.kind === 'number' ? <Phone className="h-3.5 w-3.5 text-ink-soft" aria-hidden /> : p.kind === 'email' ? <Mail className="h-3.5 w-3.5 text-ink-soft" aria-hidden /> : null}
              {p.name}
              <button aria-label={`Remove ${p.name}`} onClick={() => onChange(value.filter((x) => x !== p))}><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-faint" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && typed) { e.preventDefault(); addTyped(); } }}
          placeholder="Name, phone number (07…) or email"
          className="pl-9"
          inputMode="text"
        />
      </div>
      {typed && (
        <button type="button" onClick={addTyped} className="flex w-full items-center gap-3 rounded-xl border border-brand/40 bg-brand-soft px-3 py-2.5 text-left transition duration-300 ease-out hover:border-brand">
          {typed.kind === 'number' ? <Phone className="h-4 w-4 text-brand" aria-hidden /> : <Mail className="h-4 w-4 text-brand" aria-hidden />}
          <span className="min-w-0 flex-1">
            <span className="body-5 block truncate">Send to {typed.name}</span>
            <span className="caption-5 text-ink-soft">{typed.kind === 'number' ? 'As an SMS' : 'As an email'} · press Enter</span>
          </span>
          <Plus className="h-4 w-4 text-brand" aria-hidden />
        </button>
      )}
      {results.length > 0 && (
        <ul className="max-h-56 divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
          {results.filter((r) => !value.some((v) => v.id === r.id)).map((r) => (
            <li key={r.kind + r.id}>
              <button className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-sunken" onClick={() => { onChange([...value, r]); setQ(''); }}>
                <span><span className="body-5">{r.name}</span><span className="caption-5 block text-ink-soft">{r.kind === 'staff' ? 'Staff' : say('Guardian')}{r.detail ? ` · ${r.detail}` : ''}</span></span>
                {r.kind === 'guardian' && r.consent !== true && <Badge tone="warn">No SMS consent</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PreviewPanel({ p }: { p: any }) {
  const [showAll, setShowAll] = useState(false);
  return (
    <div className="space-y-3 rounded-2xl bg-surface-sunken p-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div><p className="caption-5 text-ink-soft">Recipients</p><p className="title-2 font-semibold tabular-nums">{fmtNum(p.recipients)}</p></div>
        <div><p className="caption-5 text-ink-soft">Skipped</p><p className="title-2 font-semibold tabular-nums">{fmtNum(p.skipped)}</p></div>
        <div><p className="caption-5 text-ink-soft">SMS segments</p><p className="title-2 font-semibold tabular-nums">{fmtNum(p.segments)}</p></div>
        <div><p className="caption-5 text-ink-soft">Estimated cost</p><p className="title-2 font-semibold tabular-nums">{p.currency} {fmtNum(p.estimatedCost)}</p></div>
      </div>
      {p.skipped > 0 && (
        <p className="caption-4 text-ink-soft">
          Not sent: {[p.skippedBreakdown.noConsent && `${p.skippedBreakdown.noConsent} without SMS consent`, p.skippedBreakdown.noPhone && `${p.skippedBreakdown.noPhone} without a phone number`, p.skippedBreakdown.duplicatePhone && `${p.skippedBreakdown.duplicatePhone} sharing a phone number`].filter(Boolean).join(', ')}.
          {' '}{say('Guardians with several children get one message.')}
        </p>
      )}
      {p.emails > 0 && <p className="caption-4 text-ink-soft">{p.emails === 1 ? '1 goes' : `${p.emails} go`} by email (no SMS charge).</p>}
      {!p.provider.live && <p className="caption-4 text-warn">Simulated: estimated cost only, nothing will be charged or sent.</p>}
      {p.sample.length > 0 && (
        <ul className="space-y-2">
          {(showAll ? p.sample : p.sample.slice(0, 3)).map((s: any, i: number) => (
            <li key={i} className="rounded-xl bg-white p-3 text-sm shadow-card">
              <p className="caption-4 text-ink-soft">{s.name} · {s.phone} · {s.segments} SMS</p>
              <p className="mt-1">{s.body}</p>
            </li>
          ))}
        </ul>
      )}
      {p.sample.length > 3 && <button className="caption-4 text-brand hover:underline" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show ${p.sample.length - 3} more examples`}</button>}
    </div>
  );
}
