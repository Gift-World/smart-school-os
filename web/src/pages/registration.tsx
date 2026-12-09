import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import QRCode from 'qrcode';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  ArrowLeft, BookOpenText, CalendarCheck, CaretRight, CheckCircle, Certificate, DownloadSimple, GraduationCap, MagnifyingGlass, Plus, Printer, SealCheck, Warning, XCircle, Clock, ArrowsClockwise,
} from '@phosphor-icons/react';
import { useApi } from '../lib/hooks';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTerms } from '../lib/terms';
import { fmtDate } from '../lib/format';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Spinner, Stat, Toggle, useToast, type Tone } from '../components/ui';

// ═════════════ Shared bits
const STANDING_TONE: Record<string, Tone> = { good: 'ok', supplementary: 'warn', probation: 'bad', pending: 'neutral' };
const REG_TONE: Record<string, Tone> = { approved: 'ok', pending: 'warn', rejected: 'bad', dropped: 'neutral' };
const REG_LABEL: Record<string, string> = { approved: 'Registered', pending: 'Awaiting approval', rejected: 'Declined', dropped: 'Dropped' };
const WINDOW: Record<string, { label: string; tone: Tone }> = { open: { label: 'Registration open', tone: 'ok' }, upcoming: { label: 'Opens soon', tone: 'brand' }, closed: { label: 'Registration closed', tone: 'neutral' }, not_set: { label: 'No window set', tone: 'warn' } };
const gpaFmt = (n: number | null | undefined) => (n == null ? '—' : n.toFixed(2));
const day = (d: string | null | undefined) => (d ? fmtDate(d, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const unitLabel = (u: { code?: string | null; name: string }) => (u.code ? `${u.code} · ${u.name}` : u.name);

function GradeChip({ grade, pass }: { grade: string | null; pass?: boolean | null }) {
  if (!grade) return <span className="caption-4 text-ink-faint">—</span>;
  return <span className={clsx('money inline-flex min-w-[2.25rem] justify-center rounded-lg px-2 py-0.5 text-sm font-semibold', pass === false ? 'bg-red-50 text-bad' : 'bg-brand-soft text-brand')}>{grade}</span>;
}

function Tabs({ value, onChange, items }: { value: string; onChange: (v: string) => void; items: [string, string, number?][] }) {
  return (
    <div className="-mx-4 mb-5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <div className="inline-flex gap-1 rounded-2xl bg-navy/5 p-1" role="tablist">
        {items.map(([k, label, count]) => (
          <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)}
            className={clsx('whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium transition duration-300 ease-out', value === k ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>
            {label}{count ? <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 text-xs text-amber-800">{count}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

function CreditMeter({ credits, min, max }: { credits: number; min: number; max: number }) {
  const pct = Math.min(100, (100 * credits) / max);
  const tone = credits > max ? 'bg-bad' : credits < min ? 'bg-warn' : 'bg-ok';
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-sm"><span className="min-w-0 text-ink-soft">Credit hours</span><span className="money shrink-0 font-semibold">{credits} / {max}</span></div>
      <div className="relative mt-1.5 h-2.5 overflow-hidden rounded-full bg-navy/5">
        <div className={clsx('h-full rounded-full transition-all duration-500 ease-out', tone)} style={{ width: `${pct}%` }} />
        <span className="absolute top-0 h-full w-0.5 bg-navy/30" style={{ left: `${(100 * min) / max}%` }} title={`Minimum ${min}`} />
      </div>
      <p className="caption-5 mt-1 text-ink-faint">Minimum {min}, maximum {max} per semester</p>
    </div>
  );
}

// ═════════════ Registrar
function OfferingDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<any>(`/registration/offerings/${id}`);
  const meta = useApi<any>('/registration/meta');
  const [marks, setMarks] = useState<Record<string, { cat: string; exam: string }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [cap, setCap] = useState<string>('');
  useEffect(() => {
    if (!data) return;
    setMarks(Object.fromEntries(data.roster.map((r: any) => [r.id, { cat: r.cat ?? '', exam: r.exam ?? '' }])));
    setCap(String(data.offering.capacity));
  }, [data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Spinner />;
  const { offering: o, roster, settings } = data;
  const run = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key);
    try { await fn(); toast(msg); reload(); onChanged(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(null); }
  };
  const preview = (cat: string, exam: string) => {
    if (cat === '' || exam === '') return null;
    const f = (Number(cat) * settings.catWeight + Number(exam) * settings.examWeight) / 100;
    const g = [...settings.gradeScale].sort((a: any, b: any) => b.min - a.min).find((x: any) => f >= x.min);
    return { f: Math.round(f * 100) / 100, g };
  };
  const active = roster.filter((r: any) => r.status === 'approved');
  const pending = roster.filter((r: any) => r.status === 'pending');
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl bg-surface-sunken p-3"><p className="caption-5 text-ink-faint">Registered</p><p className="money text-xl font-semibold">{o.registered}/{o.capacity}</p></div>
        <div className="rounded-2xl bg-surface-sunken p-3"><p className="caption-5 text-ink-faint">Credit hours</p><p className="money text-xl font-semibold">{o.credits}</p></div>
        <div className="rounded-2xl bg-surface-sunken p-3"><p className="caption-5 text-ink-faint">Graded</p><p className="money text-xl font-semibold">{o.graded}</p></div>
        <div className="rounded-2xl bg-surface-sunken p-3"><p className="caption-5 text-ink-faint">Weights</p><p className="money text-xl font-semibold">{settings.catWeight}/{settings.examWeight}</p></div>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_120px_auto] sm:items-end">
        <Field label="Lecturer">
          <Select value={o.lecturerId ?? ''} onChange={(e) => run('lect', () => api.patch(`/registration/offerings/${id}`, { lecturerId: e.target.value || null }), 'Lecturer updated')}>
            <option value="">Not assigned</option>
            {meta.data?.lecturers.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
        <Field label="Capacity"><Input type="number" min={1} value={cap} onChange={(e) => setCap(e.target.value)} /></Field>
        <Button variant="secondary" disabled={cap === String(o.capacity)} loading={busy === 'cap'} onClick={() => run('cap', () => api.patch(`/registration/offerings/${id}`, { capacity: Number(cap) }), 'Capacity updated')}>Save</Button>
      </div>
      {pending.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="title-4 font-semibold">{pending.length} awaiting approval</p>
            <Button size="sm" loading={busy === 'all'} onClick={() => run('all', () => api.post('/registration/approve-pending', { periodId: o.periodId, offeringId: id }), 'All approved')}>Approve all</Button>
          </div>
          <ul className="mt-2 divide-y divide-amber-100">
            {pending.map((r: any) => (
              <li key={r.id} className="flex items-center gap-2 py-2">
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{r.name}</span><span className="caption-5 text-ink-soft">{r.admissionNo}</span></span>
                <Button size="sm" variant="ghost" className="shrink-0" onClick={() => run(r.id, () => api.post(`/registration/registrations/${r.id}/decide`, { decision: 'reject' }), 'Declined')}>Decline</Button>
                <Button size="sm" className="shrink-0" onClick={() => run(r.id, () => api.post(`/registration/registrations/${r.id}/decide`, { decision: 'approve' }), 'Approved')}>Approve</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="title-4 font-semibold">Marks (out of 100)</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" loading={busy === 'pull'} onClick={() => run('pull', () => api.post(`/registration/offerings/${id}/pull-marks`, {}), 'Marks pulled from recorded CATs and exams')}><ArrowsClockwise className="h-4 w-4" /> Pull from assessments</Button>
            <Button size="sm" loading={busy === 'save'} onClick={() => run('save', () => api.put(`/registration/offerings/${id}/marks`, { marks: active.map((r: any) => ({ registrationId: r.id, cat: marks[r.id]?.cat === '' ? null : Number(marks[r.id]?.cat), exam: marks[r.id]?.exam === '' ? null : Number(marks[r.id]?.exam) })) }), 'Marks saved and graded')}>Save marks</Button>
          </div>
        </div>
        <div className="overflow-hidden rounded-2xl border border-surface-line">
          <div className="grid grid-cols-[1fr_64px_64px_56px] gap-2 bg-surface-sunken px-3 py-2 text-xs font-semibold text-ink-soft"><span>Student</span><span>CAT</span><span>Exam</span><span className="text-right">Grade</span></div>
          <ul className="divide-y divide-surface-line">
            {active.map((r: any) => {
              const m = marks[r.id] ?? { cat: '', exam: '' };
              const p = preview(String(m.cat), String(m.exam));
              return (
                <li key={r.id} className="grid grid-cols-[1fr_64px_64px_56px] items-center gap-2 px-3 py-2">
                  <span className="min-w-0"><span className="block truncate text-sm font-medium">{r.name}</span><span className="caption-5 money text-ink-faint">{p ? `Final ${p.f}` : r.admissionNo}</span></span>
                  <Input aria-label={`CAT for ${r.name}`} type="number" min={0} max={100} inputMode="decimal" className="px-2" value={m.cat} onChange={(e) => setMarks({ ...marks, [r.id]: { ...m, cat: e.target.value } })} />
                  <Input aria-label={`Exam for ${r.name}`} type="number" min={0} max={100} inputMode="decimal" className="px-2" value={m.exam} onChange={(e) => setMarks({ ...marks, [r.id]: { ...m, exam: e.target.value } })} />
                  <span className="text-right"><GradeChip grade={p?.g?.letter ?? null} pass={p?.g?.pass} /></span>
                </li>
              );
            })}
            {!active.length && <li className="p-4 text-sm text-ink-soft">No approved registrations yet.</li>}
          </ul>
        </div>
      </div>
      <Toggle checked={o.published} onChange={(v) => run('pub', () => api.post(`/registration/offerings/${id}/publish`, { published: v }), v ? 'Results published to students and sponsors' : 'Results withdrawn')} label="Publish results" description="Students and sponsors see final marks and grades, and they count towards GPA and the transcript." />
    </div>
  );
}

function AddOffering({ periodId, onDone }: { periodId: string; onDone: () => void }) {
  const toast = useToast();
  const { data: meta } = useApi<any>('/registration/meta');
  const [f, setF] = useState({ subjectId: '', classId: '', lecturerId: '', creditHours: 3, capacity: 60, prerequisiteIds: [] as string[] });
  const [busy, setBusy] = useState(false);
  if (!meta) return <Spinner />;
  const save = async () => {
    setBusy(true);
    try {
      await api.post('/registration/offerings', { ...f, periodId, classId: f.classId || null, lecturerId: f.lecturerId || null });
      toast('Unit offered');
      onDone();
    } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      <Field label="Unit"><Select value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: e.target.value })}><option value="">Choose a unit</option>{meta.subjects.map((s: any) => <option key={s.id} value={s.id}>{unitLabel(s)}</option>)}</Select></Field>
      <Field label="Cohort or programme" hint="Leave empty for an open elective any student can take"><Select value={f.classId} onChange={(e) => setF({ ...f, classId: e.target.value })}><option value="">Open elective</option>{meta.classes.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field label="Lecturer"><Select value={f.lecturerId} onChange={(e) => setF({ ...f, lecturerId: e.target.value })}><option value="">Not assigned</option>{meta.lecturers.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Credit hours"><Input type="number" min={0.5} step={0.5} value={f.creditHours} onChange={(e) => setF({ ...f, creditHours: Number(e.target.value) })} /></Field>
        <Field label="Capacity"><Input type="number" min={1} value={f.capacity} onChange={(e) => setF({ ...f, capacity: Number(e.target.value) })} /></Field>
      </div>
      <Field label="Prerequisite (optional)"><Select value={f.prerequisiteIds[0] ?? ''} onChange={(e) => setF({ ...f, prerequisiteIds: e.target.value ? [e.target.value] : [] })}><option value="">None</option>{meta.subjects.filter((s: any) => s.id !== f.subjectId).map((s: any) => <option key={s.id} value={s.id}>{unitLabel(s)}</option>)}</Select></Field>
      <div className="flex justify-end"><Button onClick={save} loading={busy} disabled={!f.subjectId}>Offer unit</Button></div>
    </div>
  );
}

function WindowEditor({ periodId, window: w, onDone }: { periodId: string; window: any; onDone: () => void }) {
  const toast = useToast();
  const [opensOn, setOpens] = useState(w.opensOn ?? '');
  const [closesOn, setCloses] = useState(w.closesOn ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Opens"><Input type="date" value={opensOn} onChange={(e) => setOpens(e.target.value)} /></Field>
        <Field label="Closes (add/drop deadline)"><Input type="date" value={closesOn} onChange={(e) => setCloses(e.target.value)} /></Field>
      </div>
      <div className="flex justify-end"><Button loading={busy} disabled={!opensOn || !closesOn} onClick={async () => { setBusy(true); try { await api.put('/registration/window', { periodId, opensOn, closesOn }); toast('Registration window saved'); onDone(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); } }}>Save window</Button></div>
    </div>
  );
}

function SettingsTab({ settings, onSaved }: { settings: any; onSaved: () => void }) {
  const toast = useToast();
  const [s, setS] = useState(() => structuredClone(settings));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/registration/settings', { catWeight: Number(s.catWeight), minCredits: Number(s.minCredits), maxCredits: Number(s.maxCredits), probationBelow: Number(s.probationBelow), supCap: s.supCap === '' || s.supCap == null ? null : Number(s.supCap), gradeScale: s.gradeScale.map((g: any) => ({ ...g, min: Number(g.min), points: Number(g.points) })) });
      toast('Settings saved. Grades recalculated.');
      onSaved();
    } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  const setG = (i: number, k: string, v: unknown) => setS({ ...s, gradeScale: s.gradeScale.map((g: any, j: number) => (j === i ? { ...g, [k]: v } : g)) });
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Marks and credit limits">
        <div className="space-y-3 p-5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="CAT weight (%)"><Input type="number" min={0} max={100} value={s.catWeight} onChange={(e) => setS({ ...s, catWeight: e.target.value, examWeight: 100 - Number(e.target.value) })} /></Field>
            <Field label="Exam weight (%)"><Input value={s.examWeight} disabled /></Field>
            <Field label="Minimum credits"><Input type="number" value={s.minCredits} onChange={(e) => setS({ ...s, minCredits: e.target.value })} /></Field>
            <Field label="Maximum credits"><Input type="number" value={s.maxCredits} onChange={(e) => setS({ ...s, maxCredits: e.target.value })} /></Field>
            <Field label="Probation below CGPA" className="col-span-2"><Input type="number" step={0.1} value={s.probationBelow} onChange={(e) => setS({ ...s, probationBelow: e.target.value })} /></Field>
            <Field label="Supplementary pass capped at" className="col-span-2" hint={`Highest final mark a passed supplementary earns. Leave empty to use the pass mark (${settings.passMark}).`}><Input type="number" min={0} max={100} value={s.supCap ?? ''} placeholder={String(settings.passMark)} onChange={(e) => setS({ ...s, supCap: e.target.value })} /></Field>
          </div>
        </div>
      </Card>
      <Card title="Grading scale" subtitle="Highest grade first. Points feed GPA.">
        <div className="space-y-2 p-5">
          <div className="grid grid-cols-[44px_1fr_52px_48px_28px] sm:grid-cols-[52px_1fr_60px_56px_40px] gap-2 text-xs font-semibold text-ink-soft"><span>Grade</span><span>Meaning</span><span>From</span><span>Points</span><span>Pass</span></div>
          {s.gradeScale.map((g: any, i: number) => (
            <div key={i} className="grid grid-cols-[44px_1fr_52px_48px_28px] sm:grid-cols-[52px_1fr_60px_56px_40px] items-center gap-2">
              <Input value={g.letter} className="px-2" onChange={(e) => setG(i, 'letter', e.target.value)} />
              <Input value={g.label} className="px-2" onChange={(e) => setG(i, 'label', e.target.value)} />
              <Input type="number" value={g.min} className="px-2" onChange={(e) => setG(i, 'min', e.target.value)} />
              <Input type="number" step={0.5} value={g.points} className="px-2" onChange={(e) => setG(i, 'points', e.target.value)} />
              <input type="checkbox" className="h-5 w-5 accent-[rgb(var(--brand))]" checked={g.pass} onChange={(e) => setG(i, 'pass', e.target.checked)} aria-label={`${g.letter} is a pass`} />
            </div>
          ))}
          <div className="flex justify-end pt-2"><Button onClick={save} loading={busy}>Save and regrade</Button></div>
        </div>
      </Card>
    </div>
  );
}

// ═════════════ Supplementary examinations
function SupplementariesTab({ list, onChanged }: { list: any[]; onChanged: () => void }) {
  const { data, error, loading, reload } = useApi<any>('/registration/supplementaries');
  const [scheduling, setScheduling] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const units = useMemo(() => {
    const m = new Map<string, { subjectId: string; code: string | null; name: string; students: number; unscheduled: number }>();
    for (const s of list) {
      const u = m.get(s.subjectId) ?? { subjectId: s.subjectId, code: s.code, name: s.unit, students: 0, unscheduled: 0 };
      u.students++;
      if (!s.sitting) u.unscheduled++;
      m.set(s.subjectId, u);
    }
    return [...m.values()].sort((a, b) => b.unscheduled - a.unscheduled || a.name.localeCompare(b.name));
  }, [list]);
  const changed = () => { reload(); onChanged(); };
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Spinner />;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Units with students to sit" subtitle={`A pass earns at most ${data.cap} (pass mark ${data.passMark}). Change the cap under Grading & limits.`}>
        <ul className="divide-y divide-surface-line">
          {units.map((u) => (
            <li key={u.subjectId} className="flex items-center gap-3 px-5 py-3">
              <span className="min-w-0 flex-1"><span className="block font-medium">{unitLabel(u)}</span><span className="caption-4 text-ink-soft">{u.students} {u.students === 1 ? 'student' : 'students'}{u.unscheduled < u.students ? ` · ${u.students - u.unscheduled} already scheduled` : ''}</span></span>
              {u.unscheduled > 0 ? <Button size="sm" onClick={() => setScheduling(u.subjectId)}><CalendarCheck className="h-4 w-4" /> Schedule</Button> : <Badge tone="ok">Scheduled</Badge>}
            </li>
          ))}
          {!units.length && <li className="p-5 text-sm text-ink-soft">No one needs a supplementary right now.</li>}
        </ul>
      </Card>
      <Card title="Sittings" subtitle="Enter marks after the paper, then publish. A passed supplementary replaces the failed grade on the transcript.">
        <ul className="divide-y divide-surface-line">
          {data.sittings.map((s: any) => (
            <li key={s.id}>
              <button onClick={() => setOpen(s.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition duration-300 ease-out hover:bg-surface-sunken">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5"><span className="font-medium">{unitLabel(s)}</span>{s.published ? <Badge tone="ok">Results out</Badge> : s.marked ? <Badge tone="brand">{s.marked}/{s.entries} marked</Badge> : null}</span>
                  <span className="caption-4 block text-ink-soft">{day(s.sitOn)}{s.startsAt ? `, ${s.startsAt}` : ''}{s.venue ? ` · ${s.venue}` : ''} · {s.entries} {s.entries === 1 ? 'student' : 'students'}{s.published ? ` · ${s.passed} passed` : ''}</span>
                </span>
                <CaretRight className="h-4 w-4 shrink-0 text-ink-faint" />
              </button>
            </li>
          ))}
          {!data.sittings.length && <li className="p-5 text-sm text-ink-soft">No supplementary sittings yet.</li>}
        </ul>
      </Card>
      <Modal open={!!scheduling} onClose={() => setScheduling(null)} title={`Schedule a supplementary: ${unitLabel(units.find((u) => u.subjectId === scheduling) ?? { name: 'unit' })}`}>
        {scheduling && <ScheduleSitting subjectId={scheduling} onDone={(id) => { setScheduling(null); changed(); setOpen(id); }} />}
      </Modal>
      <Modal open={!!open} onClose={() => setOpen(null)} title={unitLabel(data.sittings.find((s: any) => s.id === open) ?? { name: 'Supplementary' })} wide>
        {open && <SittingDetail id={open} onChanged={changed} />}
      </Modal>
    </div>
  );
}

function ScheduleSitting({ subjectId, onDone }: { subjectId: string; onDone: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState({ sitOn: '', startsAt: '09:00', venue: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.post<any>('/registration/supplementaries', { subjectId, ...f });
      toast(`Sitting scheduled. ${r.registered} ${r.registered === 1 ? 'student' : 'students'} entered.`);
      onDone(r.id);
    } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date"><Input type="date" value={f.sitOn} onChange={(e) => setF({ ...f, sitOn: e.target.value })} /></Field>
        <Field label="Starts at"><Input type="time" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
      </div>
      <Field label="Venue"><Input value={f.venue} onChange={(e) => setF({ ...f, venue: e.target.value })} placeholder="e.g. Exam Hall B" /></Field>
      <p className="caption-4 text-ink-soft">Everyone on the supplementary list for this unit is entered, unless already waiting for another sitting.</p>
      <div className="flex justify-end"><Button onClick={save} loading={busy} disabled={!f.sitOn}>Schedule and enter students</Button></div>
    </div>
  );
}

function SittingDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const toast = useToast();
  const { data, error, loading, reload } = useApi<any>(`/registration/supplementaries/${id}`);
  const [marks, setMarks] = useState<Record<string, { mark: string; absent: boolean }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (data) setMarks(Object.fromEntries(data.entries.map((e: any) => [e.id, { mark: e.mark ?? '', absent: e.absent }])));
  }, [data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Spinner />;
  const { sitting: s, entries, passMark, cap, scale } = data;
  const run = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key);
    try { await fn(); toast(msg); reload(); onChanged(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(null); }
  };
  const preview = (raw: string) => {
    if (raw === '') return null;
    const m = Number(raw);
    const final = m >= passMark ? Math.min(m, cap) : m;
    const g = [...scale].sort((a: any, b: any) => b.min - a.min).find((x: any) => final >= x.min);
    return { final, g };
  };
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl bg-surface-sunken p-3"><p className="caption-5 text-ink-faint">Date</p><p className="font-semibold">{day(s.sitOn)}{s.startsAt ? `, ${s.startsAt}` : ''}</p></div>
        <div className="rounded-2xl bg-surface-sunken p-3"><p className="caption-5 text-ink-faint">Venue</p><p className="font-semibold">{s.venue ?? '—'}</p></div>
        <div className="rounded-2xl bg-surface-sunken p-3"><p className="caption-5 text-ink-faint">Students</p><p className="money text-xl font-semibold">{s.entries}</p></div>
        <div className="rounded-2xl bg-surface-sunken p-3"><p className="caption-5 text-ink-faint">Pass mark · cap</p><p className="money text-xl font-semibold">{passMark} · {cap}</p></div>
      </div>
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="title-4 font-semibold">Supplementary marks (out of 100)</p>
          <div className="flex flex-wrap gap-2">
            {!s.published && <Button size="sm" variant="secondary" loading={busy === 'reg'} onClick={() => run('reg', () => api.post(`/registration/supplementaries/${id}/register`, {}), 'Newly listed students entered')}><ArrowsClockwise className="h-4 w-4" /> Add newly listed</Button>}
            <Button size="sm" loading={busy === 'save'} onClick={() => run('save', () => api.put(`/registration/supplementaries/${id}/marks`, { marks: entries.map((e: any) => ({ entryId: e.id, mark: marks[e.id]?.absent || marks[e.id]?.mark === '' ? null : Number(marks[e.id]?.mark), absent: !!marks[e.id]?.absent })) }), 'Marks saved and graded')}>Save marks</Button>
          </div>
        </div>
        <div className="overflow-hidden rounded-2xl border border-surface-line">
          <div className="grid grid-cols-[1fr_72px_64px_56px] gap-2 bg-surface-sunken px-3 py-2 text-xs font-semibold text-ink-soft"><span>Student · first attempt</span><span>Mark</span><span>Absent</span><span className="text-right">Grade</span></div>
          <ul className="divide-y divide-surface-line">
            {entries.map((e: any) => {
              const m = marks[e.id] ?? { mark: '', absent: false };
              const p = m.absent ? null : preview(String(m.mark));
              return (
                <li key={e.id} className="grid grid-cols-[1fr_72px_64px_56px] items-center gap-2 px-3 py-2">
                  <span className="min-w-0"><span className="block truncate text-sm font-medium">{e.name}</span><span className="caption-5 money text-ink-faint">{e.originalGrade} ({e.originalFinal}) · {e.originalPeriod}{p && p.final !== Number(m.mark) ? ` · counts as ${p.final}` : ''}</span></span>
                  <Input aria-label={`Supplementary mark for ${e.name}`} type="number" min={0} max={100} inputMode="decimal" className="px-2" disabled={m.absent} value={m.absent ? '' : m.mark} onChange={(x) => setMarks({ ...marks, [e.id]: { ...m, mark: x.target.value } })} />
                  <input type="checkbox" className="h-5 w-5 justify-self-center accent-[rgb(var(--brand))]" checked={m.absent} onChange={(x) => setMarks({ ...marks, [e.id]: { ...m, absent: x.target.checked } })} aria-label={`${e.name} was absent`} />
                  <span className="text-right">{m.absent ? <span className="caption-5 text-ink-faint">Absent</span> : <GradeChip grade={p?.g?.letter ?? null} pass={p?.g?.pass} />}</span>
                </li>
              );
            })}
            {!entries.length && <li className="p-4 text-sm text-ink-soft">No students entered.</li>}
          </ul>
        </div>
      </div>
      <Toggle checked={s.published} onChange={(v) => run('pub', () => api.post(`/registration/supplementaries/${id}/publish`, { published: v }), v ? 'Supplementary results published' : 'Results withdrawn')} label="Publish results" description="Passes replace the failed grade on the transcript (marked as supplementary) and count towards GPA. A fail keeps the student on the list." />
    </div>
  );
}

export function RegistrationPage() {
  const t = useTerms();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'units';
  const periodId = params.get('period') ?? '';
  const { data, error, loading, reload } = useApi<any>(`/registration/overview${periodId ? `?periodId=${periodId}` : ''}`);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editWindow, setEditWindow] = useState(false);
  const [q, setQ] = useState('');
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); p.set(k, v); setParams(p); };
  const byCohort = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const o of data?.offerings ?? []) m.set(o.className ?? 'Open electives', [...(m.get(o.className ?? 'Open electives') ?? []), o]);
    return [...m.entries()];
  }, [data]);
  if (error) return <div><PageHeader title="Unit registration" /><ErrorState error={error} onRetry={reload} /></div>;
  if (loading || !data) return <div><PageHeader title="Unit registration" /><Skeleton className="h-96" /></div>;
  const { stats, window: w, period, settings } = data;
  const students = data.students.filter((s: any) => !q || `${s.name} ${s.admissionNo} ${s.className}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="animate-fade">
      <PageHeader eyebrow="Registry" title="Unit registration" description={`Offer units each ${t.period}, approve registrations, record marks and publish grades. GPA and transcripts update automatically.`}
        actions={<Select value={period.id} onChange={(e) => set('period', e.target.value)} aria-label={t.Period} className="w-auto">{data.periods.map((p: any) => <option key={p.id} value={p.id}>{p.name} · {p.yearName}{p.isCurrent ? ' (current)' : ''}</option>)}</Select>} />

      <div className="card mb-5 flex flex-col gap-3 p-5 sm:flex-row sm:items-center">
        <span className={clsx('rounded-2xl p-3', w.state === 'open' ? 'bg-growth-soft text-growth' : 'bg-navy/5 text-ink-soft')}><CalendarCheck className="h-6 w-6" weight="duotone" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2"><p className="title-3 font-semibold">{period.name} · {period.yearName}</p><Badge tone={WINDOW[w.state].tone}>{WINDOW[w.state].label}</Badge></div>
          <p className="caption-4 mt-0.5 text-ink-soft">{w.opensOn ? `Students register and drop units from ${day(w.opensOn)} to ${day(w.closesOn)}.` : 'Set a window so students can register themselves.'}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {stats.pending > 0 && <Button size="sm" onClick={async () => { await api.post('/registration/approve-pending', { periodId: period.id }); reload(); }}><CheckCircle className="h-4 w-4" /> Approve {stats.pending} pending</Button>}
          <Button size="sm" variant="secondary" onClick={() => setEditWindow(true)}>Change window</Button>
        </div>
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label={`${t.Learners} registered`} value={`${stats.registered}/${stats.students}`} sub={stats.notRegistered ? `${stats.notRegistered} not yet` : 'Everyone'} />
        <Stat label="Awaiting approval" value={stats.pending} tone={stats.pending ? 'warn' : undefined} />
        <Stat label="Below minimum credits" value={stats.underMin} tone={stats.underMin ? 'warn' : undefined} sub={`Minimum ${settings.minCredits}`} />
        <Stat label="On probation" value={data.probation.length} tone={data.probation.length ? 'bad' : undefined} sub={`${data.supplementary.length} supplementary`} />
      </div>

      <Tabs value={tab} onChange={(v) => set('tab', v)} items={[['units', `Offered ${t.subjects}`], ['students', t.Learners], ['standing', 'Standing', data.probation.length], ['sups', 'Supplementaries', data.supplementary.filter((x: any) => !x.sitting).length], ['settings', 'Grading & limits']]} />

      {tab === 'units' && (
        <div className="space-y-5">
          <div className="flex justify-end"><Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Offer a {t.subject}</Button></div>
          {!byCohort.length && <EmptyState icon={<BookOpenText className="h-6 w-6" />} title={`No ${t.subjects} offered this ${t.period}`} description="Offer units to each cohort so students can register." />}
          {byCohort.map(([cohort, list]) => (
            <Card key={cohort} title={cohort} subtitle={`${list.length} ${t.subjects} · ${list.reduce((s, o) => s + o.credits, 0)} credit hours`}>
              <ul className="divide-y divide-surface-line">
                {list.map((o: any) => (
                  <li key={o.id}>
                    <button onClick={() => setOpen(o.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition duration-300 ease-out hover:bg-surface-sunken">
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{unitLabel(o)}</span>
                          {o.pending > 0 && <Badge tone="warn">{o.pending} pending</Badge>}
                          {o.published ? <Badge tone="ok">Results out</Badge> : o.graded > 0 ? <Badge tone="brand">{o.graded} graded</Badge> : null}
                        </span>
                        <span className="caption-4 block text-ink-soft">{o.lecturer ?? 'No lecturer'} · {o.credits} credits</span>
                        <span className="mt-1.5 block h-1.5 max-w-xs overflow-hidden rounded-full bg-navy/5"><span className={clsx('block h-full rounded-full', o.registered >= o.capacity ? 'bg-bad' : 'bg-brand')} style={{ width: `${Math.min(100, (100 * o.registered) / o.capacity)}%` }} /></span>
                      </span>
                      <span className="money shrink-0 text-right text-sm font-semibold">{o.registered}<span className="text-ink-faint">/{o.capacity}</span></span>
                      <CaretRight className="h-4 w-4 shrink-0 text-ink-faint" />
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}

      {tab === 'students' && (
        <div className="space-y-3">
          <div className="relative sm:max-w-xs"><MagnifyingGlass className="absolute left-3 top-3 h-4 w-4 text-ink-faint" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or admission number" className="pl-9" /></div>
          <Card>
            <ul className="divide-y divide-surface-line">
              {students.map((s: any) => (
                <li key={s.id}>
                  <Link to={`/app/transcripts/${s.id}`} className="flex items-center gap-3 px-5 py-3 transition duration-300 ease-out hover:bg-surface-sunken">
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5"><span className="font-medium">{s.name}</span><Badge tone={STANDING_TONE[s.standing]}>{data.standingLabels[s.standing]}</Badge>{s.pending > 0 && <Badge tone="warn">{s.pending} pending</Badge>}</span>
                      <span className="caption-4 block text-ink-soft">{s.admissionNo} · {s.className}</span>
                    </span>
                    <span className="shrink-0 text-right"><span className="money block font-semibold">{gpaFmt(s.cgpa)}</span><span className={clsx('caption-5 money', s.credits < settings.minCredits ? 'text-warn' : 'text-ink-faint')}>{s.credits} cr</span></span>
                    <CaretRight className="h-4 w-4 shrink-0 text-ink-faint" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      {tab === 'standing' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title="Academic probation" subtitle={`CGPA below ${settings.probationBelow.toFixed(1)}: needs an academic adviser and a reduced load`}>
            <ul className="divide-y divide-surface-line">
              {data.probation.map((s: any) => (
                <li key={s.id}><Link to={`/app/transcripts/${s.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-sunken">
                  <span className="min-w-0 flex-1"><span className="block font-medium">{s.name}</span><span className="caption-4 text-ink-soft">{s.className} · {s.failed.length} failed {s.failed.length === 1 ? 'unit' : 'units'}</span></span>
                  <span className="money shrink-0 font-semibold text-bad">{gpaFmt(s.cgpa)}</span>
                </Link></li>
              ))}
              {!data.probation.length && <li className="p-5 text-sm text-ink-soft">No one is on probation.</li>}
            </ul>
          </Card>
          <Card title="Supplementary and retake list" subtitle="Failed units not yet passed">
            <ul className="divide-y divide-surface-line">
              {data.supplementary.map((s: any, i: number) => (
                <li key={i} className="flex items-center gap-3 px-5 py-3">
                  <span className="min-w-0 flex-1"><span className="block font-medium">{s.name}</span><span className="caption-4 text-ink-soft">{s.code} {s.unit} · {s.period}{s.sitting ? ` · sits ${day(s.sitting.sitOn)}${s.sitting.venue ? `, ${s.sitting.venue}` : ''}` : ''}</span></span>
                  <span className="shrink-0 text-right"><GradeChip grade={s.grade} pass={false} /><span className="caption-5 money block text-ink-faint">{s.final}</span></span>
                </li>
              ))}
              {!data.supplementary.length && <li className="p-5 text-sm text-ink-soft">No outstanding failed units.</li>}
            </ul>
          </Card>
        </div>
      )}

      {tab === 'sups' && <SupplementariesTab list={data.supplementary} onChanged={reload} />}
      {tab === 'settings' && <SettingsTab settings={settings} onSaved={reload} />}

      <Modal open={!!open} onClose={() => setOpen(null)} title={unitLabel(data.offerings.find((o: any) => o.id === open) ?? { name: 'Unit' })} wide>{open && <OfferingDetail id={open} onChanged={reload} />}</Modal>
      <Modal open={adding} onClose={() => setAdding(false)} title={`Offer a ${t.subject}`}>{adding && <AddOffering periodId={period.id} onDone={() => { setAdding(false); reload(); }} />}</Modal>
      <Modal open={editWindow} onClose={() => setEditWindow(false)} title="Registration window">{editWindow && <WindowEditor periodId={period.id} window={w} onDone={() => { setEditWindow(false); reload(); }} />}</Modal>
    </div>
  );
}

// ═════════════ Students and sponsors
export function MyUnitsPage() {
  const t = useTerms();
  const toast = useToast();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const sid = params.get('student');
  const { data, error, loading, reload } = useApi<any>(`/registration/mine${sid ? `?studentId=${sid}` : ''}`);
  const [busy, setBusy] = useState<string | null>(null);
  if (error) return <div><PageHeader title={`My ${t.subjects}`} /><ErrorState error={error} onRetry={reload} /></div>;
  if (loading || !data) return <div><PageHeader title={`My ${t.subjects}`} /><Skeleton className="h-96" /></div>;
  if (!data.student) return <div><PageHeader title={`My ${t.subjects}`} /><EmptyState icon={<GraduationCap className="h-6 w-6" />} title="No student record linked" description="Ask the Registry to link your account to your student record." /></div>;
  const s = data.student;
  const sponsor = !data.canRegister && can('children.view') && !can('self.view');
  const units = data.current?.units ?? [];
  const credits = units.reduce((t: number, u: any) => t + u.credits, 0);
  const act = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key);
    try { await fn(); toast(msg); reload(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(null); }
  };
  const trend = data.history.map((h: any) => ({ name: h.name.replace('Semester', 'Sem'), gpa: h.gpa }));
  const open = data.available.filter((o: any) => !o.mine);
  return (
    <div className="animate-fade">
      <PageHeader eyebrow={sponsor ? 'Sponsored student' : `${data.period?.name ?? ''}`} title={sponsor ? s.name : `My ${t.subjects}`}
        description={`${s.className ?? ''} · ${s.admissionNo}`}
        actions={<>
          {data.students.length > 1 && <Select value={s.id} onChange={(e) => setParams({ student: e.target.value })} className="w-auto">{data.students.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}
          <Link to="/app/timetable"><Button variant="secondary"><Clock className="h-4 w-4" /> Timetable</Button></Link>
          <Link to={`/app/transcripts/${s.id}`}><Button variant="secondary"><Certificate className="h-4 w-4" /> Transcript</Button></Link>
        </>} />

      <div className="mb-5 grid gap-3 sm:grid-cols-[1.2fr_1fr]">
        <div className="card relative overflow-hidden bg-navy p-5 text-white">
          <p className="caption-3 text-white/70">Cumulative GPA</p>
          <p className="money mt-1 text-5xl font-semibold tracking-tight">{gpaFmt(data.cgpa)}<span className="text-xl text-white/50"> / 4.00</span></p>
          <div className="mt-3 flex flex-wrap items-center gap-2"><Badge tone={STANDING_TONE[data.standing]}>{data.standingLabel}</Badge><span className="caption-4 money text-white/70">{data.creditsEarned} credits earned</span></div>
          <GraduationCap className="pointer-events-none absolute -bottom-4 -right-4 h-28 w-28 text-white/5" weight="fill" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Stat label={`This ${t.period}`} value={`${units.length} ${units.length === 1 ? t.subject : t.subjects}`} sub={<span className="money">{credits} credit hours</span>} />
          <Stat label="Last GPA" value={gpaFmt(data.history.at(-1)?.gpa)} sub={data.history.at(-1)?.name ?? 'No results yet'} />
        </div>
      </div>

      {data.failed.length > 0 && (
        <div className="mb-5"><Alert tone="warn" title={`${data.failed.length} ${data.failed.length === 1 ? 'unit needs' : 'units need'} a supplementary exam or retake`}>{data.failed.map((f: any) => `${f.code ?? ''} ${f.name} (${f.grade})${f.sitting ? `: supplementary on ${day(f.sitting.sitOn)}${f.sitting.startsAt ? ` at ${f.sitting.startsAt}` : ''}${f.sitting.venue ? `, ${f.sitting.venue}` : ''}` : ''}`).join('; ')}.{data.failed.some((f: any) => !f.sitting) ? ' The Registry will publish the remaining supplementary dates.' : ''}</Alert></div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-5">
          <Card title={`${data.period?.name ?? 'Current'} ${t.subjects}`} subtitle={data.window?.opensOn ? `${WINDOW[data.window.state].label}: ${day(data.window.opensOn)} to ${day(data.window.closesOn)}` : undefined}>
            {!units.length ? (
              <div className="p-5"><EmptyState icon={<BookOpenText className="h-6 w-6" />} title={`No ${t.subjects} registered yet`} description={data.canRegister ? 'Choose units below.' : 'Registration happens during the registration window.'} /></div>
            ) : (
              <ul className="divide-y divide-surface-line">
                {units.map((u: any) => (
                  <li key={u.registrationId} className="flex items-center gap-3 px-5 py-3">
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5"><span className="font-medium">{unitLabel(u)}</span><Badge tone={REG_TONE[u.status]}>{REG_LABEL[u.status]}</Badge></span>
                      <span className="caption-4 money block text-ink-soft">{u.lecturer ?? 'Lecturer to be assigned'} · {u.credits} cr{u.cat != null ? ` · CAT ${u.cat}%` : ''}</span>
                    </span>
                    <span className="shrink-0"><GradeChip grade={u.grade} pass={u.pass} /></span>
                    {data.canRegister && u.final == null && (
                      <Button size="sm" variant="ghost" className="shrink-0" loading={busy === u.registrationId} onClick={() => confirm(`Drop ${u.name}?`) && act(u.registrationId, () => api.post(`/registration/my/${u.registrationId}/drop`, {}), 'Unit dropped')}><XCircle className="h-4 w-4" /><span className="sr-only sm:not-sr-only">Drop</span></Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {data.canRegister && (
            <Card title="Register for units" subtitle="Your registration goes to the Registry for approval.">
              <div className="border-b border-surface-line p-5"><CreditMeter credits={credits} min={data.settings.minCredits} max={data.settings.maxCredits} /></div>
              <ul className="divide-y divide-surface-line">
                {open.map((o: any) => {
                  const full = o.registered >= o.capacity;
                  const over = credits + o.credits > data.settings.maxCredits;
                  return (
                    <li key={o.id} className="flex items-center gap-3 px-5 py-3">
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{unitLabel(o)}</span>
                        <span className="caption-4 money block text-ink-soft">{o.credits} cr · {o.lecturer ?? 'TBA'} · {Math.max(0, o.capacity - o.registered)} places left{!o.classId ? ' · elective' : ''}</span>
                      </span>
                      <Button size="sm" className="shrink-0" disabled={full || over} loading={busy === o.id} onClick={() => act(o.id, () => api.post('/registration/my/register', { offeringId: o.id }), `${o.name} added. Waiting for approval.`)}>{full ? 'Full' : over ? 'Over limit' : 'Register'}</Button>
                    </li>
                  );
                })}
                {!open.length && <li className="p-5 text-sm text-ink-soft">You are registered for every unit offered to you.</li>}
              </ul>
            </Card>
          )}

          {data.periods.filter((p: any) => p.periodId !== data.period?.id && p.gpa !== null).reverse().map((p: any) => (
            <Card key={p.periodId} title={`${p.name} · ${p.yearName}`} action={<span className="money shrink-0 text-sm font-semibold">GPA {gpaFmt(p.gpa)}</span>}>
              <ul className="divide-y divide-surface-line">
                {p.units.map((u: any) => (
                  <li key={u.registrationId} className="flex items-center gap-3 px-5 py-2.5">
                    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{unitLabel(u)}</span><span className="caption-5 money text-ink-faint">{u.credits} cr{u.final != null ? ` · ${u.final}%` : ''}</span></span>
                    <GradeChip grade={u.grade} pass={u.pass} />
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>

        <Card title="Is my GPA going up?" className="self-start">
          {trend.length < 1 ? <p className="p-5 text-sm text-ink-soft">Appears once results are published.</p> : (
            <div className="h-56 p-3">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trend} margin={{ top: 10, right: 12, bottom: 0, left: -24 }}>
                  <CartesianGrid stroke="#E4E9F1" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                  <YAxis domain={[0, 4]} ticks={[0, 1, 2, 3, 4]} tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                  <Tooltip formatter={(v: number) => v.toFixed(2)} />
                  <Line type="monotone" dataKey="gpa" name="GPA" stroke="rgb(var(--brand))" strokeWidth={2.5} dot={{ r: 4 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="border-t border-surface-line p-5 text-sm">
            <p className="caption-3 mb-2 font-semibold">Grading scale</p>
            <div className="grid grid-cols-2 gap-1.5">
              {data.settings.gradeScale.map((g: any) => <span key={g.letter} className="caption-4 flex items-center gap-1.5"><GradeChip grade={g.letter} pass={g.pass} /> {g.min}+ · {g.label}</span>)}
            </div>
            <p className="caption-5 mt-2 text-ink-faint">Final mark = CAT {data.settings.catWeight}% + exam {data.settings.examWeight}%.</p>
          </div>
        </Card>
      </div>
    </div>
  );
}

// ═════════════ Transcript
const TRANSCRIPT_CSS = `
@media print {
  @page { size: A4; margin: 12mm; }
  body * { visibility: hidden !important; }
  #transcript, #transcript * { visibility: visible !important; }
  #transcript { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none !important; border: 0 !important; }
  #transcript .no-print { display: none !important; }
  #transcript section { break-inside: avoid; }
  #transcript * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

export function TranscriptPage() {
  const { studentId } = useParams();
  const { can } = useAuth();
  const { data: tr, error, loading, reload } = useApi<any>(`/registration/transcripts/${studentId}`);
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (tr?.verification?.text) QRCode.toDataURL(tr.verification.text, { margin: 1, width: 160, color: { dark: '#101B2D', light: '#FFFFFF' } }).then(setQr).catch(() => setQr(null));
  }, [tr]);
  const back = can('registration.manage') ? '/app/registration?tab=students' : '/app/my-units';
  if (error) return <div><Link to={back} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft"><ArrowLeft className="h-4 w-4" /> Back</Link><ErrorState error={error} onRetry={reload} /></div>;
  if (loading || !tr) return <Skeleton className="h-[600px]" />;
  const accent = tr.institution.primaryColor ?? '#101B2D';
  return (
    <div className="animate-fade">
      <style>{TRANSCRIPT_CSS}</style>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Link to={back} className="inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back</Link>
        <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print or save PDF</Button>
      </div>
      <article id="transcript" className="card mx-auto max-w-3xl overflow-hidden bg-white">
        <div className="h-2" style={{ background: accent }} />
        <header className="flex flex-col items-center gap-1 border-b border-surface-line px-5 pb-5 pt-6 text-center">
          {tr.institution.logoUrl ? <img src={tr.institution.logoUrl} alt="" className="h-14 w-14 rounded-xl object-contain" /> : <span className="rounded-2xl p-3 text-white" style={{ background: accent }}><GraduationCap className="h-7 w-7" weight="fill" /></span>}
          <h1 className="heading-6 mt-2 uppercase tracking-wide">{tr.institution.name}</h1>
          {tr.institution.motto && <p className="caption-4 italic text-ink-soft">“{tr.institution.motto}”</p>}
          <p className="caption-5 text-ink-faint">{[tr.institution.region, tr.institution.phone, tr.institution.email].filter(Boolean).join(' · ')}</p>
          <p className="eyebrow mt-3 rounded-full border border-surface-line px-3 py-1 text-ink">{tr.type === 'university' ? 'Academic transcript' : 'Statement of results'}</p>
        </header>
        <section className="grid gap-x-6 gap-y-3 border-b border-surface-line px-5 py-4 text-sm sm:grid-cols-2">
          <div className="min-w-0"><p className="caption-5 text-ink-faint">Name</p><p className="font-semibold">{tr.student.name}</p></div>
          <div className="min-w-0"><p className="caption-5 text-ink-faint">Registration number</p><p className="font-semibold">{tr.student.admissionNo}</p></div>
          <div className="min-w-0"><p className="caption-5 text-ink-faint">Programme</p><p className="font-semibold">{tr.student.programme}</p></div>
          <div className="min-w-0"><p className="caption-5 text-ink-faint">Year / level · admitted</p><p className="font-semibold">{tr.student.levelName ?? '—'} · {day(tr.student.admittedOn)}</p></div>
        </section>
        {!tr.periods.length ? (
          <div className="p-6"><EmptyState icon={<Certificate className="h-6 w-6" />} title="No published results yet" description="Results appear here once the Registry publishes them." /></div>
        ) : tr.periods.map((p: any) => (
          <section key={p.periodId} className="border-b border-surface-line px-5 py-4">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2"><h2 className="title-3 font-semibold">{p.name} · {p.yearName}</h2><span className="money text-sm font-semibold">GPA {gpaFmt(p.gpa)} · {p.credits} cr</span></div>
            <table className="w-full table-fixed text-sm">
              <thead><tr className="text-left text-xs text-ink-soft"><th className="w-[72px] py-1 font-semibold sm:w-24">Code</th><th className="py-1 font-semibold">Unit</th><th className="w-10 py-1 text-right font-semibold">Cr</th><th className="hidden w-14 py-1 text-right font-semibold sm:table-cell">Mark</th><th className="w-14 py-1 text-right font-semibold">Grade</th></tr></thead>
              <tbody>
                {p.units.map((u: any, i: number) => (
                  <tr key={i} className="border-t border-surface-line">
                    <td className="py-1.5 pr-2 align-top text-xs font-medium sm:text-sm">{u.code ?? '—'}</td>
                    <td className="py-1.5 pr-2 align-top">{u.name}{u.supplementary && <span className="caption-5 ml-1 text-ink-soft">(passed at supplementary)</span>}</td>
                    <td className="money py-1.5 text-right align-top">{u.credits}</td>
                    <td className="money hidden py-1.5 text-right align-top sm:table-cell">{u.final}</td>
                    <td className={clsx('money py-1.5 text-right align-top font-semibold', u.pass === false && 'text-bad')}>{u.grade}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
        <section className="grid gap-4 px-5 py-5 sm:grid-cols-[1fr_auto]">
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap gap-6">
              <div><p className="caption-5 text-ink-faint">Cumulative GPA</p><p className="money text-3xl font-semibold">{gpaFmt(tr.cgpa)}</p></div>
              <div><p className="caption-5 text-ink-faint">Credits earned</p><p className="money text-3xl font-semibold">{tr.creditsEarned}</p></div>
            </div>
            <p><span className="caption-5 text-ink-faint">Academic standing: </span><Badge tone={STANDING_TONE[tr.standing]}>{tr.standingLabel}</Badge></p>
            <p className="caption-5 text-ink-soft">Grading: {tr.scale.map((g: any) => `${g.letter} ${g.min}+ (${g.points})`).join(', ')}. Final mark = CAT {tr.weights.cat}% + examination {tr.weights.exam}%. GPA is weighted by credit hours.{tr.periods.some((p: any) => p.units.some((u: any) => u.supplementary)) ? ' Units passed at a supplementary examination carry the capped mark.' : ''}</p>
            <div className="flex flex-wrap gap-8 pt-6">
              <div className="w-40 border-t border-ink/40 pt-1"><p className="caption-5 text-ink-soft">Academic Registrar</p></div>
              <div className="w-28 border-t border-ink/40 pt-1"><p className="caption-5 text-ink-soft">Date: {day(tr.issuedOn)}</p></div>
            </div>
          </div>
          <div className="flex flex-col items-center gap-1 sm:items-end">
            {qr ? <img src={qr} alt="Verification QR code" className="h-28 w-28" /> : <SealCheck className="h-16 w-16 text-ink-faint" />}
            <p className="caption-5 text-ink-faint">Verification code</p>
            <p className="money font-mono text-sm font-semibold tracking-wider">{tr.verification.code}</p>
          </div>
        </section>
        <p className="caption-5 border-t border-surface-line bg-surface-sunken px-5 py-2 text-center text-ink-faint">Issued through EduOS. Not valid if altered. Confirm the verification code with the Registry.</p>
      </article>
      <p className="no-print caption-4 mx-auto mt-3 max-w-3xl text-ink-soft"><Warning className="mr-1 inline h-4 w-4" />Only published results appear on the transcript. <DownloadSimple className="ml-1 inline h-4 w-4" /> Use “Print or save PDF” to download.</p>
    </div>
  );
}
