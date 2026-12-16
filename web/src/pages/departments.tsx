import { say } from '../lib/say';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChatsCircle, Crown, MagnifyingGlass, PencilSimple, Plus, Trophy, Trash, UsersThree } from '@phosphor-icons/react';
import { ArrowLeft, ChevronDown, ChevronRight } from '../components/icons';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Spinner, useToast } from '../components/ui';
import { BAR, Change, DepartmentIcon, LevelChip, ScoreBar, type Scale, type Score } from '../components/score';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate } from '../lib/format';

/**
 * Departments. Everyone on the staff sees who is in each one and what it teaches. Leaders compare
 * how departments are doing; a head of department gets the full picture of their own.
 */
type Role = 'head' | 'assistant' | 'member';
interface Person { staffId: string; userId: string | null; name: string; title: string; role: Role; teaches: string | null; photoUrl: string | null }
interface Row {
  id: string; name: string; about: string | null; score: Score | null; missing: number | null; myRole: Role | null; people: number;
  subjects: { id: string; name: string }[]; head: Person | null; faces: { name: string; photoUrl: string | null }[];
}
interface Overview { available: boolean; canManage: boolean; comparesAll: boolean; since: string | null; period: { name: string } | null; scale: Scale | null; noDepartment: { id: string; name: string }[]; departments: Row[] }

const ROLE: Record<Role, string> = { head: 'Head', assistant: 'Assistant head', member: 'Member' };
const marks = (n: number) => `${n} ${n === 1 ? 'mark' : 'marks'} missing`;

export function NotReady({ what }: { what: string }) {
  return <EmptyState title={`${what} is almost ready`} description="The school’s database needs one small update first. Nothing is wrong, and nothing is lost." />;
}

export function DepartmentsPage() {
  const { data, error, reload } = useApi<Overview>('/departments', { live: true });
  const { can } = useAuth();
  const [making, setMaking] = useState(false);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (!data.available) return <NotReady what={say('Departments')} />;
  const ranked = data.departments.filter((d) => d.score?.avgPoints != null).sort((a, b) => b.score!.avgPoints! - a.score!.avgPoints!);
  const max = data.scale?.max ?? 4;
  return (
    <div>
      <PageHeader
        title={say('Departments')}
        description={say('Who is in each department, what they teach and how it is going.')}
        actions={
          <>
            <Link to="/app/recognition"><Button variant="secondary"><Trophy className="h-4 w-4" /> Recognition</Button></Link>
            {data.canManage && <Button onClick={() => setMaking(true)}><Plus className="h-4 w-4" weight="bold" />{say(' New department')}</Button>}
          </>
        }
      />
      {data.noDepartment.length > 0 && (
        <div className="mb-4">
          <Alert tone="warn" title={`${data.noDepartment.length} ${say(data.noDepartment.length === 1 ? 'learning area has no department yet' : 'learning areas have no department yet')}`}>
            {data.noDepartment.slice(0, 6).map((s) => s.name).join(', ')}{data.noDepartment.length > 6 && ` and ${data.noDepartment.length - 6} more`}{say('. Open a department and tap Edit to add them.')}
          </Alert>
        </div>
      )}

      {data.comparesAll && ranked.length > 1 && (
        <Card className="mb-5" title={say('How departments are doing')} subtitle={[data.period?.name, data.since && `change ${data.since}`].filter(Boolean).join(' · ')}>
          <ul className="divide-y divide-surface-line">
            {ranked.map((d) => (
              <li key={d.id}>
                <Link to={`/app/departments/${d.id}`} className="grid min-h-[3.5rem] grid-cols-[1fr_auto_auto] items-center gap-x-3 gap-y-1.5 px-5 py-3 transition duration-300 ease-out hover:bg-surface-sunken sm:grid-cols-[12rem_1fr_5rem_auto]">
                  <span className="body-5 truncate font-semibold">{d.name}</span>
                  <ScoreBar score={d.score} max={max} className="order-last col-span-3 sm:order-none sm:col-span-1" />
                  <span className="flex items-center justify-end gap-2"><Change change={d.score!.change} max={max} /><b className="body-5 tabular-nums" title={`Average ${d.score!.avgPoints?.toFixed(2)} out of ${max}`}>{d.score!.avgPoints?.toFixed(2)}</b></span>
                  <LevelChip score={d.score} />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {data.departments.map((d) => (
          <Link key={d.id} to={`/app/departments/${d.id}`} className={clsx('card group flex flex-col p-5 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop', d.myRole && d.myRole !== 'member' && 'ring-2 ring-brand/30')}>
            <span className="flex items-start gap-3">
              <DepartmentIcon name={d.name} />
              <span className="min-w-0 flex-1">
                <span className="title-4 block font-semibold leading-snug">{d.name}</span>
                <span className="caption-5 mt-0.5 block text-ink-soft">{d.head ? `Head: ${d.head.name}` : 'No head yet'}</span>
              </span>
              {d.myRole && <Badge tone={d.myRole === 'member' ? 'neutral' : 'brand'}>{d.myRole === 'member' ? 'You are in this' : 'You lead this'}</Badge>}
            </span>
            <span className="caption-5 mt-4 line-clamp-2 min-h-[2.2em] text-ink-soft">{d.subjects.length ? d.subjects.map((s) => s.name).join(', ') : say('No learning areas')}</span>
            <span className="mt-4 flex items-center justify-between gap-3 border-t border-surface-line pt-3">
              <span className="flex items-center">
                {d.faces.map((f, i) => <Avatar key={i} name={f.name} src={f.photoUrl} size={28} className={clsx('border-2 border-white', i && '-ml-2')} />)}
                <span className="caption-5 ml-2 text-ink-soft">{d.people} {d.people === 1 ? 'person' : 'people'}</span>
              </span>
              {d.score?.band ? <span className="flex items-center gap-2"><Change change={d.score.change} max={max} /><LevelChip score={d.score} /></span> : <ChevronRight className="h-4 w-4 text-ink-faint transition group-hover:translate-x-0.5" />}
            </span>
            {!!d.missing && <span className="caption-4 mt-2 text-amber-700">{marks(d.missing)}</span>}
          </Link>
        ))}
      </div>
      {!data.departments.length && <EmptyState icon={<UsersThree />} title={say('No departments yet')} description={can('academics.manage') ? 'Make the first one. It takes a minute.' : 'Your school leaders will set them up.'} />}
      {making && <EditDepartment onClose={() => setMaking(false)} onSaved={() => { setMaking(false); reload(); }} />}
    </div>
  );
}

interface Detail {
  id: string; name: string; about: string | null; people: Person[]; subjects: { id: string; name: string }[]; myRole: Role | null; canManage: boolean;
  results: null | {
    period: { name: string }; since: string | null; scale: Scale; score: Score; line: { date: string; value: number; school: number }[]; learners: number;
    missing: { total: number; list: { assessmentId: string; title: string; assessedOn: string; className: string; subject: string; teacher: string | null; missing: number; learners: number }[] };
    subjects: { id: string; name: string; score: Score; missing: number; classes: { classId: string; name: string; teacher: string | null; score: Score }[] }[];
    teachers: { staffId: string; name: string; photoUrl: string | null; inDepartment: boolean; subjects: string[]; classes: string[]; score: Score; missing: number }[];
    help: Learner[]; improving: Learner[];
  };
}
interface Learner { id: string; name: string; className: string | null; weakest: string | null; avgPoints: number; band: Score['band']; change: number | null }

export function DepartmentPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, error, reload } = useApi<Detail>(`/departments/${id}`, { live: true });
  const [editing, setEditing] = useState(false);
  const [openSubject, setOpenSubject] = useState<string | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const r = data.results;
  const max = r?.scale.max ?? 4;
  const head = data.people.find((p) => p.role === 'head');
  return (
    <div className="space-y-5">
      <button onClick={() => navigate('/app/departments')} className="inline-flex min-h-[2.25rem] items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" />{say(' Departments')}</button>
      <header className="flex animate-fade flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          <DepartmentIcon name={data.name} size={60} />
          <div className="min-w-0">
            <h1 className="heading-5 sm:heading-4">{data.name}</h1>
            <p className="body-6 mt-1 text-ink-soft">{head ? `Head: ${head.name}` : 'No head yet'} · {data.people.length} {data.people.length === 1 ? 'person' : 'people'}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.myRole && <Link to={`/app/chat?department=${data.id}`}><Button variant="secondary"><ChatsCircle className="h-4 w-4" />{say(' Department chat')}</Button></Link>}
          {data.canManage && <Button onClick={() => setEditing(true)}><PencilSimple className="h-4 w-4" /> Edit</Button>}
        </div>
      </header>
      {data.about && <p className="body-5 max-w-2xl text-ink-soft">{data.about}</p>}

      {r && r.score.band && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Level now"><LevelChip score={r.score} long /></Tile>
            <Tile label={r.since ? `Change ${r.since}` : 'Change'}>{r.score.change == null ? <span className="body-5 text-ink-soft">Too early to tell</span> : <span className="text-lg"><Change change={r.score.change} max={max} words /></span>}</Tile>
            <Tile label="Marks missing"><span className={clsx('title-1 font-semibold', r.missing.total > 0 && 'text-amber-700')}>{r.missing.total}</span></Tile>
            <Tile label={say('Learners who need help')}><span className="title-1 font-semibold">{r.help.length}{r.help.length === 12 && '+'}</span><span className="caption-5 ml-1 text-ink-soft">of {r.learners}</span></Tile>
          </div>

          {r.line.length > 1 && <Trend line={r.line} scale={r.scale} name={data.name} />}

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title={say('Learning areas')} subtitle={say('Tap one to see each class')}>
              <ul className="divide-y divide-surface-line">
                {r.subjects.map((s) => (
                  <li key={s.id}>
                    <button disabled={!s.classes.length} aria-expanded={openSubject === s.id} onClick={() => setOpenSubject(openSubject === s.id ? null : s.id)} className="flex min-h-[3.5rem] w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-surface-sunken disabled:hover:bg-transparent">
                      <span className="min-w-0 flex-1">
                        <span className="body-5 block font-semibold leading-snug">{s.name}</span>
                        {s.missing > 0 && <span className="caption-5 text-amber-700">{marks(s.missing)}</span>}
                      </span>
                      <Change change={s.score.change} max={max} />
                      <LevelChip score={s.score} />
                      {s.classes.length > 0 && <ChevronDown className={clsx('h-4 w-4 shrink-0 text-ink-faint transition-transform', openSubject === s.id && 'rotate-180')} />}
                    </button>
                    {openSubject === s.id && (
                      <ul className="animate-fade space-y-2.5 border-t border-surface-line bg-surface-sunken/60 px-5 py-3">
                        {s.classes.map((c) => (
                          <li key={c.classId} className="grid grid-cols-[1fr_auto_auto] items-center gap-3">
                            <span className="min-w-0"><span className="body-6 block truncate font-medium">{c.name}</span><span className="caption-5 block truncate text-ink-soft">{c.teacher ?? say('No teacher yet')}</span></span>
                            <Change change={c.score.change} max={max} />
                            <LevelChip score={c.score} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </Card>

            <Card title={say('Teachers')} subtitle={say('Results in this department’s learning areas')}>
              <ul className="divide-y divide-surface-line">
                {r.teachers.map((p) => (
                  <li key={p.staffId} className="flex min-h-[3.5rem] items-center gap-3 px-5 py-3">
                    <Avatar name={p.name} src={p.photoUrl} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="body-5 block truncate font-semibold">{p.name}</span>
                      <span className="caption-5 block truncate text-ink-soft">{p.subjects.join(', ')} · {p.classes.length} {p.classes.length === 1 ? 'class' : 'classes'}</span>
                      {p.missing > 0 && <span className="caption-5 block text-amber-700">{marks(p.missing)}</span>}
                    </span>
                    <Change change={p.score.change} max={max} />
                    <LevelChip score={p.score} />
                  </li>
                ))}
              </ul>
              <p className="caption-5 border-t border-surface-line px-5 py-3 text-ink-soft">{say('Classes start from different places, so look at the arrow (how far they moved) as well as the level.')}</p>
            </Card>

            <LearnerList title="Who needs help" subtitle={say('Lowest first, in these learning areas')} list={r.help} max={max} empty="Nobody is below expectation. Well done." weak />
            <LearnerList title="Moving up" subtitle={r.since ? `Biggest steps ${r.since}` : 'Biggest steps'} list={r.improving} max={max} empty="Nothing to show yet. Check again after more results are in." />
          </div>

          {r.missing.list.length > 0 && (
            <Card title="Marks still missing" subtitle={marks(r.missing.total)}>
              <ul className="divide-y divide-surface-line">
                {r.missing.list.map((m) => (
                  <li key={m.assessmentId}>
                    <Link to={`/app/assessments/${m.assessmentId}`} className="flex min-h-[3.5rem] items-center gap-3 px-5 py-3 hover:bg-surface-sunken">
                      <span className="min-w-0 flex-1"><span className="body-5 block truncate font-semibold">{m.title}</span><span className="caption-5 block truncate text-ink-soft">{m.className} · {m.subject} · {m.teacher ?? say('No teacher')} · {fmtDate(m.assessedOn)}</span></span>
                      <Badge tone="warn">{m.missing} of {m.learners}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      {r && !r.score.band && <Card><EmptyState title={say('No results yet this term')} description={say('As soon as teachers enter marks, this page shows how each learning area and class is doing.')} /></Card>}

      <Card title="People" subtitle="Tap a name to see their profile">
        {data.people.length ? (
          <ul className="grid sm:grid-cols-2 lg:grid-cols-3">
            {data.people.map((p) => {
              const inner = (
                <>
                  <Avatar name={p.name} src={p.photoUrl} size={44} />
                  <span className="min-w-0 flex-1">
                    <span className="body-5 flex items-center gap-1.5 font-semibold"><span className="truncate">{p.name}</span>{p.role === 'head' && <Crown weight="fill" className="h-4 w-4 shrink-0 text-amber-500" aria-label="Head" />}</span>
                    <span className="caption-5 block truncate text-ink-soft">{p.role === 'member' ? p.teaches ?? p.title : `${ROLE[p.role]}${p.teaches ? ` · ${p.teaches}` : ''}`}</span>
                  </span>
                </>
              );
              return (
                <li key={p.staffId}>
                  {p.userId ? <Link to={`/app/people/${p.userId}`} className="flex min-h-[4rem] items-center gap-3 px-5 py-3 transition hover:bg-surface-sunken">{inner}</Link> : <span className="flex min-h-[4rem] items-center gap-3 px-5 py-3">{inner}</span>}
                </li>
              );
            })}
          </ul>
        ) : <EmptyState icon={<UsersThree />} title="Nobody here yet" description={data.canManage ? 'Tap Edit to add people and choose a head.' : undefined} />}
      </Card>
      {!r && data.subjects.length > 0 && <Card title={say('Learning areas')}><p className="flex flex-wrap gap-2 p-5">{data.subjects.map((s) => <Badge key={s.id} tone="brand">{s.name}</Badge>)}</p></Card>}
      {editing && <EditDepartment department={data} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} onDeleted={() => navigate('/app/departments')} />}
    </div>
  );
}

function Tile({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="card p-4"><p className="caption-4 text-ink-soft">{label}</p><div className="mt-2 flex min-h-[2rem] flex-wrap items-center">{children}</div></div>;
}

function Trend({ line, scale, name }: { line: { date: string; value: number; school: number }[]; scale: Scale; name: string }) {
  const ticks = (['BE', 'AE', 'ME', 'EE'] as const).map((b) => Math.min(...scale.levels.filter((l) => l.band === b).map((l) => l.points))).filter(Number.isFinite);
  const at = (v: number) => scale.levels.find((l) => l.points === Math.max(1, Math.min(scale.max, Math.round(v))));
  return (
    <Card title="Over time" subtitle="Average each week">
      <div className="h-56 px-2 pt-4">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={line} margin={{ left: -16, right: 16, top: 8 }}>
            <CartesianGrid stroke="#eef2f7" vertical={false} />
            <XAxis dataKey="date" tickFormatter={(d) => fmtDate(d, { day: 'numeric', month: 'short' })} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} minTickGap={22} />
            <YAxis domain={[0, scale.max]} ticks={ticks} tickFormatter={(v) => at(v)?.band ?? ''} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} />
            <Tooltip
              content={({ active, payload }) => {
                const p = active ? (payload?.[0]?.payload as (typeof line)[number]) : null;
                return p ? (
                  <div className="rounded-xl border border-surface-line bg-white px-3 py-2 shadow-card">
                    <p className="caption-3">Week of {fmtDate(p.date, { day: 'numeric', month: 'short' })}</p>
                    <p className="caption-5 text-ink-soft">{name}: {p.value} · {at(p.value)?.label}</p>
                    <p className="caption-5 text-ink-soft">Whole school: {p.school}</p>
                  </div>
                ) : null;
              }}
            />
            <Line type="monotone" dataKey="school" stroke="#94A3B8" strokeWidth={1.5} strokeDasharray="4 4" dot={false} />
            <Line type="monotone" dataKey="value" stroke="rgb(var(--brand))" strokeWidth={2.5} dot={{ r: 3.5, fill: 'rgb(var(--brand))', strokeWidth: 0 }} activeDot={{ r: 6 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="caption-5 flex flex-wrap gap-4 px-5 pb-4 text-ink-soft">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-brand" /> {name}</span>
        <span className="flex items-center gap-1.5"><span className="h-0 w-4 border-t-2 border-dashed border-slate-400" /> Whole school</span>
      </p>
    </Card>
  );
}

function LearnerList({ title, subtitle, list, max, empty, weak }: { title: string; subtitle: string; list: Learner[]; max: number; empty: string; weak?: boolean }) {
  return (
    <Card title={title} subtitle={subtitle}>
      {list.length ? (
        <ul className="divide-y divide-surface-line">
          {list.map((l) => (
            <li key={l.id}>
              <Link to={`/app/students/${l.id}`} className="flex min-h-[3.25rem] items-center gap-3 px-5 py-2.5 hover:bg-surface-sunken">
                <span className={clsx('h-8 w-1 shrink-0 rounded-full', l.band && BAR[l.band])} aria-hidden />
                <span className="min-w-0 flex-1"><span className="body-5 block truncate font-semibold">{l.name}</span><span className="caption-5 block truncate text-ink-soft">{l.className}{weak && l.weakest && ` · lowest in ${l.weakest}`}</span></span>
                <Change change={l.change} max={max} />
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="body-6 px-5 py-6 text-ink-soft">{empty}</p>}
    </Card>
  );
}

// ───── Setting one up
interface Pickable { staff: { id: string; name: string; title: string; isTeaching: boolean }[]; subjects: { id: string; name: string; department: string | null; departmentId: string | null }[] }

function EditDepartment({ department, onClose, onSaved, onDeleted }: { department?: Detail; onClose: () => void; onSaved: () => void; onDeleted?: () => void }) {
  const toast = useToast();
  const { data, error } = useApi<Pickable>('/departments/setup/people');
  const [name, setName] = useState(department?.name ?? '');
  const [about, setAbout] = useState(department?.about ?? '');
  const [subjects, setSubjects] = useState(new Set(department?.subjects.map((s) => s.id)));
  const [people, setPeople] = useState(new Map<string, Role>(department?.people.map((p) => [p.staffId, p.role])));
  const [q, setQ] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const shown = useMemo(() => (data?.staff ?? []).filter((s) => (q ? s.name.toLowerCase().includes(q.toLowerCase()) : people.has(s.id))), [data, q, people]);
  const setRole = (id: string, role: Role | null) =>
    setPeople((m) => {
      const n = new Map(m);
      if (!role) n.delete(id);
      else {
        if (role === 'head') for (const [k, v] of n) if (v === 'head') n.set(k, 'member'); // one head at a time
        n.set(id, role);
      }
      return n;
    });
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const id = department?.id ?? (await api.post<{ id: string }>('/departments', { name, about })).id;
      await api.patch(`/departments/${id}`, { name, about, subjectIds: [...subjects], members: [...people].map(([staffId, role]) => ({ staffId, role })) });
      toast(say('Department saved'));
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api.del(`/departments/${department!.id}`);
      toast(say('Department removed'));
      onDeleted?.();
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={department ? `Edit ${department.name}` : say('New department')} wide>
      <div className="space-y-5">
        {(err || error) instanceof Error && <Alert tone="bad">{((err || error) as Error).message}</Alert>}
        <Field label="Name" error={fieldError(err, 'name')}><Input autoFocus={!department} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Humanities" /></Field>
        <Field label="About (optional)"><Input value={about} maxLength={400} onChange={(e) => setAbout(e.target.value)} placeholder={say('What this department looks after')} /></Field>

        <div>
          <p className="label">{say('Learning areas')}</p>
          <div className="flex flex-wrap gap-2">
            {data?.subjects.map((s) => {
              const on = subjects.has(s.id);
              const elsewhere = !on && s.departmentId && s.departmentId !== department?.id ? s.department : null;
              return (
                <button key={s.id} type="button" aria-pressed={on} onClick={() => setSubjects((x) => { const n = new Set(x); if (on) n.delete(s.id); else n.add(s.id); return n; })}
                  className={clsx('caption-3 min-h-[2.5rem] rounded-full border px-3.5 text-left transition duration-300 ease-out', on ? 'border-brand bg-brand text-white' : 'border-surface-line bg-white text-ink-soft hover:border-ink/20 hover:text-ink')}>
                  {s.name}{elsewhere && <span className="font-normal text-ink-faint"> · now in {elsewhere}</span>}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <p className="label">People</p>
          <p className="caption-5 mb-2 text-ink-soft">{say('A person can be in more than one department.')}</p>
          <div className="relative mb-2">
            <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" placeholder="Type a name to add someone" aria-label="Find staff" />
          </div>
          <ul className="max-h-72 divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
            {shown.map((s) => {
              const role = people.get(s.id);
              return (
                <li key={s.id} className="flex min-h-[3.25rem] items-center gap-3 px-3 py-2">
                  <Avatar name={s.name} size={32} />
                  <span className="min-w-0 flex-1"><span className="body-6 block truncate font-medium">{s.name}</span><span className="caption-5 block truncate text-ink-soft">{s.title}</span></span>
                  {role ? (
                    <>
                      <select aria-label={`${s.name}’s part`} value={role} onChange={(e) => setRole(s.id, e.target.value as Role)} className="input h-10 w-auto py-0 pr-8 text-sm">
                        {(Object.keys(ROLE) as Role[]).map((k) => <option key={k} value={k}>{ROLE[k]}</option>)}
                      </select>
                      <button type="button" onClick={() => setRole(s.id, null)} aria-label={`Remove ${s.name}`} className="flex h-10 w-10 items-center justify-center rounded-xl text-ink-faint hover:bg-red-50 hover:text-bad"><Trash className="h-4 w-4" /></button>
                    </>
                  ) : <Button size="sm" variant="secondary" onClick={() => setRole(s.id, 'member')}>Add</Button>}
                </li>
              );
            })}
            {!shown.length && <li className="body-6 px-3 py-5 text-center text-ink-soft">{q ? 'Nobody with that name' : 'Nobody yet. Type a name above.'}</li>}
          </ul>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {department ? (
            sure ? (
              <span className="flex items-center gap-2"><span className="caption-4 text-ink-soft">Remove it? People and results stay.</span><Button size="sm" variant="danger" loading={busy} onClick={remove}>Remove</Button><Button size="sm" variant="ghost" onClick={() => setSure(false)}>Keep</Button></span>
            ) : <Button variant="ghost" onClick={() => setSure(true)}><Trash className="h-4 w-4" /> Remove</Button>
          ) : <span />}
          <div className="flex gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={name.trim().length < 2} onClick={save}>Save</Button></div>
        </div>
      </div>
    </Modal>
  );
}
