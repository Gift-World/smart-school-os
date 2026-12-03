import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { clsx } from 'clsx';
import { CheckCircle2, Circle, ArrowRight, Plus } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { TYPE_LABEL, fmtDate } from '../lib/format';
import { useAuth } from '../lib/auth';
import { Alert, Badge, Button, Card, ErrorState, Field, Input, PageHeader, Spinner, useToast, Select, Modal } from '../components/ui';

export function SetupChecklist() {
  const { data, error, reload } = useApi<any>('/setup/checklist');
  const { me } = useAuth();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const done = data.steps.filter((s: any) => s.done).length;
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Set up your school" description={`${me?.institution?.name} · ${TYPE_LABEL[me?.institution?.type ?? ''] ?? ''}`} />
      <Card>
        <div className="border-b border-surface-line px-5 py-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">{done} of {data.steps.length} complete</span>
            {data.complete && <Badge tone="ok">Ready</Badge>}
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-navy/5">
            <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${(100 * done) / data.steps.length}%` }} />
          </div>
        </div>
        <ol className="divide-y divide-surface-line">
          {data.steps.map((s: any, i: number) => {
            const next = !s.done && data.steps.slice(0, i).every((p: any) => p.done);
            return (
              <li key={s.key}>
                <Link to={s.href} className={clsx('flex items-center gap-3 px-5 py-4 hover:bg-surface-sunken', next && 'bg-brand-soft/60')}>
                  {s.done ? <CheckCircle2 className="h-5 w-5 text-ok" /> : <Circle className={clsx('h-5 w-5', next ? 'text-brand' : 'text-slate-300')} />}
                  <span className={clsx('flex-1 text-sm', s.done ? 'text-ink-soft line-through decoration-ink-faint' : 'font-medium')}>{s.label}</span>
                  {next && <span className="flex items-center gap-1 text-xs font-medium text-brand">Start <ArrowRight className="h-3.5 w-3.5" /></span>}
                </Link>
              </li>
            );
          })}
        </ol>
      </Card>
      {data.complete && (
        <div className="mt-4 text-center">
          <Link to="/app"><Button size="lg">Go to the command center <ArrowRight className="h-4 w-4" /></Button></Link>
        </div>
      )}
    </div>
  );
}

const STAGE_LABEL: Record<string, string> = {
  pre_primary: 'Pre-primary', lower_primary: 'Lower primary', upper_primary: 'Upper primary', junior: 'Junior school', senior: 'Senior school', secondary: 'Secondary (legacy)', tertiary: 'Tertiary',
};

export function AcademicStructure() {
  const acad = useApi<any>('/academics');
  const hasStructure = acad.data && acad.data.levels.length > 0;
  if (acad.error) return <ErrorState error={acad.error} onRetry={acad.reload} />;
  if (!acad.data) return <Spinner />;
  return hasStructure ? <StructureView data={acad.data} reload={acad.reload} /> : <StructureWizard onDone={acad.reload} />;
}

function StructureWizard({ onDone }: { onDone: () => void }) {
  const { data: preset, error } = useApi<any>('/academics/preset');
  const [levels, setLevels] = useState<Set<string>>(new Set());
  const [subjects, setSubjects] = useState<Set<string>>(new Set());
  const [periods, setPeriods] = useState<any[]>([]);
  const [yearName, setYearName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const toast = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (!preset) return;
    setLevels(new Set(preset.levels.map((l: any) => l.name)));
    setSubjects(new Set(preset.subjects.map((s: any) => s.name)));
    setPeriods(preset.periods);
    setYearName(String(preset.year));
  }, [preset]);

  const stages = useMemo(() => {
    if (!preset) return [];
    const by: Record<string, any[]> = {};
    preset.levels.forEach((l: any) => (by[l.stage] ??= []).push(l));
    return Object.entries(by);
  }, [preset]);

  if (error) return <ErrorState error={error} />;
  if (!preset) return <Spinner />;
  const chosenStages = new Set(preset.levels.filter((l: any) => levels.has(l.name)).map((l: any) => l.stage));
  const relevantSubjects = preset.subjects.filter((s: any) => s.stages.some((st: string) => chosenStages.has(st)));

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, v: string) => {
    const n = new Set(set);
    n.has(v) ? n.delete(v) : n.add(v);
    setter(n);
  };

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/academics/structure', {
        yearName,
        periods,
        levels: preset.levels.filter((l: any) => levels.has(l.name)),
        subjects: relevantSubjects.filter((s: any) => subjects.has(s.name)),
        departments: preset.departments,
      });
      toast('Academic structure saved');
      onDone();
      navigate('/app/setup');
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Academic structure" description={`We’ve suggested a structure for a ${TYPE_LABEL[preset.type]?.toLowerCase()}. Untick anything you don’t offer. Everything stays editable.`} />
      {err instanceof Error && <div className="mb-4"><Alert tone="bad">{err.message}</Alert></div>}
      <div className="space-y-4">
        <Card title="1. Academic year and terms" subtitle="Suggested dates: align them with the Ministry of Education calendar for your school.">
          <div className="space-y-3 p-5">
            <Field label="Academic year" className="max-w-[200px]" error={fieldError(err, 'yearName')}>
              <Input value={yearName} onChange={(e) => setYearName(e.target.value)} />
            </Field>
            {periods.map((p, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_1fr] gap-2 sm:gap-3">
                <Input aria-label="Term name" value={p.name} onChange={(e) => setPeriods(periods.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <Input aria-label="Starts" type="date" value={p.startsOn} onChange={(e) => setPeriods(periods.map((x, j) => (j === i ? { ...x, startsOn: e.target.value } : x)))} />
                <Input aria-label="Ends" type="date" value={p.endsOn} onChange={(e) => setPeriods(periods.map((x, j) => (j === i ? { ...x, endsOn: e.target.value } : x)))} />
              </div>
            ))}
            {fieldError(err, 'periods') && <p className="text-xs text-bad">{fieldError(err, 'periods')}</p>}
          </div>
        </Card>
        <Card title="2. Levels you offer" subtitle={`${levels.size} selected`}>
          <div className="space-y-4 p-5">
            {stages.map(([stage, ls]) => (
              <div key={stage}>
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-faint">{STAGE_LABEL[stage]}</p>
                <div className="flex flex-wrap gap-2">
                  {ls.map((l: any) => (
                    <button key={l.name} type="button" onClick={() => toggle(levels, setLevels, l.name)} aria-pressed={levels.has(l.name)} className={clsx('rounded-lg border px-3 py-1.5 text-sm transition', levels.has(l.name) ? 'border-brand bg-brand-soft font-medium text-brand' : 'border-surface-line text-ink-soft hover:border-surface-line')}>
                      {l.name}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>
        <Card title={`3. ${preset.type === 'university' ? 'Common courses' : preset.type === 'tvet' || preset.type === 'college' ? 'Common units' : 'Learning areas'}`} subtitle="Starter list based on the current curriculum. Verify against current KICD designs and add your own later.">
          <div className="grid gap-1 p-3 sm:grid-cols-2">
            {relevantSubjects.map((s: any) => (
              <label key={s.name} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-sunken">
                <input type="checkbox" className="h-4 w-4 rounded border-surface-line text-brand" checked={subjects.has(s.name)} onChange={() => toggle(subjects, setSubjects, s.name)} />
                <span className="flex-1">{s.name}</span>
                <span className="text-xs text-ink-faint">{s.stages.filter((st: string) => chosenStages.has(st)).map((st: string) => STAGE_LABEL[st]).join(', ')}</span>
              </label>
            ))}
          </div>
        </Card>
        <div className="flex justify-end">
          <Button size="lg" loading={busy} onClick={submit} disabled={!levels.size}>Save academic structure</Button>
        </div>
      </div>
    </div>
  );
}

function StructureView({ data, reload }: { data: any; reload: () => void }) {
  const [adding, setAdding] = useState<null | 'level' | 'subject'>(null);
  const toast = useToast();
  const setCurrent = async (id: string) => {
    try {
      await api.post(`/academics/periods/${id}/current`);
      toast('Current term updated');
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  return (
    <div>
      <PageHeader
        title="Academic structure"
        description="Years, terms, levels and learning areas used across classes, registers and reports."
        actions={
          <>
            <Button variant="secondary" onClick={() => setAdding('level')}><Plus className="h-4 w-4" /> Level</Button>
            <Button variant="secondary" onClick={() => setAdding('subject')}><Plus className="h-4 w-4" /> Learning area</Button>
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Terms" subtitle={data.years.map((y: any) => y.name).join(', ')}>
          <ul className="divide-y divide-surface-line">
            {data.periods.map((p: any) => (
              <li key={p.id} className="flex items-center justify-between px-5 py-3 text-sm">
                <span>
                  <span className="font-medium">{p.name}</span>
                  <span className="block text-xs text-ink-soft">{fmtDate(p.startsOn)} – {fmtDate(p.endsOn, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                </span>
                {p.isCurrent ? <Badge tone="ok">Current</Badge> : <Button size="sm" variant="ghost" onClick={() => setCurrent(p.id)}>Set current</Button>}
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Levels" subtitle={`${data.levels.length} levels`}>
          <ul className="divide-y divide-surface-line">
            {data.levels.map((l: any) => (
              <li key={l.id} className="flex items-center justify-between px-5 py-2.5 text-sm">
                <span><span className="font-medium">{l.name}</span> <span className="text-xs text-ink-faint">{STAGE_LABEL[l.stage]}</span></span>
                <span className="text-xs text-ink-soft">{l.classes} class{l.classes === 1 ? '' : 'es'}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Learning areas" subtitle={`${data.subjects.length} configured`}>
          <ul className="max-h-[480px] divide-y divide-surface-line overflow-y-auto">
            {data.subjects.map((s: any) => (
              <li key={s.id} className="px-5 py-2.5 text-sm">
                <span className="font-medium">{s.name}</span>
                <span className="block text-xs text-ink-faint">{s.stages.map((st: string) => STAGE_LABEL[st]).join(', ')}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <AddStructureModal kind={adding} onClose={() => setAdding(null)} onDone={reload} />
    </div>
  );
}

function AddStructureModal({ kind, onClose, onDone }: { kind: null | 'level' | 'subject'; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [stage, setStage] = useState('upper_primary');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    setName('');
    setErr(null);
  }, [kind]);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (kind === 'level') await api.post('/academics/levels', { name, stage });
      else await api.post('/academics/subjects', { name, kind: 'learning_area', stages: [stage] });
      toast(`${kind === 'level' ? 'Level' : 'Learning area'} added`);
      onDone();
      onClose();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={!!kind} onClose={onClose} title={kind === 'level' ? 'Add level' : 'Add learning area'}>
      <div className="space-y-4">
        {err instanceof Error && !fieldError(err, 'name') && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Name" error={fieldError(err, 'name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder={kind === 'level' ? 'e.g. Grade 10' : 'e.g. French'} />
        </Field>
        <Field label="Stage">
          <Select value={stage} onChange={(e) => setStage(e.target.value)}>
            {Object.entries(STAGE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={submit}>Add</Button>
        </div>
      </div>
    </Modal>
  );
}
