import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { clsx } from 'clsx';
import { CalendarBlank, Check, ChalkboardTeacher, Image, PencilSimple, Plus, Trash, TreeStructure, X } from '@phosphor-icons/react';
import { ArrowRight, CheckCircle2, Circle } from '../components/icons';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, useToast } from '../components/ui';
import { DepartmentIcon } from '../components/score';
import { Chips, HIGHER_SECTIONS, PickOrWrite, SayBox, SectionPicker, shortLevels, Tag, type Change, type Choice } from '../components/setup/parts';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate } from '../lib/format';
import { say } from '../lib/say';
import { useTerms } from '../lib/terms';
import { WebsiteFill } from '../components/website/WebsiteFill';
import { LogoUpload } from '../components/website/LogoUpload';

/**
 * Setting the school up. Everything is filled in from what the school said it is; the person only
 * corrects it. The same pieces are used afterwards to add a section, a class or a subject.
 */
interface Level { name: string; stage: string; curriculum: string | null; section: string; on: boolean; streams?: string[] }
interface Subject { name: string; code?: string; kind: string; stages: string[]; offeredIn: string[]; pathway?: string; department: string | null; on: boolean; levels?: string[] }
interface Dept { name: string; kind?: string }
interface Period { name: string; startsOn: string; endsOn: string }
interface Suggest {
  type: string; year: number; canMix: boolean; sections: string[]; choices: Choice[]; periodKind: string; levels: Level[]; subjects: Subject[]; departments: Dept[]; periods: Period[];
  profile: { dayBoarding: string | null; ownership: string | null; learnerMix: string | null; divisionWord: string | null; website: string | null };
}
interface Draft { sections: string[]; yearName: string; periods: Period[]; levels: Level[]; subjects: Subject[]; departments: Dept[] }

const draftOf = (s: Suggest): Draft => ({ sections: s.sections, yearName: String(s.year), periods: s.periods, levels: s.levels, subjects: s.subjects, departments: s.departments });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** A subject shows when at least one chosen class takes it. */
const taken = (s: Subject, levels: Level[]) => levels.some((l) => l.on && (s.offeredIn.length ? s.offeredIn.includes(`${l.curriculum}:${l.stage}`) : s.stages.includes(l.stage)));
const read = <T,>(store: Storage | undefined, key: string): T | null => {
  try {
    return JSON.parse(store?.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};

// ───── What approved words do to the plan on screen
function applyToDraft(d: Draft, changes: Change[], kind: string): Draft {
  let n: Draft = { ...d, levels: d.levels.map((l) => ({ ...l })), subjects: d.subjects.map((s) => ({ ...s })), departments: [...d.departments] };
  const stages = () => [...new Set(n.levels.filter((l) => l.on).map((l) => l.stage))];
  const subject = (name: string, department?: string | null, levels?: string[]) => {
    const s = n.subjects.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (s) {
      s.on = true;
      if (department) s.department = department;
      if (levels?.length) s.levels = levels;
      // Ticked on purpose, so it must reach the classes this school really has.
      if (!taken(s, n.levels)) Object.assign(s, { stages: [...new Set([...s.stages, ...stages()])], offeredIn: [] });
    } else {
      const at = levels?.length ? n.levels.filter((l) => levels.includes(l.name)).map((l) => l.stage) : stages();
      n.subjects.push({ name, kind, stages: [...new Set(at)], offeredIn: [], department: department ?? null, on: true, levels });
    }
  };
  const dept = (name: string) => { if (!n.departments.some((x) => x.name.toLowerCase() === name.toLowerCase())) n.departments.push({ name }); };
  for (const c of changes) {
    if (c.op === 'levels') n.levels.forEach((l) => (l.on = c.value.includes(l.name)));
    else if (c.op === 'streams') n.levels.forEach((l) => { if (c.levels === 'all' ? l.on : c.levels.includes(l.name)) { l.on = true; l.streams = c.value; } });
    else if (c.op === 'subject.add') { if (c.department) dept(c.department); subject(c.name, c.department, c.levels); }
    else if (c.op === 'subject.remove') n.subjects.forEach((s) => { if (s.name === c.name) s.on = false; });
    else if (c.op === 'department.add') { dept(c.name); c.subjects?.forEach((s) => subject(s, n.departments.find((x) => x.name.toLowerCase() === c.name.toLowerCase())!.name)); }
    else if (c.op === 'department.remove') {
      n.departments = n.departments.filter((x) => x.name !== c.name);
      n.subjects.forEach((s) => { if (s.department === c.name) s.department = null; });
    }
  }
  return n;
}

export function SetupPage() {
  const acad = useApi<any>('/academics');
  const { can } = useAuth();
  if (acad.error) return <ErrorState error={acad.error} onRetry={acad.reload} />;
  if (!acad.data) return <Spinner />;
  return acad.data.levels.length || !can('academics.manage') ? <SetupChecklist /> : <SetupWizard onDone={acad.reload} />;
}

// ───── The guided setup
function SetupWizard({ onDone }: { onDone: () => void }) {
  const { me, can, refresh } = useAuth();
  const t = useTerms();
  const toast = useToast();
  const key = `eduos.setup.${me?.institution?.id}`;
  const suggest = useApi<Suggest>('/academics/suggest');
  const [d, setD] = useState<Draft | null>(null);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const top = useRef<HTMLDivElement>(null);
  const s = suggest.data;
  const kind = HIGHER_SECTIONS.includes(s?.sections[0] ?? '') ? 'unit' : t.subject === 'learning area' ? 'learning_area' : 'subject';

  useEffect(() => {
    if (!s || d) return;
    const kept = read<{ d: Draft; step: number }>(globalThis.localStorage, key);
    if (kept?.d?.levels?.length && kept.d.sections.join() === s.sections.join()) {
      setD(kept.d);
      setStep(kept.step);
    } else setD(applyToDraft(draftOf(s), read<Change[]>(globalThis.sessionStorage, 'eduos.signup.said') ?? [], kind));
  }, [s, d, key, kind]);
  useEffect(() => {
    if (!d) return;
    try {
      localStorage.setItem(key, JSON.stringify({ d, step }));
    } catch {
      /* storage unavailable: the plan lives until the page closes */
    }
  }, [d, step, key]);
  // The bar at the bottom holds Back and Next, so the Ask button sits above it.
  useEffect(() => {
    const at = document.querySelector<HTMLElement>('[class*="--assistant-offset"]');
    at?.style.setProperty('--assistant-offset', '5.75rem');
    return () => { at?.style.removeProperty('--assistant-offset'); };
  }, []);
  const go = (n: number) => { setStep(n); top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };

  const reshape = async (sections: string[]) => {
    const next = await api.get<Suggest>(`/academics/suggest?sections=${sections.join(',')}`);
    setD((old) => {
      const fresh = draftOf(next);
      // Keep what was already corrected for the parts that stay.
      fresh.levels = fresh.levels.map((l) => old?.levels.find((x) => x.name === l.name) ?? l);
      fresh.subjects = [...fresh.subjects.map((x) => { const o = old?.subjects.find((y) => y.name === x.name); return o ? { ...x, on: o.on, department: o.department ?? x.department } : x; }), ...(old?.subjects.filter((o) => !fresh.subjects.some((x) => x.name === o.name) && !o.offeredIn.length) ?? [])];
      fresh.departments = [...(old?.departments ?? []), ...fresh.departments.filter((x) => !old?.departments.some((o) => o.name === x.name))];
      return fresh;
    });
  };
  const fromWords = async (changes: Change[]) => {
    const sections = (changes.find((c) => c.op === 'sections') as { value: string[] } | undefined)?.value;
    if (sections) await reshape(sections);
    setD((x) => x && applyToDraft(x, changes, kind));
    const shape = Object.fromEntries(changes.filter((c) => ['dayBoarding', 'ownership', 'learnerMix'].includes(c.op)).map((c) => [c.op, (c as any).value]));
    if (Object.keys(shape).length) await api.put('/academics/profile', shape).then(refresh);
    toast('Changed. Check it below.');
  };
  const understand = async (text: string) =>
    (await api.post<{ changes: Change[] }>('/academics/understand', { text, draft: { subjects: d!.subjects.map((x) => x.name), departments: d!.departments.map((x) => x.name), levels: d!.levels.filter((l) => l.on).map((l) => l.name), sections: d!.sections } })).changes;

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const levels = d!.levels.filter((l) => l.on);
      const subjects = d!.subjects.filter((x) => x.on && taken(x, levels));
      const higher = HIGHER_SECTIONS.includes(d!.sections[0]);
      await api.post('/academics/setup', {
        ...(can('institution.manage') && s!.canMix ? { sections: d!.sections } : {}),
        yearName: d!.yearName,
        periods: d!.periods,
        levels: levels.map((l) => ({ name: l.name, stage: l.stage, curriculum: l.curriculum, classes: !higher, streams: l.streams ?? [] })),
        subjects: subjects.map(({ name, code, kind: k, stages, offeredIn, levels: only }) => ({ name, code, kind: k, stages, offeredIn, levels: only })),
        departments: d!.departments.map((x) => ({ ...x, subjects: subjects.filter((y) => y.department === x.name).map((y) => y.name) })),
      });
      try {
        localStorage.removeItem(key);
        sessionStorage.removeItem('eduos.signup.said');
      } catch {
        /* storage unavailable */
      }
      await refresh();
      toast('Your school is ready');
      onDone();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  if (suggest.error) return <ErrorState error={suggest.error} onRetry={suggest.reload} />;
  if (!s || !d) return <Spinner />;
  const on = d.levels.filter((l) => l.on);
  const subjects = d.subjects.filter((x) => x.on && taken(x, on));
  const higher = HIGHER_SECTIONS.includes(d.sections[0]);
  const classes = higher ? 0 : on.reduce((n, l) => n + Math.max(1, l.streams?.length ?? 0), 0);
  const steps = [
    { title: higher ? 'Your institution' : 'Your school', hint: 'Logo, colour and motto. Skip it if you are in a hurry.', icon: <Image /> },
    { title: higher ? t.Level : t.Classes, hint: higher ? `Tick every ${t.level} you have.` : `Untick what you do not have, and add your streams.`, icon: <ChalkboardTeacher /> },
    { title: `${t.Subjects} and ${t.divisions}`, hint: `Each ${t.subject} sits in a ${t.division}. Remove, move or add as you like.`, icon: <TreeStructure /> },
    { title: `${t.Period} dates`, hint: s.year === 2027 && !higher ? 'These are the Ministry of Education dates for 2027.' : `Check them against your own calendar.`, icon: <CalendarBlank /> },
  ];
  const examples = higher ? [['We also have Year 5', 'We are a private university'], [`Add Data Science under ${d.departments[0]?.name ?? 'Computing'}`, `Create a ${t.division} of Law with Contract Law and Criminal Law`]][step === 2 ? 1 : 0] : [
    ['Two streams in every class, East and West', `We start from Grade 4`, 'Grade 7 has Red and Blue'],
    [`Add French under ${d.departments[0]?.name ?? 'Languages'}`, `Create a Music ${t.division} with Piano and Choir`, "We don't teach German"],
  ][step === 2 ? 1 : 0];

  return (
    <div className="mx-auto max-w-3xl pb-28">
      <div ref={top} className="scroll-mt-24" />
      <PageHeader title={step === 4 ? 'Does this look right?' : steps[step].title} description={step === 4 ? 'You can change any of it later.' : steps[step].hint} />
      <ol className="mb-5 grid grid-cols-5 gap-1.5" aria-label="Steps">
        {[...steps.map((x) => x.title), 'Check'].map((label, i) => (
          <li key={i}>
            <button type="button" onClick={() => go(i)} aria-current={i === step ? 'step' : undefined} className="group w-full text-left">
              <span className={clsx('block h-1.5 rounded-full transition-colors duration-500', i <= step ? 'bg-brand' : 'bg-navy/10 group-hover:bg-navy/20')} />
              <span className={clsx('caption-5 mt-1.5 hidden truncate sm:block', i === step ? 'font-semibold text-brand' : 'text-ink-soft')}>{label}</span>
            </button>
          </li>
        ))}
      </ol>

      {err instanceof Error && <div className="mb-4"><Alert tone="bad">{err.message}</Alert></div>}
      {(step === 1 || step === 2) && <div className="mb-5"><SayBox compact examples={examples} understand={understand} onApply={fromWords} /></div>}

      <div key={step} className="animate-fade">
        {step === 0 && <LookStep website={s.profile.website} onFound={fromWords} />}
        {step === 1 && <ClassesStep d={d} setD={setD} choices={s.choices} canMix={s.canMix && can('institution.manage')} higher={higher} onSections={reshape} />}
        {step === 2 && <SubjectsStep d={d} setD={setD} kind={kind} />}
        {step === 3 && (
          <Card>
            <div className="space-y-4 p-5">
              <Field label="School year" className="max-w-[10rem]" error={fieldError(err, 'yearName')}><Input value={d.yearName} onChange={(e) => setD({ ...d, yearName: e.target.value })} /></Field>
              {d.periods.map((p, i) => {
                const put = (x: Partial<Period>) => setD({ ...d, periods: d.periods.map((y, j) => (j === i ? { ...y, ...x } : y)) });
                return (
                  <div key={i} className="grid grid-cols-2 gap-2 border-t border-surface-line pt-4 sm:grid-cols-3 sm:gap-3">
                    <Input className="col-span-2 sm:col-span-1" aria-label={`${t.Period} name`} value={p.name} onChange={(e) => put({ name: e.target.value })} />
                    <Input aria-label={`${p.name} starts`} type="date" value={p.startsOn} onChange={(e) => put({ startsOn: e.target.value })} />
                    <Input aria-label={`${p.name} ends`} type="date" value={p.endsOn} onChange={(e) => put({ endsOn: e.target.value })} />
                  </div>
                );
              })}
              {fieldError(err, 'periods') && <p className="text-xs text-bad">{fieldError(err, 'periods')}</p>}
            </div>
          </Card>
        )}
        {step === 4 && (
          <Card>
            <ul className="divide-y divide-surface-line">
              <Line label={higher ? t.Level : t.Classes} onEdit={() => go(1)} value={higher ? on.map((l) => l.name).join(', ') : `${plural(classes, t.klass, t.classes)}: ${shortLevels(on.map((l) => l.name))}${on.some((l) => l.streams?.length) ? ', with streams' : ''}`} />
              <Line label={t.Subjects} onEdit={() => go(2)} value={`${subjects.length}: ${subjects.slice(0, 6).map((x) => x.name).join(', ')}${subjects.length > 6 ? ` and ${subjects.length - 6} more` : ''}`} />
              <Line label={t.Divisions} onEdit={() => go(2)} value={d.departments.map((x) => x.name).join(', ') || 'None yet'} />
              <Line label={`${t.Period} dates`} onEdit={() => go(3)} value={d.periods.map((p) => `${p.name}, ${fmtDate(p.startsOn)} to ${fmtDate(p.endsOn)}`).join('. ')} />
            </ul>
          </Card>
        )}
      </div>

      <div className="fixed inset-x-0 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20 border-t border-surface-line bg-white/95 px-4 py-3 backdrop-blur lg:bottom-0 lg:left-[264px]">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          {step > 0 ? <Button variant="secondary" size="lg" onClick={() => go(step - 1)}>Back</Button> : <span />}
          {step < 4 ? (
            <Button size="lg" onClick={() => go(step + 1)} disabled={step === 1 && !on.length}>{step === 0 ? 'Next' : 'Looks right'} <ArrowRight className="h-4 w-4" /></Button>
          ) : (
            <Button size="lg" loading={busy} onClick={save}><Check weight="bold" className="h-4 w-4" /> Create my {higher ? 'institution' : 'school'}</Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Line({ label, value, onEdit }: { label: string; value: string; onEdit: () => void }) {
  return (
    <li className="flex items-start gap-3 px-5 py-4">
      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-growth" />
      <div className="min-w-0 flex-1"><p className="caption-4 text-ink-soft">{label}</p><p className="body-5 mt-0.5">{value}</p></div>
      <Button size="sm" variant="ghost" onClick={onEdit}>Change</Button>
    </li>
  );
}

/** Often added on top of the official list, so the drop-down always has something to pick. */
const alsoTaught = (type?: string | null) =>
  type === 'tvet' || type === 'college' || type === 'university'
    ? ['Communication Skills', 'Digital Literacy', 'Entrepreneurship', 'Industrial Attachment', 'Life Skills', 'Occupational Safety', 'Research Methods']
    : ['Arabic', 'Chess', 'Chinese', 'Coding & Robotics', 'Computer Lessons', 'French', 'German', 'Kenyan Sign Language', 'Library Lesson', 'Life Skills', 'Music', 'Pastoral Programme', 'Swimming'];

const COLOURS = ['#2563eb', '#0f766e', '#15803d', '#7c3aed', '#be123c', '#b45309', '#0369a1', '#334155'];
function LookStep({ website, onFound }: { website: string | null; onFound: (c: Change[]) => Promise<void> }) {
  const { me, refresh, can } = useAuth();
  const toast = useToast();
  const i = me!.institution!;
  const [motto, setMotto] = useState(i.motto ?? '');
  const [filled, setFilled] = useState(false);
  useEffect(() => setMotto(i.motto ?? ''), [i.motto]);
  if (!can('institution.manage')) return <Card><p className="body-6 p-5 text-ink-soft">A school leader can add the logo and motto in Settings.</p></Card>;
  const patch = (x: object) => api.patch('/institution', x).then(refresh).catch((e) => toast((e as Error).message, 'bad'));
  return (
    <div className="space-y-4">
      {!filled && (
        <Card title="Have a website?" subtitle="We read it once and show you what we found. Nothing is used until you tick it.">
          <div className="p-5"><WebsiteFill initialUrl={website ?? undefined} onApplied={(a) => {
            void refresh();
            // Sections and subjects ticked from the site go straight into the next steps.
            const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
            const sections = list(a.sections);
            const changes: Change[] = [...(sections.length ? [{ op: 'sections' as const, value: sections }] : []), ...list(a.subjects).map((name) => ({ op: 'subject.add' as const, name }))];
            if (changes.length) void onFound(changes);
          }} onSkip={() => setFilled(true)} /></div>
        </Card>
      )}
      <Card>
        <div className="space-y-6 p-5">
          <LogoUpload value={i.logoUrl} name={i.name} onChange={() => void refresh()} />
          <fieldset>
            <legend className="label">School colour</legend>
            <div className="flex flex-wrap items-center gap-2">
              {[...new Set([...COLOURS, i.primaryColor])].map((c) => (
                <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={c === i.primaryColor} onClick={() => patch({ primaryColor: c })} style={{ background: c }} className={clsx('flex h-10 w-10 items-center justify-center rounded-full text-white transition', c === i.primaryColor && 'ring-2 ring-ink ring-offset-2')}>{c === i.primaryColor && <Check weight="bold" className="h-4 w-4" />}</button>
              ))}
              <label className="caption-4 relative inline-flex h-10 cursor-pointer items-center rounded-full border border-surface-line px-4 text-ink-soft hover:border-brand/40">Other<input type="color" defaultValue={i.primaryColor} onBlur={(e) => e.target.value !== i.primaryColor && patch({ primaryColor: e.target.value })} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Choose another colour" /></label>
            </div>
          </fieldset>
          <Field label="Motto"><Input value={motto} maxLength={160} placeholder="e.g. Light for every learner" onChange={(e) => setMotto(e.target.value)} onBlur={() => motto.trim() !== (i.motto ?? '') && patch({ motto: motto.trim() })} /></Field>
        </div>
      </Card>
    </div>
  );
}

function ClassesStep({ d, setD, choices, canMix, higher, onSections }: { d: Draft; setD: (d: Draft) => void; choices: Choice[]; canMix: boolean; higher: boolean; onSections: (s: string[]) => Promise<void> }) {
  const t = useTerms();
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState(d.sections);
  const [busy, setBusy] = useState(false);
  const put = (name: string, x: Partial<Level>) => setD({ ...d, levels: d.levels.map((l) => (l.name === name ? { ...l, ...x } : l)) });
  const open = d.levels.filter((l) => l.on);
  const shared = open.length && open.every((l) => (l.streams ?? []).join() === (open[0].streams ?? []).join()) ? (open[0].streams ?? []) : null;
  const all = (streams: string[]) => setD({ ...d, levels: d.levels.map((l) => (l.on ? { ...l, streams } : l)) });
  return (
    <div className="space-y-4">
      {!higher && (
        <Card title="Streams in every class" subtitle="Leave it empty if each grade is one class.">
          <div className="p-5"><Streams value={shared ?? []} onChange={all} note={shared ? undefined : 'Classes have different streams. Adding here changes all of them.'} /></div>
        </Card>
      )}
      {d.sections.map((section) => {
        const levels = d.levels.filter((l) => l.section === section);
        const c = choices.find((x) => x.key === section);
        return (
          <Card key={section} title={c?.label ?? section} subtitle={c?.hint}>
            <ul className="divide-y divide-surface-line">
              {levels.map((l) => (
                <li key={l.name} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-2.5">
                  <label className="flex min-h-[2.5rem] min-w-[8rem] cursor-pointer items-center gap-3">
                    <input type="checkbox" className="h-5 w-5 accent-[rgb(var(--brand))]" checked={l.on} onChange={(e) => put(l.name, { on: e.target.checked })} />
                    <span className={clsx('body-5', !l.on && 'text-ink-faint')}>{l.name}</span>
                  </label>
                  {l.on && !higher && <Streams small value={l.streams ?? []} onChange={(streams) => put(l.name, { streams })} level={l.name} />}
                </li>
              ))}
            </ul>
          </Card>
        );
      })}
      {canMix && !higher && <Button variant="secondary" onClick={() => { setPicked(d.sections); setEditing(true); }}><Plus weight="bold" className="h-4 w-4" /> Add or remove a section</Button>}
      <Modal open={editing} onClose={() => setEditing(false)} title="What does your school have?">
        <SectionPicker choices={choices} value={picked} onChange={setPicked} />
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
          <Button loading={busy} disabled={!picked.length} onClick={async () => { setBusy(true); try { await onSections(picked); setEditing(false); } finally { setBusy(false); } }}>Use these</Button>
        </div>
      </Modal>
      {!open.length && <p className="text-sm text-bad">Tick at least one {t.level}.</p>}
    </div>
  );
}

function Streams({ value, onChange, small, level, note }: { value: string[]; onChange: (v: string[]) => void; small?: boolean; level?: string; note?: string }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const add = () => {
    const next = text.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
    if (next.length) onChange([...new Set([...value, ...next])].slice(0, 26));
    setText('');
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {value.map((s) => <Tag key={s} label={s} onRemove={() => onChange(value.filter((x) => x !== s))}>{s}</Tag>)}
      {small && !open ? (
        <button type="button" onClick={() => setOpen(true)} aria-label={`Add a stream to ${level}`} className="caption-4 inline-flex min-h-[2rem] items-center gap-1 rounded-full px-2 text-brand hover:bg-brand-soft"><Plus weight="bold" className="h-3 w-3" /> Stream</button>
      ) : (
        <span className="flex items-center gap-1.5">
          <input className={clsx('input', small ? 'h-9 w-28' : 'w-44')} autoFocus={small} aria-label={level ? `New stream for ${level}` : 'New stream'} placeholder="e.g. East" maxLength={30} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } }} onBlur={() => { add(); if (small) setOpen(false); }} />
          {!small && <Button type="button" variant="secondary" onClick={add}>Add</Button>}
        </span>
      )}
      {!small && !value.length && !text && (
        <span className="flex gap-1.5">{[['East', 'West'], ['A', 'B'], ['Red', 'Blue']].map((x) => <button key={x[0]} type="button" onClick={() => onChange(x)} className="caption-4 min-h-[2.25rem] rounded-full border border-surface-line px-3 text-ink-soft hover:border-brand/40 hover:text-brand">{x.join(', ')}</button>)}</span>
      )}
      {note && <span className="caption-5 w-full text-ink-soft">{note}</span>}
    </div>
  );
}

function SubjectsStep({ d, setD, kind }: { d: Draft; setD: (d: Draft) => void; kind: string }) {
  const t = useTerms();
  const [adding, setAdding] = useState<string | null>(null);
  const [newDept, setNewDept] = useState(false);
  const on = d.levels.filter((l) => l.on);
  const used = d.subjects.filter((s) => s.on && taken(s, on));
  const { me } = useAuth();
  const spare = [...d.subjects.filter((s) => !s.on || !taken(s, on)).map((s) => s.name).sort(), ...alsoTaught(me?.institution?.type).filter((n) => !d.subjects.some((s) => s.name === n))];
  const put = (changes: Change[]) => setD(applyToDraft(d, changes, kind));
  const homeless = used.filter((s) => !s.department || !d.departments.some((x) => x.name === s.department));
  const group = (name: string | null, list: Subject[], remove?: () => void) => (
    <section key={name ?? '-'} className="card p-4">
      <header className="flex items-center gap-3">
        {name ? <DepartmentIcon name={name} size={36} /> : null}
        <h2 className="body-4 min-w-0 flex-1 font-semibold">{name ?? `Not in a ${t.division} yet`}</h2>
        {remove && <button type="button" onClick={remove} aria-label={`Remove ${name}`} className="flex h-10 w-10 items-center justify-center rounded-xl text-ink-faint transition hover:bg-bad/10 hover:text-bad"><Trash className="h-4 w-4" /></button>}
      </header>
      <div className="mt-3 flex flex-wrap gap-2">
        {list.map((s) => (
          <Tag key={s.name} label={s.name} onRemove={() => put([{ op: 'subject.remove', name: s.name }])}>
            <MoveMenu subject={s.name} now={name} options={d.departments.map((x) => x.name)} onMove={(to) => setD({ ...d, subjects: d.subjects.map((x) => (x.name === s.name ? { ...x, department: to } : x)) })} />
          </Tag>
        ))}
        {!list.length && <span className="caption-5 text-ink-faint">No {t.subjects} yet. An office can stay empty.</span>}
      </div>
      {name && (
        <div className="mt-3">
          {adding === name ? (
            <PickOrWrite autoFocus label={`Add a ${t.subject} to ${name}`} placeholder="Choose, or write a new one" options={[...spare, ...homeless.map((x) => x.name)]} onPick={(v) => put([{ op: 'subject.add', name: v, department: name }])} onClose={() => setAdding(null)} />
          ) : (
            <button type="button" onClick={() => setAdding(name)} className="caption-4 inline-flex min-h-[2.25rem] items-center gap-1 text-brand"><Plus weight="bold" className="h-3.5 w-3.5" /> Add a {t.subject}</button>
          )}
        </div>
      )}
    </section>
  );
  return (
    <div className="space-y-3">
      {homeless.length > 0 && group(null, homeless)}
      <div className="grid gap-3 sm:grid-cols-2">
        {d.departments.map((x) => group(x.name, used.filter((s) => s.department === x.name), () => put([{ op: 'department.remove', name: x.name }])))}
      </div>
      {newDept ? (
        <Card><div className="p-4"><PickOrWrite autoFocus label={`New ${t.division}`} placeholder={`Name of the ${t.division}`} options={['Languages', 'Mathematics', 'Sciences', 'Humanities', 'Creative Arts & Sports', 'Technical & Applied Sciences', 'Guidance & Counselling', 'Boarding', 'Examinations', 'ICT', 'Games & Sports', 'Administration'].filter((x) => !d.departments.some((y) => y.name === x))} onPick={(v) => { put([{ op: 'department.add', name: v }]); setNewDept(false); }} onClose={() => setNewDept(false)} /></div></Card>
      ) : (
        <Button variant="secondary" onClick={() => setNewDept(true)}><Plus weight="bold" className="h-4 w-4" /> New {t.division}</Button>
      )}
    </div>
  );
}

/** The subject's name doubles as a quiet dropdown that moves it to another department. */
function MoveMenu({ subject, now, options, onMove }: { subject: string; now: string | null; options: string[]; onMove: (to: string) => void }) {
  return (
    <span className="relative">
      {subject}
      <select aria-label={`Move ${subject}`} title="Tap to move" value={now ?? ''} onChange={(e) => onMove(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0">
        {!now && <option value="">Choose</option>}
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </span>
  );
}

// ───── What is left to do after the school exists
export function SetupChecklist() {
  const { data, error, reload } = useApi<any>('/setup/checklist');
  const { me } = useAuth();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const done = data.steps.filter((s: any) => s.done).length;
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title={data.complete ? 'All set' : 'What to do next'} description={me?.institution?.name} />
      <Card>
        <div className="border-b border-surface-line px-5 py-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">{done} of {data.steps.length} done</span>
            {data.complete && <Badge tone="ok">Ready</Badge>}
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-navy/5"><div className="h-full rounded-full bg-brand transition-all" style={{ width: `${(100 * done) / data.steps.length}%` }} /></div>
        </div>
        <ol className="divide-y divide-surface-line">
          {data.steps.map((s: any, i: number) => {
            const next = !s.done && data.steps.slice(0, i).every((p: any) => p.done);
            return (
              <li key={s.key}>
                <Link to={s.href} className={clsx('flex min-h-[3.5rem] items-center gap-3 px-5 py-3 hover:bg-surface-sunken', next && 'bg-brand-soft')}>
                  {s.done ? <CheckCircle2 className="h-5 w-5 text-ok" /> : <Circle className={clsx('h-5 w-5', next ? 'text-brand' : 'text-slate-300')} />}
                  <span className={clsx('flex-1 text-sm', s.done ? 'text-ink-soft' : 'font-medium')}>{say(s.label)}</span>
                  {next && <span className="flex items-center gap-1 text-xs font-medium text-brand">Start <ArrowRight className="h-3.5 w-3.5" /></span>}
                </Link>
              </li>
            );
          })}
        </ol>
      </Card>
      <div className="mt-4 text-center"><Link to="/app"><Button size="lg" variant={data.complete ? 'primary' : 'secondary'}>Go to Home <ArrowRight className="h-4 w-4" /></Button></Link></div>
    </div>
  );
}

// ───── Changing the structure later
const STAGE_LABEL: Record<string, string> = {
  pre_primary: 'Pre-primary', lower_primary: 'Lower primary', upper_primary: 'Upper primary', junior: 'Junior school', senior: 'Senior school', secondary: 'Secondary', tertiary: 'Higher education',
};

export function AcademicStructure() {
  const acad = useApi<any>('/academics');
  if (acad.error) return <ErrorState error={acad.error} onRetry={acad.reload} />;
  if (!acad.data) return <Spinner />;
  return acad.data.levels.length ? <StructureView data={acad.data} reload={acad.reload} /> : <SetupWizard onDone={acad.reload} />;
}

function StructureView({ data, reload }: { data: any; reload: () => void }) {
  const t = useTerms();
  const { me, can, refresh } = useAuth();
  const toast = useToast();
  const suggest = useApi<Suggest>('/academics/suggest');
  const [adding, setAdding] = useState<null | 'level'>(null);
  const [sections, setSections] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const again = useCallback(() => { reload(); suggest.reload(); }, [reload, suggest]);
  const tell = async (run: () => Promise<unknown>, done: string) => {
    try {
      await run();
      toast(done);
      again();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  const groups = useMemo(() => {
    const by = new Map<string, any[]>(data.departments.map((x: any) => [x.id, []]));
    const none: any[] = [];
    data.subjects.forEach((s: any) => (by.get(s.departmentId) ?? none).push(s));
    return { by, none };
  }, [data]);
  const spare = [...new Set([...(suggest.data?.subjects ?? []).map((s) => s.name), ...alsoTaught(me?.institution?.type)])].filter((n) => !data.subjects.some((x: any) => x.name === n));
  const applyWords = async (changes: Change[]) => {
    const gone = changes.filter((c) => c.op === 'subject.remove' || c.op === 'department.remove') as { op: string; name: string }[];
    const rest = changes.filter((c) => !gone.includes(c as any));
    if (rest.length) await api.post('/academics/changes', { changes: rest });
    for (const g of gone) {
      const row = (g.op === 'subject.remove' ? data.subjects : data.departments).find((x: any) => x.name === g.name);
      if (row) await api.del(g.op === 'subject.remove' ? `/academics/subjects/${row.id}` : `/departments/${row.id}`);
    }
    toast('Done');
    await refresh();
    again();
  };
  const has = suggest.data?.sections ?? [];
  return (
    <div>
      <PageHeader title="School structure" description={`${t.Classes}, ${t.subjects}, ${t.divisions} and ${t.period} dates.`} actions={suggest.data?.canMix && can('institution.manage') && <Button variant="secondary" onClick={() => setSections(true)}><PencilSimple className="h-4 w-4" /> What the school has</Button>} />
      <div className="mb-5"><SayBox compact examples={['Add French under Languages', 'Grade 4 has Blue and Green', `Create a Music ${t.division} with Piano and Choir`]} understand={async (text) => (await api.post<{ changes: Change[] }>('/academics/understand', { text })).changes} onApply={applyWords} /></div>
      <div className="grid items-start gap-4 lg:grid-cols-[1fr_20rem]">
        <Card title={`${t.Subjects} by ${t.division}`} subtitle={plural(data.subjects.length, t.subject, t.subjects)}>
          <div className="divide-y divide-surface-line">
            {[...data.departments.map((x: any) => ({ ...x, list: groups.by.get(x.id)! })), ...(groups.none.length ? [{ id: null, name: `Not in a ${t.division} yet`, list: groups.none }] : [])].map((g) => (
              <section key={g.id ?? '-'} className="px-5 py-4">
                <h3 className="body-5 flex items-center justify-between gap-2 font-semibold">{g.name}{g.id && <AddTo label={`Add a ${t.subject} to ${g.name}`} options={spare} onPick={(v) => tell(() => api.post('/academics/changes', { changes: [{ op: 'subject.add', name: v, department: g.name }] }), `${v} added`)} />}</h3>
                <div className="mt-2 flex flex-wrap gap-2">
                  {g.list.map((s: any) => <button key={s.id} type="button" onClick={() => setEditing(s)} className="min-h-[2rem] rounded-full bg-surface-sunken px-3 text-sm transition hover:bg-brand-soft hover:text-brand">{s.name}{s.code && <span className="ml-1 text-xs text-ink-faint">{s.code}</span>}</button>)}
                  {!g.list.length && <span className="caption-5 text-ink-faint">No {t.subjects}</span>}
                </div>
              </section>
            ))}
            {!data.departments.length && !data.subjects.length && <EmptyState title={`No ${t.subjects} yet`} />}
          </div>
        </Card>
        <div className="space-y-4">
          <Card title={`${t.Period} dates`} subtitle={data.years.map((y: any) => y.name).join(', ')}>
            <ul className="divide-y divide-surface-line">
              {data.periods.map((p: any) => (
                <li key={p.id} className="flex items-center justify-between px-5 py-3 text-sm">
                  <span><span className="font-medium">{p.name}</span><span className="block text-xs text-ink-soft">{fmtDate(p.startsOn)} – {fmtDate(p.endsOn, { day: 'numeric', month: 'short', year: 'numeric' })}</span></span>
                  {p.isCurrent ? <Badge tone="ok">Now</Badge> : <Button size="sm" variant="ghost" onClick={() => tell(() => api.post(`/academics/periods/${p.id}/current`), `${p.name} is now the current ${t.period}`)}>Set as now</Button>}
                </li>
              ))}
            </ul>
          </Card>
          <Card title={t.Level === 'Grade' ? 'Grades' : 'Levels'} action={<Button size="sm" variant="ghost" onClick={() => setAdding('level')}><Plus weight="bold" className="h-3.5 w-3.5" /> Add</Button>}>
            <ul className="divide-y divide-surface-line">
              {data.levels.map((l: any) => (
                <li key={l.id} className="flex min-h-[2.75rem] items-center justify-between gap-2 px-5 text-sm">
                  <span className="font-medium">{l.name}</span>
                  {l.classes ? <span className="text-xs text-ink-soft">{plural(l.classes, t.klass, t.classes)}</span> : <button type="button" aria-label={`Remove ${l.name}`} onClick={() => tell(() => api.del(`/academics/levels/${l.id}`), `${l.name} removed`)} className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-faint hover:bg-bad/10 hover:text-bad"><X className="h-4 w-4" /></button>}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
      {editing && <EditSubject s={editing} departments={data.departments} onClose={() => setEditing(null)} onDone={() => { setEditing(null); again(); }} />}
      {adding && <AddLevel onClose={() => setAdding(null)} onDone={() => { setAdding(null); again(); }} />}
      {sections && suggest.data && <SectionsModal s={suggest.data} have={has} busyLevels={data.levels} onClose={() => setSections(false)} onDone={async () => { setSections(false); await refresh(); again(); }} />}
    </div>
  );
}

function AddTo({ options, label, onPick }: { options: string[]; label: string; onPick: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" aria-label={label} onClick={() => setOpen(true)} className="flex h-9 w-9 items-center justify-center rounded-lg text-brand hover:bg-brand-soft"><Plus weight="bold" className="h-4 w-4" /></button>;
  return <span className="w-56 max-w-[60vw] font-normal"><PickOrWrite autoFocus label={label} placeholder="Choose or write" options={options} onPick={(v) => { setOpen(false); onPick(v); }} onClose={() => setOpen(false)} /></span>;
}

/** Tick a new section and see what it brings before it is added. */
function SectionsModal({ s, have, onClose, onDone }: { s: Suggest; have: string[]; busyLevels: any[]; onClose: () => void; onDone: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const [picked, setPicked] = useState(have);
  const [kind, setKind] = useState(s.profile);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [plan, setPlan] = useState<Suggest | null>(null);
  const added = picked.filter((x) => !have.includes(x));
  const key = added.join();
  useEffect(() => {
    if (!key) return setPlan(null);
    let stop = false;
    api.get<Suggest>(`/academics/suggest?sections=${key}`).then((p) => !stop && setPlan(p)).catch(() => {});
    return () => { stop = true; };
  }, [key]);
  const higher = HIGHER_SECTIONS.includes(picked[0]);
  const levels = plan?.levels.filter((l) => l.on) ?? [];
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.put('/academics/profile', { sections: picked, dayBoarding: kind.dayBoarding, ownership: kind.ownership, learnerMix: kind.learnerMix, divisionWord: kind.divisionWord });
      if (added.length) await api.post('/academics/changes', { changes: [{ op: 'levels', value: levels.map((l) => l.name) }, ...plan!.subjects.filter((x) => x.on).map((x) => ({ op: 'subject.add', name: x.name }))].slice(0, 60) });
      toast('Saved');
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const opts = (...v: [string, string][]) => v.map(([value, label]) => ({ value, label }));
  return (
    <Modal open onClose={onClose} title="What the school has">
      <div className="space-y-5">
        {err && <Alert tone="bad">{err}</Alert>}
        <SectionPicker choices={s.choices} value={picked} onChange={setPicked} />
        {levels.length > 0 && <Alert tone="ok">This adds {shortLevels(levels.map((l) => l.name))} and their {t.subjects}. Nothing you have now changes.</Alert>}
        {!higher && <Chips label="Day or boarding?" value={kind.dayBoarding} options={opts(['day', 'Day'], ['boarding', 'Boarding'], ['both', 'Both'])} onChange={(v) => setKind({ ...kind, dayBoarding: v })} />}
        <Chips label="Who runs it?" value={kind.ownership} options={opts(['public', 'Public'], ['private', 'Private'], ['faith', 'Faith-based'], ['community', 'Community'])} onChange={(v) => setKind({ ...kind, ownership: v })} />
        {higher ? (
          <Chips label="Academic groups are called" value={kind.divisionWord} options={opts(['school', 'Schools'], ['faculty', 'Faculties'], ['department', 'Departments'])} onChange={(v) => setKind({ ...kind, divisionWord: v })} />
        ) : (
          <Chips label="Who learns there?" value={kind.learnerMix} options={opts(['mixed', 'Boys and girls'], ['girls', 'Girls'], ['boys', 'Boys'])} onChange={(v) => setKind({ ...kind, learnerMix: v })} />
        )}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!picked.length || (added.length > 0 && !plan)} onClick={save}>Save</Button></div>
      </div>
    </Modal>
  );
}

function EditSubject({ s, departments, onClose, onDone }: { s: any; departments: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const [f, setF] = useState({ name: s.name, code: s.code ?? '', departmentId: s.departmentId ?? '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (what: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(what);
    setErr(null);
    try {
      await fn();
      toast(done);
      onDone();
    } catch (e) {
      setErr(e);
      setBusy(null);
    }
  };
  return (
    <Modal open onClose={onClose} title={s.name}>
      <div className="space-y-4">
        {err instanceof Error && !fieldError(err, 'name') && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Name" error={fieldError(err, 'name')}><Input value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t.Division}><Select value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><option value="">None yet</option>{departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
          <Field label="Code (optional)"><Input value={f.code} maxLength={12} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        </div>
        <p className="caption-5 text-ink-soft">Taken in: {s.stages.map((x: string) => STAGE_LABEL[x]).join(', ')}</p>
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" className="!text-bad" loading={busy === 'remove'} onClick={() => run('remove', () => api.del(`/academics/subjects/${s.id}`), `${s.name} removed`)}><Trash className="h-4 w-4" /> Remove</Button>
          <Button loading={busy === 'save'} onClick={() => run('save', () => api.patch(`/academics/subjects/${s.id}`, { name: f.name, code: f.code || null, departmentId: f.departmentId || null }), 'Saved')}>Save</Button>
        </div>
      </div>
    </Modal>
  );
}

function AddLevel({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { me } = useAuth();
  const top = HIGHER_SECTIONS.includes(me?.institution?.type ?? '');
  const [name, setName] = useState('');
  const [stage, setStage] = useState(top ? 'tertiary' : 'upper_primary');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/academics/levels', { name, stage });
      toast(`${name} added`);
      onDone();
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  };
  const row: ReactNode = !top && (
    <Field label="Part of the school"><Select value={stage} onChange={(e) => setStage(e.target.value)}>{Object.entries(STAGE_LABEL).filter(([k]) => k !== 'tertiary').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
  );
  return (
    <Modal open onClose={onClose} title="Add a level">
      <div className="space-y-4">
        {err instanceof Error && !fieldError(err, 'name') && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Name" error={fieldError(err, 'name')}><Input value={name} autoFocus onChange={(e) => setName(e.target.value)} placeholder={top ? 'e.g. Year 5' : 'e.g. Playgroup'} /></Field>
        {row}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!name.trim()} onClick={submit}>Add</Button></div>
      </div>
    </Modal>
  );
}
