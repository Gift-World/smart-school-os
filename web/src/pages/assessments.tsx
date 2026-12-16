import { say } from '../lib/say';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { DownloadSimple, Printer, PencilSimple, Paperclip, Trash, ChatText, LinkSimple } from '@phosphor-icons/react';
import { ArrowLeft, CheckCheck, ClipboardList, Plus, Star, AlertTriangle, WifiOff, CalendarCheck2 } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtLongDate, schoolToday } from '../lib/format';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Progress, Select, Spinner, Stat, useToast } from '../components/ui';

// ═════════════ Shared bits
type Band = 'EE' | 'ME' | 'AE' | 'BE';
interface Level { code: string; label: string; points: number; band: Band; descriptor: string; minPercent: number }
const bandOf = (code?: string | null) => (code ? (code.slice(0, 2) as Band) : null);
const SOLID: Record<Band, string> = { EE: 'bg-growth text-white border-growth', ME: 'bg-brand text-white border-brand', AE: 'bg-amber-500 text-white border-amber-500', BE: 'bg-red-500 text-white border-red-500' };
const SOFT: Record<Band, string> = { EE: 'bg-growth-soft text-growth', ME: 'bg-brand-soft text-brand', AE: 'bg-amber-50 text-amber-700', BE: 'bg-red-50 text-red-700' };
const KINDS: { key: string; label: string }[] = [
  { key: 'formative', label: 'Formative' },
  { key: 'observation', label: 'Observation' },
  { key: 'written_test', label: 'Written test' },
  { key: 'project', label: 'Project' },
  { key: 'summative', label: 'Summative' },
];
const kindLabel = (k: string) => KINDS.find((x) => x.key === k)?.label ?? k;
/** Plain words for younger learners and families. */
const FRIENDLY: Record<Band, string> = { EE: 'Exceeding expectations', ME: 'Meeting expectations', AE: 'Getting there', BE: 'Needs more support' };
const KID: Record<Band, string> = { EE: 'Amazing work!', ME: 'Doing well', AE: 'Getting there', BE: 'Let’s practise more' };

function LevelChip({ code, label, className, title }: { code?: string | null; label?: string; className?: string; title?: string }) {
  const b = bandOf(code);
  if (!b) return <span className={clsx('inline-flex rounded-md px-1.5 py-0.5 text-xs text-ink-faint', className)}>—</span>;
  return <span title={title ?? label} className={clsx('inline-flex items-center justify-center rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums', SOFT[b], className)}>{code}</span>;
}

async function apiDelete(path: string) {
  const res = await fetch(`/api${path}`, { method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
  if (!res.ok) {
    const d = await res.json().catch(() => null);
    throw new ApiError(res.status, d?.error ?? `Request failed (${res.status})`);
  }
}

function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { key: T; label: string }[] }) {
  return (
    <div className="mb-4 flex max-w-full overflow-x-auto">
      <div className="inline-flex rounded-lg border border-surface-line bg-white p-0.5 text-sm" role="tablist">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)} className={clsx('whitespace-nowrap rounded-md px-3 py-1.5 sm:px-4', value === t.key ? 'bg-brand text-white' : 'text-ink-soft hover:text-ink')}>{t.label}</button>
        ))}
      </div>
    </div>
  );
}

// ═════════════ Assessments home
type Tab = 'areas' | 'summary' | 'attention' | 'setup';

export function AssessmentsPage() {
  const [periodId, setPeriodId] = useState('');
  const { data, error, loading, reload } = useApi<any>(`/assessments/overview${periodId ? `?periodId=${periodId}` : ''}`);
  const [tab, setTab] = useState<Tab>('areas');
  const [creating, setCreating] = useState<null | { classId?: string; subjectId?: string }>(null);
  const [classF, setClassF] = useState('');
  const [subjectF, setSubjectF] = useState('');

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  const areas: any[] = data.areas;
  const classes = [...new Map(areas.map((a) => [a.classId, a.className])).entries()].map(([id, name]) => ({ id, name }));
  const subjects = [...new Map(areas.map((a) => [a.subjectId, a.subjectName])).entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  const shown = areas.filter((a) => (!classF || a.classId === classF) && (!subjectF || a.subjectId === subjectF));
  const tabs: { key: Tab; label: string }[] = [
    { key: 'areas', label: data.seesAll ? 'School overview' : say('My learning areas') },
    { key: 'summary', label: say('Class summary') },
    { key: 'attention', label: 'Needs attention' },
    ...(data.canManage ? [{ key: 'setup' as Tab, label: 'Rubric & strands' }] : []),
  ];

  return (
    <div>
      <PageHeader
        eyebrow="CBE assessment"
        title="Assessments"
        description={`${data.period.name} · ${data.rubric.name}`}
        actions={
          <>
            <Select aria-label="Term" value={periodId || data.period.id} onChange={(e) => setPeriodId(e.target.value)} className="w-auto">
              {data.periods.map((p: any) => <option key={p.id} value={p.id}>{p.name}{p.isCurrent ? ' (current)' : ''}</option>)}
            </Select>
            {data.canRecord && areas.length > 0 && <Button onClick={() => setCreating({ classId: classF || undefined, subjectId: subjectF || undefined })}><Plus className="h-4 w-4" /> New assessment</Button>}
          </>
        }
      />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />

      {tab === 'areas' && (
        <>
          {data.seesAll && (
            <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label={say('Coverage this term')} value={data.totals.coveragePct == null ? '—' : `${data.totals.coveragePct}%`} sub={say('Learning areas with at least one assessment')} tone={data.totals.coveragePct >= 90 ? 'ok' : data.totals.coveragePct >= 70 ? 'warn' : 'bad'} />
              <Stat label="Assessed in last 14 days" value={data.totals.recentCoveragePct == null ? '—' : `${data.totals.recentCoveragePct}%`} sub={say('Of class learning areas')} />
              <Stat label="Results recorded" value={data.totals.recordedPct == null ? '—' : `${data.totals.recordedPct}%`} sub={`${data.totals.assessments} assessments`} />
              <Stat label="Waiting for results" value={data.totals.pending} sub="Assessments not fully recorded" tone={data.totals.pending ? 'warn' : 'ok'} />
            </div>
          )}
          {areas.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-2">
              <Select aria-label={say('Filter by class')} value={classF} onChange={(e) => setClassF(e.target.value)} className="w-auto">
                <option value="">{say('All classes')}</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
              <Select aria-label={say('Filter by learning area')} value={subjectF} onChange={(e) => setSubjectF(e.target.value)} className="w-auto">
                <option value="">{say('All learning areas')}</option>
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </div>
          )}
          {areas.length === 0 ? (
            <Card><EmptyState icon={<ClipboardList className="h-5 w-5" />} title={say('No learning areas assigned to you yet')} description={say('Once you are allocated a class or learning area, it will appear here so you can record assessments.')} /></Card>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((a) => <AreaCard key={`${a.classId}:${a.subjectId}`} a={a} canRecord={data.canRecord && (a.mine || data.canManage)} onNew={() => setCreating({ classId: a.classId, subjectId: a.subjectId })} onOpen={() => { setClassF(a.classId); setSubjectF(a.subjectId); }} />)}
            </div>
          )}
          {(classF || subjectF) && <AssessmentList periodId={data.period.id} classId={classF} subjectId={subjectF} />}
        </>
      )}
      {tab === 'summary' && <ClassSummary classes={classes} periodId={data.period.id} />}
      {tab === 'attention' && <NeedsAttention periodId={data.period.id} />}
      {tab === 'setup' && <RubricAndStrands subjects={subjects} onChanged={reload} />}
      {creating && <NewAssessmentModal areas={areas.filter((a) => a.mine || data.canManage)} defaults={creating} periodId={data.period.id} onClose={() => setCreating(null)} />}
    </div>
  );
}

function AreaCard({ a, canRecord, onNew, onOpen }: { a: any; canRecord: boolean; onNew: () => void; onOpen: () => void }) {
  const days = a.lastAssessedOn ? Math.round((Date.parse(schoolToday()) - Date.parse(a.lastAssessedOn)) / 86400000) : null;
  const stale = days == null || days > 14;
  return (
    <div className="card flex flex-col p-4 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
      <button className="text-left" onClick={onOpen}>
        <p className="caption-4 text-ink-soft">{a.className}</p>
        <p className="title-3 font-semibold">{a.subjectName}</p>
        <p className="caption-5 mt-0.5 text-ink-soft">{a.teacherName ?? <span className="text-warn">{say('No teacher assigned')}</span>} · {a.learners}{say(' learners')}</p>
      </button>
      <div className="mt-3 flex items-center gap-2">
        <div className="flex-1"><Progress value={a.recordedPct ?? 0} tone={a.recordedPct == null ? 'brand' : a.recordedPct >= 95 ? 'ok' : a.recordedPct >= 70 ? 'warn' : 'bad'} /></div>
        <span className="caption-4 tabular-nums text-ink-soft">{a.recordedPct == null ? 'No results' : `${a.recordedPct}%`}</span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
        <Badge>{a.assessments} assessment{a.assessments === 1 ? '' : 's'}</Badge>
        {a.pending > 0 && <Badge tone="warn">{a.pending} to finish</Badge>}
        <Badge tone={stale ? 'warn' : 'ok'}>{days == null ? 'Not assessed yet' : days === 0 ? 'Assessed today' : `Last ${days} d ago`}</Badge>
      </div>
      <div className="mt-auto flex gap-2 pt-3">
        <Button variant="secondary" size="sm" onClick={onOpen}>View</Button>
        {canRecord && <Button size="sm" onClick={onNew}><Plus className="h-3.5 w-3.5" /> New</Button>}
      </div>
    </div>
  );
}

function AssessmentList({ periodId, classId, subjectId }: { periodId: string; classId: string; subjectId: string }) {
  const qs = new URLSearchParams({ periodId, ...(classId ? { classId } : {}), ...(subjectId ? { subjectId } : {}) });
  const { data, error, reload } = useApi<any[]>(`/assessments?${qs}`);
  return (
    <Card className="mt-4" title="Assessments" subtitle={data ? say`${data.length} this term` : undefined}>
      {error ? <div className="p-4"><ErrorState error={error} onRetry={reload} /></div> : !data ? <div className="p-4"><Progress value={30} /></div> : data.length === 0 ? (
        <EmptyState title="No assessments yet" description="Create one to start recording levels." />
      ) : (
        <ul className="divide-y divide-surface-line">
          {data.map((a) => (
            <li key={a.id}>
              <Link to={`/app/assessments/${a.id}`} className="flex items-center gap-3 px-4 py-3 transition hover:bg-surface-sunken sm:px-5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{a.title}</p>
                  <p className="caption-5 truncate text-ink-soft">{a.className} · {a.subjectName} · {kindLabel(a.kind)}{a.strandName ? ` · ${a.strandName}` : ''} · {fmtDate(a.assessedOn)}</p>
                </div>
                <Badge tone={a.recorded >= a.learners ? 'ok' : a.recorded ? 'warn' : 'neutral'}>{a.recorded} of {a.learners}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function NewAssessmentModal({ areas, defaults, periodId, onClose }: { areas: any[]; defaults: { classId?: string; subjectId?: string }; periodId: string; onClose: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const classes = [...new Map(areas.map((a) => [a.classId, a.className])).entries()];
  const [f, setF] = useState(() => {
    const first = areas.find((a) => (!defaults.classId || a.classId === defaults.classId) && (!defaults.subjectId || a.subjectId === defaults.subjectId)) ?? areas[0];
    return { classId: first?.classId ?? '', subjectId: first?.subjectId ?? '', kind: 'formative', title: '', assessedOn: schoolToday(), maxScore: '20', strandId: '', subStrandId: '', description: '' };
  });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const subjects = areas.filter((a) => a.classId === f.classId);
  const { data: strands } = useApi<any[]>(f.subjectId ? `/assessments/strands?subjectId=${f.subjectId}` : null);
  const strand = strands?.find((s) => s.id === f.strandId);
  const subStrand = strand?.subStrands.find((s: any) => s.id === f.subStrandId);
  const subjectName = subjects.find((s) => s.subjectId === f.subjectId)?.subjectName ?? '';
  const suggested = f.kind === 'summative' ? `End of term ${subjectName} assessment` : f.kind === 'project' ? `${strand?.name ?? subjectName} project` : f.kind === 'observation' ? `Observation: ${subStrand?.name ?? strand?.name ?? subjectName}` : f.kind === 'written_test' ? `${subStrand?.name ?? strand?.name ?? subjectName} quiz` : `${subStrand?.name ?? strand?.name ?? subjectName} task`;

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ id: string }>('/assessments', {
        classId: f.classId, subjectId: f.subjectId, periodId, kind: f.kind, title: f.title.trim() || suggested, assessedOn: f.assessedOn,
        maxScore: f.kind === 'written_test' && f.maxScore ? Number(f.maxScore) : null, strandId: f.strandId || null, subStrandId: f.subStrandId || null, description: f.description || null,
      });
      toast(say('Assessment created. Tap a level for each learner.'));
      nav(`/app/assessments/${r.id}`);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="New assessment">
      <div className="space-y-4">
        {err instanceof ApiError && !err.fields && <Alert tone="bad">{err.message}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={say('Class')}>
            <Select value={f.classId} onChange={(e) => { const c = e.target.value; setF({ ...f, classId: c, subjectId: areas.find((a) => a.classId === c)?.subjectId ?? '', strandId: '', subStrandId: '' }); }}>
              {classes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </Select>
          </Field>
          <Field label={say('Learning area')} error={fieldError(err, 'subjectId')}>
            <Select value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: e.target.value, strandId: '', subStrandId: '' })}>
              {subjects.map((s) => <option key={s.subjectId} value={s.subjectId}>{s.subjectName}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Kind">
          <div className="flex flex-wrap gap-1.5" role="radiogroup">
            {KINDS.map((k) => (
              <button key={k.key} type="button" role="radio" aria-checked={f.kind === k.key} onClick={() => setF({ ...f, kind: k.key })} className={clsx('rounded-lg border px-3 py-1.5 text-sm font-medium transition', f.kind === k.key ? 'border-brand bg-brand text-white' : 'border-surface-line bg-white text-ink-soft')}>{k.label}</button>
            ))}
          </div>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Strand (optional)" error={fieldError(err, 'strandId')}>
            <Select value={f.strandId} onChange={(e) => setF({ ...f, strandId: e.target.value, subStrandId: '' })}>
              <option value="">{say('Whole learning area')}</option>
              {strands?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Sub-strand (optional)" error={fieldError(err, 'subStrandId')}>
            <Select value={f.subStrandId} onChange={(e) => setF({ ...f, subStrandId: e.target.value })} disabled={!strand?.subStrands.length}>
              <option value="">Any</option>
              {strand?.subStrands.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Title" error={fieldError(err, 'title')} hint={f.title ? undefined : `Leave blank to use “${suggested}”`}>
          <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={suggested} maxLength={160} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date" error={fieldError(err, 'assessedOn')}><Input type="date" value={f.assessedOn} onChange={(e) => setF({ ...f, assessedOn: e.target.value })} /></Field>
          {f.kind === 'written_test' && <Field label="Score out of" hint="Scores map to levels automatically" error={fieldError(err, 'maxScore')}><Input type="number" min={1} max={1000} inputMode="numeric" value={f.maxScore} onChange={(e) => setF({ ...f, maxScore: e.target.value })} /></Field>}
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={submit} disabled={!f.classId || !f.subjectId}>Create and record</Button>
        </div>
      </div>
    </Modal>
  );
}

// ───── Class summary
function ClassSummary({ classes, periodId }: { classes: { id: string; name: string }[]; periodId: string }) {
  const [classId, setClassId] = useState(classes[0]?.id ?? '');
  const [printing, setPrinting] = useState(false);
  const { data, error, loading, reload } = useApi<any>(classId ? `/assessments/summary?classId=${classId}&periodId=${periodId}` : null);
  if (!classes.length) return <Card><EmptyState title={say('No classes to summarise')} /></Card>;
  const flagged = data?.learners.filter((l: any) => l.flagged).length ?? 0;
  return (
    <Card
      title={data ? say`${data.class.name}: learning areas this term` : say('Class summary')}
      subtitle={data ? say`${data.learners.length} learners · ${flagged} below expectation in 2 or more areas` : undefined}
      action={
        <div className="flex flex-wrap gap-2">
          <Select aria-label={say('Class')} value={classId} onChange={(e) => setClassId(e.target.value)} className="h-8 w-auto py-1 text-sm">
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          {classId && <a href={`/api/assessments/export?classId=${classId}&periodId=${periodId}`} download><Button variant="secondary" size="sm"><DownloadSimple className="h-4 w-4" /> KNEC SBA CSV</Button></a>}
          {classId && <Button size="sm" onClick={() => setPrinting(true)}><Printer className="h-4 w-4" /> Print all report cards</Button>}
        </div>
      }
    >
      {printing && data && <BulkReportCards classId={classId} className={data.class.name} periodId={periodId} onClose={() => setPrinting(false)} />}
      {error ? <div className="p-4"><ErrorState error={error} onRetry={reload} /></div> : loading || !data ? <div className="p-5"><Progress value={40} /></div> : data.learners.length === 0 ? <EmptyState title={say('No learners in this class')} /> : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-surface-line bg-surface-sunken/60">
                <tr>
                  <th className="th sticky left-0 z-10 bg-surface-sunken">{say('Learner')}</th>
                  {data.subjects.map((s: any) => <th key={s.id} className="th whitespace-nowrap text-center" title={s.name}>{s.name.length > 12 ? s.name.split(/[ &]+/).map((w: string) => w[0]).join('') : s.name}</th>)}
                  <th className="th text-center">Overall</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-line">
                {data.learners.map((l: any) => (
                  <tr key={l.id} className={clsx(l.flagged && 'bg-red-50/60')}>
                    <td className={clsx('td sticky left-0 z-10 whitespace-nowrap', l.flagged ? 'bg-red-50' : 'bg-white')}>
                      <Link to={`/app/report-cards/${l.id}`} className="font-medium hover:text-brand">{l.firstName} {l.lastName}</Link>
                      {l.flagged && <AlertTriangle className="ml-1 inline h-3.5 w-3.5 text-bad" aria-label="Below expectation in 2 or more areas" />}
                    </td>
                    {data.subjects.map((s: any) => <td key={s.id} className="td text-center"><LevelChip code={l.areas[s.id]?.level} title={l.areas[s.id] ? `${s.name}: ${l.areas[s.id].levelLabel} (avg ${l.areas[s.id].avgPoints}, ${l.areas[s.id].assessments} assessments)` : `${s.name}: not assessed`} /></td>)}
                    <td className="td text-center"><LevelChip code={l.overall?.level} className="min-w-[2.5rem]" /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-surface-line bg-surface-sunken/60">
                <tr>
                  <td className="td sticky left-0 bg-surface-sunken font-medium">{say('Class average')}</td>
                  {data.areaAverages.map((a: any) => <td key={a.subjectId} className="td text-center"><LevelChip code={a.level} title={a.avgPoints ? `Average ${a.avgPoints}` : 'Not assessed'} /></td>)}
                  <td className="td" />
                </tr>
              </tfoot>
            </table>
          </div>
          <RubricKey levels={data.rubric.levels} />
        </>
      )}
    </Card>
  );
}

function RubricKey({ levels }: { levels: Level[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-surface-line px-4 py-3 text-xs text-ink-soft sm:px-5">
      {levels.map((l) => <span key={l.code} className="inline-flex items-center gap-1.5"><LevelChip code={l.code} /> {l.label}</span>)}
    </div>
  );
}

// ───── Needs attention (insights)
function NeedsAttention({ periodId }: { periodId: string }) {
  const { data, error, loading, reload } = useApi<any>(`/assessments/insights?periodId=${periodId}`);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Spinner />;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="lg:col-span-2" title={say('Learners below expectation in 2 or more learning areas')} subtitle={say('Average level Approaching or Below this term. Plan support with the class teacher and family.')}>
        {data.learnersBelowExpectation.length === 0 ? <EmptyState icon={<Star className="h-5 w-5" />} title={say('No learners flagged')} description={say('Every learner is meeting expectations in most learning areas.')} /> : (
          <ul className="divide-y divide-surface-line">
            {data.learnersBelowExpectation.slice(0, 40).map((l: any) => (
              <li key={l.studentId} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                <Avatar name={l.name} size={30} />
                <div className="min-w-0 flex-1">
                  <Link to={`/app/report-cards/${l.studentId}`} className="text-sm font-medium hover:text-brand">{l.name}</Link>
                  <p className="caption-5 text-ink-soft">{l.className} · {l.admissionNo}</p>
                </div>
                <div className="flex flex-wrap gap-1">{l.areas.map((a: any) => <span key={a.subjectId} className={clsx('rounded-md px-1.5 py-0.5 text-xs font-medium', SOFT[a.band as Band])}>{a.subjectName} {a.level}</span>)}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Waiting for results" subtitle="Assessments that are not fully recorded yet">
        {data.pendingRecording.length === 0 ? <EmptyState title="All caught up" /> : (
          <ul className="divide-y divide-surface-line">
            {data.pendingRecording.map((p: any) => (
              <li key={p.assessmentId}>
                <Link to={`/app/assessments/${p.assessmentId}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-sunken sm:px-5">
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{p.title}</p><p className="caption-5 text-ink-soft">{p.className} · {p.subjectName} · {fmtDate(p.assessedOn)}</p></div>
                  <Badge tone="warn">{p.recorded} of {p.learners}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="No assessment in the last 14 days" subtitle={say('Class learning areas that may need a check-in')}>
        {data.staleAreas.length === 0 ? <EmptyState title={say('Every learning area assessed recently')} /> : (
          <ul className="divide-y divide-surface-line">
            {data.staleAreas.map((s: any) => (
              <li key={`${s.classId}:${s.subjectId}`} className="flex items-center gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{s.className} · {s.subjectName}</p><p className="caption-5 text-ink-soft">{s.teacherName ?? say('No teacher assigned')}</p></div>
                <Badge tone={s.lastAssessedOn ? 'warn' : 'bad'}>{s.lastAssessedOn ? `${s.daysSince} days` : say('Never this term')}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ───── Rubric & strands (managers)
function RubricAndStrands({ subjects, onChanged }: { subjects: { id: string; name: string }[]; onChanged: () => void }) {
  const { data: rubrics, reload } = useApi<any[]>('/assessments/rubrics');
  const toast = useToast();
  const [subjectId, setSubjectId] = useState(subjects[0]?.id ?? '');
  const { data: strands, reload: reloadStrands } = useApi<any[]>(subjectId ? `/assessments/strands?subjectId=${subjectId}` : null);
  const [newStrand, setNewStrand] = useState('');
  const [newSub, setNewSub] = useState<Record<string, string>>({});
  const add = async (name: string, parentId?: string) => {
    if (name.trim().length < 2) return;
    try {
      await api.post('/assessments/strands', { subjectId, name, parentId });
      parentId ? setNewSub((s) => ({ ...s, [parentId]: '' })) : setNewStrand('');
      reloadStrands();
    } catch (e) { toast((e as Error).message, 'bad'); }
  };
  const remove = async (id: string, name: string) => {
    if (!confirm(`Remove “${name}”? Assessments linked to it keep their results.`)) return;
    try { await apiDelete(`/assessments/strands/${id}`); reloadStrands(); } catch (e) { toast((e as Error).message, 'bad'); }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
<RubricEditor rubrics={rubrics} onSaved={() => { reload(); onChanged(); }} />
      <Card title="Strands & sub-strands" action={<Select aria-label={say('Learning area')} value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className="h-8 w-auto py-1 text-sm">{subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}>
        <div className="space-y-3 p-4 sm:p-5">
          {!strands ? <Progress value={30} /> : strands.length === 0 ? <p className="body-6 text-ink-soft">{say('No strands yet for this learning area.')}</p> : strands.map((s) => (
            <div key={s.id} className="rounded-xl border border-surface-line p-3">
              <div className="flex items-center gap-2"><p className="flex-1 text-sm font-semibold">{s.name}</p><button className="rounded p-1 text-ink-faint hover:text-bad" aria-label={`Remove ${s.name}`} onClick={() => remove(s.id, s.name)}><Trash className="h-4 w-4" /></button></div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {s.subStrands.map((ss: any) => <span key={ss.id} className="inline-flex items-center gap-1 rounded-full bg-navy/5 px-2 py-0.5 text-xs text-ink-soft">{ss.name}<button aria-label={`Remove ${ss.name}`} className="hover:text-bad" onClick={() => remove(ss.id, ss.name)}>×</button></span>)}
                <form className="inline-flex" onSubmit={(e) => { e.preventDefault(); add(newSub[s.id] ?? '', s.id); }}>
                  <input className="w-36 rounded-full border border-dashed border-surface-line px-2 py-0.5 text-xs" placeholder="+ Sub-strand" value={newSub[s.id] ?? ''} onChange={(e) => setNewSub({ ...newSub, [s.id]: e.target.value })} maxLength={120} />
                </form>
              </div>
            </div>
          ))}
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); add(newStrand); }}>
            <Input value={newStrand} onChange={(e) => setNewStrand(e.target.value)} placeholder="New strand name" maxLength={120} />
            <Button type="submit" variant="secondary" disabled={newStrand.trim().length < 2}><Plus className="h-4 w-4" /> Add</Button>
          </form>
        </div>
      </Card>
    </div>
  );
}

// ═════════════ Recording grid
export function AssessmentDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, reload } = useApi<any>(`/assessments/${id}`);
  const draftKey = `assessment:${id}`;
  const [levels, setLevels] = useState<Record<string, string>>({});
  const [scores, setScores] = useState<Record<string, string>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [openComment, setOpenComment] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [portfolioFor, setPortfolioFor] = useState<any>(null);

  useEffect(() => {
    if (!data) return;
    let draft: any = null;
    try { draft = JSON.parse(localStorage.getItem(draftKey) ?? 'null'); } catch { /* storage unavailable */ }
    const l: Record<string, string> = {}, s: Record<string, string> = {}, c: Record<string, string> = {};
    data.learners.forEach((x: any) => { if (x.levelCode) l[x.studentId] = x.levelCode; if (x.score != null) s[x.studentId] = String(x.score); if (x.comment) c[x.studentId] = x.comment; });
    setLevels(draft?.levels ?? l);
    setScores(draft?.scores ?? s);
    setComments(draft?.comments ?? c);
    setOffline(!!draft);
  }, [data, draftKey]);

  const rubricLevels: Level[] = data?.rubric.levels ?? [];
  const scoreLevel = (v: string) => {
    if (!data?.maxScore || v === '' || isNaN(Number(v))) return undefined;
    const pct = (100 * Number(v)) / data.maxScore;
    return rubricLevels.find((l) => pct >= l.minPercent) ?? rubricLevels.at(-1);
  };
  const effective = (sid: string) => (data?.maxScore && scores[sid] !== undefined && scores[sid] !== '' ? scoreLevel(scores[sid])?.code : levels[sid]);
  const changed = useMemo(
    () => (data?.learners ?? []).filter((x: any) => (effective(x.studentId) ?? null) !== (x.levelCode ?? null) || (comments[x.studentId] ?? '') !== (x.comment ?? '') || (data.maxScore && (scores[x.studentId] ?? '') !== (x.score == null ? '' : String(x.score)))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, levels, scores, comments],
  );

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const recorded = data.learners.filter((x: any) => effective(x.studentId)).length;
  const total = data.learners.length;
  const meCode = rubricLevels.find((l) => l.band === 'ME')?.code ?? 'ME';
  const counts = rubricLevels.map((l) => ({ ...l, n: data.learners.filter((x: any) => effective(x.studentId) === l.code).length }));
  const badScore = data.maxScore && Object.values(scores).some((v) => v !== '' && (isNaN(Number(v)) || Number(v) < 0 || Number(v) > data.maxScore));

  const save = async () => {
    if (badScore) return toast(`Scores must be between 0 and ${data.maxScore}`, 'bad');
    setBusy(true);
    const results = changed.map((x: any) => {
      const sid = x.studentId;
      const sc = data.maxScore && scores[sid] !== undefined && scores[sid] !== '' ? Number(scores[sid]) : null;
      return { studentId: sid, score: sc, levelCode: sc == null ? (levels[sid] ?? null) : null, comment: comments[sid] || null };
    });
    try {
      const r = await api.put<any>(`/assessments/${id}/results`, { results });
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      setOffline(false);
      toast(`Saved. ${r.recorded} of ${r.learners} recorded.`);
      reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        try { localStorage.setItem(draftKey, JSON.stringify({ levels, scores, comments })); } catch { /* ignore */ }
        setOffline(true);
        toast('You’re offline. Levels are kept on this device; tap Save again when connected.', 'bad');
      } else toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirm('Delete this assessment and all its recorded levels? This cannot be undone.')) return;
    try { await apiDelete(`/assessments/${id}`); toast('Assessment deleted'); nav('/app/assessments'); } catch (e) { toast((e as Error).message, 'bad'); }
  };

  return (
    <div className="mx-auto max-w-3xl pb-28">
      <Link to="/app/assessments" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Assessments</Link>
      <PageHeader
        eyebrow={`${data.className} · ${data.subjectName}`}
        title={data.title}
        description={<>{data.kindLabel} · {fmtLongDate(data.assessedOn)}{data.strandName && <> · {data.strandName}{data.subStrandName && ` › ${data.subStrandName}`}</>}{data.maxScore && <> · scored out of {data.maxScore}</>}</>}
        actions={
          <>
            {data.canEdit && recorded < total && <Button variant="secondary" onClick={() => setLevels((m) => { const n = { ...m }; data.learners.forEach((x: any) => { if (!effective(x.studentId)) n[x.studentId] = meCode; }); return n; })}><CheckCheck className="h-4 w-4" /> Mark remaining as {meCode}</Button>}
            {data.canDelete && <Button variant="ghost" onClick={remove} aria-label="Delete assessment"><Trash className="h-4 w-4" /></Button>}
          </>
        }
      />
      <div className="mb-3 flex items-center gap-3">
        <div className="flex-1"><Progress value={total ? (100 * recorded) / total : 0} tone={recorded === total ? 'ok' : 'brand'} /></div>
        <span className="body-5 tabular-nums">{recorded} of {total} recorded</span>
      </div>
      {offline && <div className="mb-3"><Alert tone="warn" title="Unsaved levels on this device"><span className="flex items-center gap-1.5"><WifiOff className="h-3.5 w-3.5" /> These haven’t reached the server yet. Save when you’re back online.</span></Alert></div>}
      {!data.canEdit && <div className="mb-3"><Alert tone="brand">{say('You can view this assessment. Only the teacher of this learning area can record levels.')}</Alert></div>}
      {total === 0 ? <Card><EmptyState title={say('No learners in this class')} /></Card> : (
        <Card>
          <ul className="divide-y divide-surface-line">
            {data.learners.map((x: any) => {
              const sid = x.studentId;
              const eff = effective(sid);
              return (
                <li key={sid} className="px-3 py-2.5 sm:px-5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className="flex min-w-0 flex-1 basis-40 items-center gap-3">
                      <Avatar name={`${x.firstName} ${x.lastName}`} size={32} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{x.firstName} {x.lastName}</p>
                        <p className="text-xs text-ink-soft">{x.admissionNo}{x.portfolioItems > 0 && <> · {x.portfolioItems} evidence</>}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {data.maxScore && (
                        <Input aria-label={`Score for ${x.firstName}`} inputMode="decimal" className="h-9 w-16 px-2 py-1 text-center text-sm" placeholder={`/${data.maxScore}`} value={scores[sid] ?? ''} disabled={!data.canEdit}
                          onChange={(e) => setScores((m) => ({ ...m, [sid]: e.target.value.replace(/[^\d.]/g, '') }))} />
                      )}
                      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={`Level for ${x.firstName}`}>
                        {rubricLevels.map((l) => (
                          <button key={l.code} role="radio" aria-checked={eff === l.code} title={l.label} disabled={!data.canEdit}
                            onClick={() => { setLevels((m) => ({ ...m, [sid]: l.code })); if (data.maxScore) setScores((m) => ({ ...m, [sid]: '' })); }}
                            className={clsx('h-9 rounded-lg border text-xs font-semibold transition sm:text-sm', rubricLevels.length > 4 ? 'w-10' : 'w-11', eff === l.code ? SOLID[l.band] : 'border-surface-line bg-white text-ink-soft hover:border-ink/20')}>
                            {l.code}
                          </button>
                        ))}
                      </div>
                      {data.canEdit && (
                        <>
                          <button className={clsx('rounded-lg p-2 hover:bg-navy/5', comments[sid] ? 'text-brand' : 'text-ink-faint')} aria-label={`Comment for ${x.firstName}`} onClick={() => setOpenComment((o) => ({ ...o, [sid]: !o[sid] }))}><ChatText className="h-4 w-4" /></button>
                          <button className="rounded-lg p-2 text-ink-faint hover:bg-navy/5" aria-label={`Add portfolio evidence for ${x.firstName}`} onClick={() => setPortfolioFor(x)}><Paperclip className="h-4 w-4" /></button>
                        </>
                      )}
                    </div>
                  </div>
                  {(openComment[sid] || (comments[sid] && !data.canEdit)) && (
                    <Input className="mt-2 py-1.5 text-sm" placeholder="Optional comment (e.g. explains reasoning clearly)" value={comments[sid] ?? ''} disabled={!data.canEdit} maxLength={500} onChange={(e) => setComments((m) => ({ ...m, [sid]: e.target.value }))} />
                  )}
                  {!openComment[sid] && comments[sid] && data.canEdit && <p className="caption-5 mt-1 truncate pl-11 text-ink-soft">“{comments[sid]}”</p>}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      {data.canEdit && total > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-surface-line bg-white/95 backdrop-blur lg:left-64">
          <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
            <div className="flex flex-1 flex-wrap gap-x-3 gap-y-1 text-xs">
              {counts.filter((c) => c.n || rubricLevels.length <= 4).map((c) => <span key={c.code}><span className="font-semibold tabular-nums">{c.n}</span> {c.code}</span>)}
              {total - recorded > 0 && <span className="text-warn">{total - recorded} not yet</span>}
            </div>
            <Button size="lg" loading={busy} onClick={save} disabled={!changed.length && !offline}>{changed.length ? `Save ${changed.length}` : 'Saved'}</Button>
          </div>
        </div>
      )}
      {portfolioFor && <PortfolioModal learner={portfolioFor} subjectId={data.subjectId} subjectName={data.subjectName} onClose={() => { setPortfolioFor(null); reload(); }} />}
    </div>
  );
}

function PortfolioModal({ learner, subjectId, subjectName, onClose }: { learner: any; subjectId: string; subjectName: string; onClose: () => void }) {
  const toast = useToast();
  const { data: items, reload } = useApi<any[]>(`/assessments/portfolio?studentId=${learner.studentId}&subjectId=${subjectId}`);
  const [f, setF] = useState({ title: '', note: '', linkUrl: '', evidenceDate: schoolToday() });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/assessments/portfolio', { studentId: learner.studentId, subjectId, ...f });
      toast('Evidence added to the portfolio');
      setF({ title: '', note: '', linkUrl: '', evidenceDate: schoolToday() });
      reload();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    try { await apiDelete(`/assessments/portfolio/${id}`); reload(); } catch (e) { toast((e as Error).message, 'bad'); }
  };
  return (
    <Modal open onClose={onClose} title={`${learner.firstName}’s ${subjectName} portfolio`}>
      <div className="space-y-3">
        {err instanceof ApiError && !err.fields && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Title" error={fieldError(err, 'title')}><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Fraction wall model" maxLength={160} /></Field>
        <Field label="Note (optional)" error={fieldError(err, 'note')}><textarea className="input min-h-[72px]" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} placeholder={say('What the learner did and what it shows')} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Link (optional)" error={fieldError(err, 'linkUrl')} hint="Photo or video link"><Input type="url" value={f.linkUrl} onChange={(e) => setF({ ...f, linkUrl: e.target.value })} placeholder="https://" /></Field>
          <Field label="Date" error={fieldError(err, 'evidenceDate')}><Input type="date" value={f.evidenceDate} max={schoolToday()} onChange={(e) => setF({ ...f, evidenceDate: e.target.value })} /></Field>
        </div>
        <div className="flex justify-end"><Button loading={busy} onClick={submit} disabled={f.title.trim().length < 2}><Plus className="h-4 w-4" /> Add evidence</Button></div>
        {items && items.length > 0 && (
          <ul className="divide-y divide-surface-line border-t border-surface-line pt-1">
            {items.map((p) => (
              <li key={p.id} className="flex items-start gap-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{p.title}</p>
                  {p.note && <p className="caption-5 text-ink-soft">{p.note}</p>}
                  <p className="caption-5 text-ink-faint">{fmtDate(p.evidenceDate)} · {p.addedBy ?? 'Staff'}{p.linkUrl && <> · <a href={p.linkUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-0.5 text-brand"><LinkSimple className="h-3 w-3" /> Open</a></>}</p>
                </div>
                {p.mine && <button className="rounded p-1 text-ink-faint hover:text-bad" aria-label="Remove evidence" onClick={() => remove(p.id)}><Trash className="h-4 w-4" /></button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

// ═════════════ Report cards
// ───── Rubric editor (managers): labels, descriptors, score cut-offs, live preview, scale switch
function validateLevels(levels: Level[]): string | null {
  for (const l of levels) {
    if (l.label.trim().length < 2) return `Give ${l.code} a label`;
    if (l.descriptor.trim().length < 2) return `Describe what ${l.code} looks like`;
    if (!Number.isFinite(l.minPercent) || l.minPercent < 0 || l.minPercent > 100) return `${l.code}: the cut-off must be between 0 and 100%`;
  }
  for (let i = 1; i < levels.length; i++)
    if (levels[i].minPercent >= levels[i - 1].minPercent) return `${levels[i].code} must start below ${levels[i - 1].code} (${levels[i - 1].minPercent}%)`;
  if (levels.at(-1)!.minPercent !== 0) return 'The lowest level must start at 0% so every score has a level';
  return null;
}
const levelFor = (levels: Level[], pct: number) => levels.find((l) => pct >= l.minPercent) ?? levels.at(-1)!;

function RubricEditor({ rubrics, onSaved }: { rubrics: any[] | null; onSaved: () => void }) {
  const toast = useToast();
  const active = rubrics?.find((r) => r.isActive);
  const [draft, setDraft] = useState<Level[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [score, setScore] = useState(62);
  const [switchTo, setSwitchTo] = useState<any | null>(null);
  useEffect(() => setDraft(null), [active?.id]);
  if (!rubrics) return <Card title="Performance levels"><div className="p-5"><Progress value={30} /></div></Card>;
  const levels: Level[] = draft ?? active?.levels ?? [];
  const problem = draft ? validateLevels(draft) : null;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(active?.levels);
  const edit = (code: string, patch: Partial<Level>) => setDraft((draft ?? active.levels).map((l: Level) => (l.code === code ? { ...l, ...patch } : l)));
  const save = async () => {
    if (!draft || problem) return;
    setBusy(true);
    try {
      await api.patch(`/assessments/rubrics/${active.id}`, { levels: draft.map(({ code, label, descriptor, minPercent }) => ({ code, label, descriptor, minPercent })) });
      toast('Levels saved. Report cards and written tests use them from now on.');
      setDraft(null);
      onSaved();
    } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  const activate = async () => {
    setBusy(true);
    try {
      await api.put('/assessments/rubrics/active', { scale: switchTo.scale });
      toast(`Now using the ${switchTo.name}`);
      setSwitchTo(null);
      onSaved();
    } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  const preview = levels.length ? levelFor(levels, score) : null;
  return (
    <Card title="Performance levels" subtitle="The rubric used for new assessments and report cards">
      <div className="space-y-5 p-4 sm:p-5">
        <div>
          <p className="caption-3 mb-2 text-ink-soft">Active scale</p>
          <div className="flex flex-wrap gap-2">
            {rubrics.map((r) => <Button key={r.id} variant={r.isActive ? 'primary' : 'secondary'} size="sm" onClick={() => !r.isActive && setSwitchTo(r)}>{r.isActive && <CheckCheck className="h-4 w-4" />}{r.name}</Button>)}
          </div>
        </div>

        {/* Cut-off map: where each level starts on a 0–100% written test */}
        <div>
          <div className="flex h-3 overflow-hidden rounded-full" aria-hidden>
            {[...levels].reverse().map((l, i, arr) => {
              const next = arr[i + 1]?.minPercent ?? 100;
              return <span key={l.code} className={clsx('h-full', SOLID[l.band].split(' ')[0], 'border-r border-white last:border-r-0')} style={{ width: `${Math.max(0, next - l.minPercent)}%` }} />;
            })}
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-ink-faint money"><span>0%</span><span>50%</span><span>100%</span></div>
        </div>

        <ul className="space-y-3">
          {levels.map((l, idx) => (
            <li key={l.code} className="rounded-2xl border border-surface-line p-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className={clsx('flex h-8 w-11 shrink-0 items-center justify-center rounded-lg text-sm font-semibold', SOLID[l.band])}>{l.code}</span>
                <input aria-label={`${l.code} label`} className="input h-9 min-w-0 flex-1 py-1 text-sm font-medium" value={l.label} maxLength={60} onChange={(e) => edit(l.code, { label: e.target.value })} />
                <label className="flex shrink-0 items-center gap-1 text-xs text-ink-soft">
                  from
                  <input aria-label={`${l.code} starts at percent`} type="number" min={0} max={100} disabled={idx === levels.length - 1}
                    className="input money h-9 w-16 py-1 text-right text-sm disabled:bg-surface-sunken" value={l.minPercent}
                    onChange={(e) => edit(l.code, { minPercent: e.target.value === '' ? NaN : Number(e.target.value) })} />%
                </label>
              </div>
              <textarea aria-label={`${l.code} descriptor`} className="input mt-2 min-h-[52px] text-sm" value={l.descriptor} maxLength={400} onChange={(e) => edit(l.code, { descriptor: e.target.value })} />
              <p className="caption-5 mt-1 text-ink-faint">{l.points} point{l.points > 1 ? 's' : ''} · band {l.band}</p>
            </li>
          ))}
        </ul>

        <div className="rounded-2xl bg-surface-sunken p-4">
          <p className="caption-3 text-ink-soft">Try a score</p>
          <div className="mt-2 flex min-w-0 items-center gap-3">
            <input type="range" min={0} max={100} value={score} onChange={(e) => setScore(Number(e.target.value))} className="min-w-0 flex-1 accent-brand" aria-label="Test score in percent" />
            <span className="money w-12 shrink-0 text-right text-sm font-semibold">{score}%</span>
          </div>
          {preview && (
            <p className="mt-2 flex min-w-0 items-center gap-2 text-sm">
              <span className={clsx('inline-flex h-7 min-w-[2.75rem] shrink-0 items-center justify-center rounded-lg px-1.5 text-xs font-semibold transition-colors duration-300', SOLID[preview.band])}>{preview.code}</span>
              <span className="min-w-0"><span className="font-medium">{preview.label || preview.code}</span> <span className="text-ink-soft">· {preview.points} pt{preview.points > 1 ? 's' : ''}</span></span>
            </p>
          )}
        </div>

        {problem && <Alert tone="bad">{problem}</Alert>}
        {dirty && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setDraft(null)}>Discard</Button>
            <Button loading={busy} disabled={!!problem} onClick={save}>Save levels</Button>
          </div>
        )}
        <p className="caption-5 text-ink-faint">Cut-offs turn written-test scores into levels. Changing them never rewrites results already recorded.</p>
      </div>
      <Modal open={!!switchTo} onClose={() => setSwitchTo(null)} title={`Switch to the ${switchTo?.name ?? ''}?`}>
        <div className="space-y-4">
          <Alert tone="warn" title="This changes how every report card reads">
            <ul className="list-disc space-y-1 pl-5">
              <li>New assessments are recorded on the {switchTo?.levels.length}-level scale.</li>
              <li>{say('Results already recorded are kept and rescaled for averages, so a learner’s level may read differently this term.')}</li>
              <li>{say('Teachers part-way through marking will see the new levels next time they open an assessment.')}</li>
            </ul>
          </Alert>
          <p className="body-6 text-ink-soft">You can switch back at any time. The change is recorded in the audit log.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setSwitchTo(null)}>Cancel</Button>
            <Button loading={busy} onClick={activate}>Switch scale</Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}

// ───── Bulk report cards: build a class's cards page by page, then print one learner per page
const BULK_PRINT_CSS = `
@media print {
  @page { size: A4; margin: 12mm; }
  body * { visibility: hidden !important; }
  #bulk-report-cards, #bulk-report-cards * { visibility: visible !important; }
  #bulk-report-cards { position: absolute; left: 0; top: 0; width: 100%; background: white; }
  #bulk-report-cards .rc-sheet { box-shadow: none !important; border: 0 !important; margin: 0 !important; max-width: none !important; break-after: page; page-break-after: always; }
  #bulk-report-cards .rc-sheet:last-child { break-after: auto; page-break-after: auto; }
  #bulk-report-cards section { break-inside: avoid; }
  #bulk-report-cards * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

function BulkReportCards({ classId, className, periodId, onClose }: { classId: string; className: string; periodId: string; onClose: () => void }) {
  const [onlyComplete, setOnlyComplete] = useState(false);
  const [run, setRun] = useState<{ status: 'idle' | 'loading' | 'ready' | 'error'; cards: any[]; total: number; done: number; error?: string }>({ status: 'idle', cards: [], total: 0, done: 0 });
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey); };
  }, [onClose]);
  const build = async () => {
    setRun({ status: 'loading', cards: [], total: 0, done: 0 });
    const cards: any[] = [];
    let offset: number | null = 0;
    try {
      while (offset != null) {
        const r: any = await api.get(`/report-cards/class?classId=${classId}&periodId=${periodId}&offset=${offset}&limit=8&onlyComplete=${onlyComplete}`);
        cards.push(...r.cards);
        const done = r.nextOffset ?? r.total;
        setRun({ status: 'loading', cards: [...cards], total: r.total, done });
        offset = r.nextOffset;
      }
      setRun({ status: 'ready', cards, total: cards.length, done: cards.length });
    } catch (e) {
      setRun((x) => ({ ...x, status: 'error', error: (e as Error).message }));
    }
  };
  const pct = run.total ? Math.round((100 * run.done) / run.total) : 0;
  // Portal to <body>: escapes any transformed ancestor and keeps the print CSS simple.
  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col bg-surface-sunken animate-fade" role="dialog" aria-modal="true" aria-label={`Report cards for ${className}`}>
      <style>{BULK_PRINT_CSS}</style>
      <div className="flex min-w-0 flex-wrap items-center gap-3 border-b border-surface-line bg-white px-4 py-3 print:hidden sm:px-6">
        <button onClick={onClose} className="rounded-lg p-1.5 text-ink-soft hover:bg-surface-sunken" aria-label="Close"><ArrowLeft className="h-5 w-5" /></button>
        <div className="min-w-0 flex-1">
          <p className="title-3 truncate font-semibold">Report cards · {className}</p>
          <p className="caption-5 text-ink-soft">{run.status === 'ready' ? say`${run.cards.length} ready to print, one learner per A4 page` : say('Print the whole class in one go')}</p>
        </div>
        {run.status === 'ready' && run.cards.length > 0 && <Button onClick={() => window.print()}><Printer className="h-4 w-4" /> Print {run.cards.length}</Button>}
      </div>
      <div className="flex-1 overflow-auto px-4 py-6 sm:px-6">
        {run.status === 'idle' && (
          <div className="mx-auto max-w-md space-y-4 rounded-3xl bg-white p-6 shadow-card">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-soft text-brand"><Printer className="h-6 w-6" /></span>
            <div>
              <p className="heading-6">Print every report card</p>
              <p className="body-6 mt-1 text-ink-soft">{say('Each learner gets their own page with the school header, levels per learning area, attendance and remarks. Auto-drafted remarks print as they are, so review them first.')}</p>
            </div>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-surface-line p-3">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand" checked={onlyComplete} onChange={(e) => setOnlyComplete(e.target.checked)} />
              <span className="text-sm"><span className="block font-medium">{say('Only learners with complete results')}</span><span className="caption-5 text-ink-soft">{say('Skip anyone missing a result in any learning area this term.')}</span></span>
            </label>
            <Button className="w-full" onClick={build}>Prepare report cards</Button>
          </div>
        )}
        {run.status === 'loading' && (
          <div className="mx-auto max-w-md space-y-3 rounded-3xl bg-white p-6 shadow-card" aria-live="polite">
            <p className="title-3 font-semibold">Preparing report cards…</p>
            <Progress value={pct} />
            <p className="caption-5 money text-ink-soft">{run.done} of {run.total || '…'}{say(' learners · ')}{run.cards.length} card{run.cards.length === 1 ? '' : 's'} ready</p>
          </div>
        )}
        {run.status === 'error' && <div className="mx-auto max-w-md"><Alert tone="bad" title="Could not prepare the report cards">{run.error}</Alert><Button className="mt-3" onClick={build}>Try again</Button></div>}
        {run.status === 'ready' && run.cards.length === 0 && (
          <div className="mx-auto max-w-md rounded-3xl bg-white"><EmptyState title="No report cards to print" description={onlyComplete ? say('No learner in this class has results in every learning area yet. Untick the filter to print them all.') : say('This class has no active learners.')} /></div>
        )}
        <div id="bulk-report-cards" className="mx-auto max-w-[210mm] space-y-6">
          {run.cards.map((c) => <PrintableReportCard key={c.learner.id} data={c} />)}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PrintableReportCard({ data }: { data: any }) {
  const l = data.learner;
  const att = data.attendance;
  const showScores = data.areas.some((a: any) => a.scorePct != null);
  return (
    <article className="rc-sheet overflow-hidden rounded-2xl border border-surface-line bg-white shadow-card">
      <header className="flex flex-wrap items-center gap-4 border-b-2 px-6 py-4" style={{ borderColor: data.school.primaryColor || '#101B2D' }}>
        {data.school.logoUrl ? <img src={data.school.logoUrl} alt="" className="h-14 w-14 shrink-0 object-contain" /> : <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-navy text-lg font-semibold text-white">{data.school.name.split(' ').map((w: string) => w[0]).slice(0, 2).join('')}</span>}
        <div className="min-w-0 flex-1">
          <h2 className="heading-6 leading-tight">{data.school.name}</h2>
          {data.school.motto && <p className="caption-4 italic text-ink-soft">“{data.school.motto}”</p>}
          <p className="caption-5 text-ink-soft">{[data.school.region, data.school.phone, data.school.email].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="eyebrow text-brand">Progress report</p>
          <p className="text-sm font-semibold">{data.period.name}</p>
        </div>
      </header>
      <div className="grid grid-cols-2 gap-3 border-b border-surface-line px-6 py-3 text-sm sm:grid-cols-4">
        <Info label={say('Learner')} value={`${l.firstName} ${l.lastName}`} />
        <Info label={say('Class')} value={l.className ?? '—'} />
        <Info label="Admission no." value={l.admissionNo} />
        <Info label="Attendance" value={att.rate != null ? `${att.rate}% (${att.present + att.late}/${att.total})` : '—'} />
      </div>
      <table className="w-full text-sm">
        <thead className="border-b border-surface-line bg-surface-sunken/60">
          <tr><th className="th">{say('Learning area')}</th>{showScores && <th className="th text-right">Score</th>}<th className="th text-center">Level</th><th className="th hidden sm:table-cell">Comment</th></tr>
        </thead>
        <tbody className="divide-y divide-surface-line">
          {data.areas.map((a: any) => (
            <tr key={a.subjectId}>
              <td className="td align-top"><p className="font-medium">{a.name}</p><p className="caption-5 text-ink-soft">{a.teacherName ?? ''}</p>{a.comment && <p className="caption-5 mt-1 text-ink-soft sm:hidden">{a.comment}</p>}</td>
              {showScores && <td className="td money text-right align-top">{a.scorePct != null ? `${a.scorePct}%` : '—'}</td>}
              <td className="td text-center align-top"><LevelChip code={a.overall?.level} className="min-w-[2.75rem]" /></td>
              <td className="td hidden align-top text-xs text-ink-soft sm:table-cell">{a.comment}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-3 border-t border-surface-line px-6 py-3 text-sm">
        <span className="text-ink-soft">Overall</span>
        <LevelChip code={data.overall?.level} className="min-w-[2.75rem]" />
        <span className="font-medium">{data.overall?.levelLabel ?? 'Not yet assessed'}</span>
        {data.meanScorePct != null && <span className="money ml-auto text-ink-soft">Mean score {data.meanScorePct}%</span>}
      </div>
      <section className="grid gap-4 border-t border-surface-line px-6 py-3 sm:grid-cols-2">
        <div><p className="caption-3 mb-1 text-ink-soft">{say('Class teacher’s remark')}</p><p className="body-6">{data.remarks.classTeacher}</p></div>
        <div><p className="caption-3 mb-1 text-ink-soft">Principal’s remark</p><p className="body-6">{data.remarks.principal}</p></div>
      </section>
      <section className="border-t border-surface-line px-6 py-2">
        <p className="caption-5 text-ink-soft">{data.rubric.levels.map((lv: Level) => `${lv.code} ${lv.label}`).join(' · ')}</p>
      </section>
      <footer className="flex justify-between gap-2 border-t border-surface-line px-6 py-2 text-[11px] text-ink-faint">
        <span>{data.period.name}: {fmtDate(data.period.startsOn, { day: 'numeric', month: 'short', year: 'numeric' })} to {fmtDate(data.period.endsOn, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
        <span>Signature & stamp ____________________</span>
      </footer>
    </article>
  );
}

export function ReportCardPage() {
  const { studentId } = useParams();
  const { can } = useAuth();
  const staff = can('assessments.record', 'assessments.manage', 'reports.view');
  return (
    <div className="mx-auto max-w-4xl">
      <Link to={staff ? '/app/assessments' : '/app'} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink print:hidden"><ArrowLeft className="h-4 w-4" /> {staff ? 'Assessments' : 'Home'}</Link>
      <ReportCardView studentId={studentId!} />
    </div>
  );
}

const PRINT_CSS = `
@media print {
  @page { size: A4; margin: 12mm; }
  body * { visibility: hidden !important; }
  #report-card, #report-card * { visibility: visible !important; }
  #report-card { position: absolute; left: 0; top: 0; width: 100%; }
  #report-card .no-print { display: none !important; }
  #report-card .card { box-shadow: none !important; break-inside: avoid; }
  #report-card * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

/**
 * Report card for one learner. Full mode: printable, term picker, editable remarks
 * when permitted. Compact mode (parent/learner portals): overall level per learning
 * area, remarks and a link to the full report.
 */
export function ReportCardView({ studentId, compact }: { studentId: string; compact?: boolean }) {
  const { me } = useAuth();
  const [periodId, setPeriodId] = useState('');
  const { data, error, loading, reload } = useApi<any>(`/report-cards/${studentId}${periodId ? `?periodId=${periodId}` : ''}`);
  const isLearner = me?.activeRole?.dashboard === 'student';

  if (error) {
    if (compact) return <Card><div className="p-4 text-sm text-ink-soft">{error instanceof ApiError && error.status === 402 ? 'Report cards are not part of the school’s current plan.' : error instanceof ApiError && error.status === 404 ? 'No report card available yet.' : 'We couldn’t load the report card.'}</div></Card>;
    return <ErrorState error={error} onRetry={reload} />;
  }
  if (loading && !data) return compact ? <Card><div className="space-y-2 p-4"><div className="h-4 w-40 animate-pulse rounded bg-navy/5" /><div className="h-16 animate-pulse rounded-xl bg-navy/5" /></div></Card> : <Spinner />;

  const young = data.learner.grade != null && data.learner.grade <= 4;
  const words = (b: Band) => (isLearner && young ? KID[b] : FRIENDLY[b]);
  if (compact) return <CompactCard data={data} words={words} isLearner={isLearner} />;
  return <FullReportCard data={data} periodId={periodId || data.period.id} setPeriodId={setPeriodId} reload={reload} words={words} isLearner={isLearner} />;
}

function CompactCard({ data, words, isLearner }: { data: any; words: (b: Band) => string; isLearner: boolean }) {
  const assessed = data.areas.filter((a: any) => a.overall);
  return (
    <Card title={isLearner ? `My ${data.period.name} report` : `${data.learner.firstName}’s ${data.period.name} report`} subtitle={`${data.learner.className ?? ''}${data.attendance.rate != null ? ` · ${data.attendance.rate}% attendance` : ''}`}
      action={data.overall && <span className={clsx('rounded-lg px-2 py-1 text-xs font-semibold', SOFT[data.overall.band as Band])}>{words(data.overall.band)}</span>}>
      {assessed.length === 0 ? <EmptyState title={say('No results yet this term')} description={say('Levels will appear here as teachers record assessments.')} /> : (
        <ul className="divide-y divide-surface-line">
          {assessed.map((a: any) => (
            <li key={a.subjectId} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              <span className="min-w-0 flex-1 truncate text-sm">{a.name}</span>
              <span className="caption-5 hidden text-ink-soft sm:inline">{words(a.overall.band)}</span>
              <LevelChip code={a.overall.level} label={a.overall.levelLabel} className="min-w-[2.75rem]" />
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-2 border-t border-surface-line px-4 py-3 sm:px-5">
        <p className="caption-3 text-ink-soft">{say('Class teacher')}</p>
        <p className="body-6">{data.remarks.classTeacher}</p>
        <Link to={`/app/report-cards/${data.learner.id}`} className="inline-flex items-center gap-1 pt-1 text-sm font-medium text-brand">Full report →</Link>
      </div>
    </Card>
  );
}

function FullReportCard({ data, periodId, setPeriodId, reload, words, isLearner }: { data: any; periodId: string; setPeriodId: (v: string) => void; reload: () => void; words: (b: Band) => string; isLearner: boolean }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ct, setCt] = useState('');
  const [pr, setPr] = useState('');
  const [ac, setAc] = useState<Record<string, string>>({});
  const canEditAny = data.canEdit.classTeacher || data.canEdit.principal || data.canEdit.areas.length > 0;
  const startEdit = () => {
    setCt(data.remarks.classTeacher);
    setPr(data.remarks.principal);
    setAc(Object.fromEntries(data.areas.map((a: any) => [a.subjectId, a.comment])));
    setEditing(true);
  };
  const save = async () => {
    setBusy(true);
    const payload: any = { periodId };
    if (data.canEdit.classTeacher && (ct !== data.remarks.classTeacher || data.remarks.classTeacherIsDraft)) payload.classTeacherRemark = ct;
    if (data.canEdit.principal && (pr !== data.remarks.principal || data.remarks.principalIsDraft)) payload.principalRemark = pr;
    const areaComments: Record<string, string | null> = {};
    for (const a of data.areas) if (data.canEdit.areas.includes(a.subjectId) && ac[a.subjectId] !== a.comment) areaComments[a.subjectId] = ac[a.subjectId] || null;
    if (Object.keys(areaComments).length) payload.areaComments = areaComments;
    try {
      await api.patch(`/report-cards/${data.learner.id}`, payload);
      toast('Remarks saved');
      setEditing(false);
      reload();
    } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  const l = data.learner;
  const att = data.attendance;

  return (
    <div id="report-card">
      <style>{PRINT_CSS}</style>
      <div className="no-print mb-4 flex flex-wrap items-center gap-2">
        <Select aria-label="Term" value={periodId} onChange={(e) => setPeriodId(e.target.value)} className="w-auto">
          {data.periods.map((p: any) => <option key={p.id} value={p.id}>{p.name}{p.isCurrent ? ' (current)' : ''}</option>)}
        </Select>
        <div className="flex-1" />
        {canEditAny && !editing && <Button variant="secondary" onClick={startEdit}><PencilSimple className="h-4 w-4" /> Edit remarks</Button>}
        {editing && <><Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button><Button loading={busy} onClick={save}>Save remarks</Button></>}
        <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
      </div>

      <div className="card overflow-hidden">
        <header className="flex flex-col items-center gap-1 border-b border-surface-line px-5 py-5 text-center">
          {data.school.logoUrl && <img src={data.school.logoUrl} alt="" className="mb-1 h-12 w-12 object-contain" />}
          <h1 className="heading-6 sm:heading-5">{data.school.name}</h1>
          {data.school.motto && <p className="caption-4 italic text-ink-soft">“{data.school.motto}”</p>}
          <p className="eyebrow mt-2 text-brand">{say('Learner progress report · ')}{data.period.name}</p>
        </header>
        <div className="grid grid-cols-2 gap-3 border-b border-surface-line px-5 py-4 text-sm sm:grid-cols-4">
          <Info label={say('Learner')} value={`${l.firstName} ${l.lastName}`} />
          <Info label={say('Class')} value={l.className ?? '—'} />
          <Info label="Admission no." value={l.admissionNo} />
          <Info label="Assessment no." value={l.upi ?? '—'} />
        </div>
        <div className="grid gap-3 border-b border-surface-line px-5 py-4 sm:grid-cols-2">
          <div className="flex items-center gap-3">
            <span className={clsx('flex h-12 w-14 items-center justify-center rounded-xl text-lg font-semibold', data.overall ? SOLID[data.overall.band as Band] : 'bg-navy/5 text-ink-faint')}>{data.overall?.level ?? '—'}</span>
            <div><p className="caption-4 text-ink-soft">{say('Overall this term')}</p><p className="body-4">{data.overall ? `${data.overall.levelLabel}` : 'Not yet assessed'}</p>{data.overall && isLearner && <p className="caption-5 text-ink-soft">{words(data.overall.band)}</p>}</div>
          </div>
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-14 items-center justify-center rounded-xl bg-sky-soft text-brand"><CalendarCheck2 className="h-5 w-5" /></span>
            <div>
              <p className="caption-4 text-ink-soft">Attendance</p>
              <p className="body-4">{att.rate != null ? `${att.rate}% · ${att.present + att.late} of ${att.total} days` : say('No registers this term')}</p>
              {att.total > 0 && <p className="caption-5 text-ink-soft">{att.absent} absent · {att.late} late{att.excused ? ` · ${att.excused} excused` : ''}</p>}
            </div>
          </div>
        </div>

        <div className="divide-y divide-surface-line">
          {data.areas.map((a: any) => (
            <section key={a.subjectId} className="px-5 py-4" style={{ breakInside: 'avoid' }}>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <h3 className="title-3 font-semibold">{a.name}</h3>
                  <p className="caption-5 text-ink-soft">{a.teacherName ?? say('Teacher not assigned')} · {a.assessments} assessment{a.assessments === 1 ? '' : 's'}{a.portfolioItems > 0 && ` · ${a.portfolioItems} portfolio item${a.portfolioItems === 1 ? '' : 's'}`}</p>
                </div>
                {a.overall ? (
                  <div className="text-right"><LevelChip code={a.overall.level} className="min-w-[3rem] py-1 text-sm" /><p className="caption-5 mt-0.5 text-ink-soft">{words(a.overall.band)}</p></div>
                ) : <Badge>Not yet assessed</Badge>}
              </div>
              {a.strands.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {a.strands.map((s: any) => <span key={s.name} className="inline-flex items-center gap-1 rounded-full border border-surface-line px-2 py-0.5 text-xs text-ink-soft">{s.name} <LevelChip code={s.level} className="px-1 py-0" /></span>)}
                </div>
              )}
              {editing && data.canEdit.areas.includes(a.subjectId) ? (
                <textarea className="input mt-2 min-h-[56px] text-sm" value={ac[a.subjectId] ?? ''} maxLength={500} onChange={(e) => setAc({ ...ac, [a.subjectId]: e.target.value })} placeholder={say('Comment on this learning area')} />
              ) : a.comment ? <p className="body-6 mt-2 text-ink-soft">{a.comment}</p> : null}
            </section>
          ))}
        </div>

        <div className="grid gap-4 border-t border-surface-line px-5 py-4 sm:grid-cols-2">
          <Remark title={say('Class teacher’s remark')} draft={data.remarks.classTeacherIsDraft && data.canEdit.classTeacher} editing={editing && data.canEdit.classTeacher} value={editing ? ct : data.remarks.classTeacher} onChange={setCt} />
          <Remark title="Principal’s remark" draft={data.remarks.principalIsDraft && data.canEdit.principal} editing={editing && data.canEdit.principal} value={editing ? pr : data.remarks.principal} onChange={setPr} />
        </div>
        <div className="border-t border-surface-line px-5 py-3">
          <p className="caption-3 mb-1.5 text-ink-soft">Performance levels ({data.rubric.name})</p>
          <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {data.rubric.levels.map((lv: Level) => <p key={lv.code} className="caption-5 text-ink-soft"><LevelChip code={lv.code} className="mr-1" /> <span className="font-medium text-ink">{lv.label}</span>: {lv.descriptor}</p>)}
          </div>
        </div>
        <footer className="flex flex-wrap justify-between gap-2 border-t border-surface-line px-5 py-3 text-xs text-ink-faint">
          <span>{data.period.name}: {fmtDate(data.period.startsOn, { day: 'numeric', month: 'short', year: 'numeric' })} to {fmtDate(data.period.endsOn, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
          <span>Generated by Owlbrain</span>
        </footer>
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: ReactNode }) {
  return <div><p className="caption-4 text-ink-soft">{label}</p><p className="body-5 truncate">{value}</p></div>;
}

function Remark({ title, value, editing, draft, onChange }: { title: string; value: string; editing: boolean; draft: boolean; onChange: (v: string) => void }) {
  return (
    <div>
      <p className="caption-3 mb-1 flex items-center gap-2 text-ink-soft">{title}{draft && !editing && <span className="no-print"><Badge tone="warn">Auto-drafted: review before sharing</Badge></span>}</p>
      {editing ? <textarea className="input min-h-[110px] text-sm" value={value} maxLength={1200} onChange={(e) => onChange(e.target.value)} /> : <p className="body-6">{value}</p>}
    </div>
  );
}
