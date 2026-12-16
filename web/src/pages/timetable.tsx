import { say } from '../lib/say';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { CaretLeft, CaretRight, MagicWand, Bell as BellIcon, Swap, CalendarBlank } from '@phosphor-icons/react';
import { CalendarClock, CheckCircle2, Clock, Plus, Users, ClipboardList } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtLongDate, schoolToday } from '../lib/format';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, useToast } from '../components/ui';

// ───────────────────────── shared helpers
type Period = { id: string; name: string; startsAt: string; endsAt: string; kind: 'lesson' | 'break' | 'lunch' | 'assembly' | 'games'; sortOrder: number };
type Slot = {
  id: string; classId: string; className: string; weekday: number; periodId: string; subjectId: string; subjectName: string;
  teacherId: string | null; teacherName: string | null; room: string | null;
  cover: { teacherId: string; teacherName: string; date: string } | null; isCover: boolean; coveringFor?: string | null;
};
type Week = { periods: Period[]; days: { weekday: number; name: string; date: string }[]; today: string; nowMinutes: number; view: 'class' | 'teacher' | 'mine'; title: string; slots: Slot[]; hasStaffRecord: boolean };
type Meta = {
  periods: Period[]; classes: { id: string; name: string; stage: string; room: string | null }[]; teachers: { id: string; name: string }[];
  classSubjects: { classId: string; subjectId: string; subjectName: string; teacherId: string | null; teacherName: string | null }[];
  myStaffId: string | null; canManage: boolean; today: string; nowMinutes: number;
};

const PALETTE = [
  'bg-sky-50 border-sky-200 text-sky-900', 'bg-emerald-50 border-emerald-200 text-emerald-900', 'bg-amber-50 border-amber-200 text-amber-900',
  'bg-violet-50 border-violet-200 text-violet-900', 'bg-rose-50 border-rose-200 text-rose-900', 'bg-teal-50 border-teal-200 text-teal-900',
  'bg-orange-50 border-orange-200 text-orange-900', 'bg-indigo-50 border-indigo-200 text-indigo-900', 'bg-lime-50 border-lime-200 text-lime-900',
  'bg-fuchsia-50 border-fuchsia-200 text-fuchsia-900', 'bg-cyan-50 border-cyan-200 text-cyan-900', 'bg-yellow-50 border-yellow-200 text-yellow-900',
];
/** Stable colour per learning area. */
export function subjectColour(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const weekdayOf = (date: string) => ((new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;
const shiftDate = (date: string, n: number) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const workingDaysBetween = (a: string, b: string) => {
  if (!a || !b || b < a) return 0;
  let n = 0;
  for (let d = a; d <= b && n < 400; d = shiftDate(d, 1)) if (weekdayOf(d) <= 5) n++;
  return n;
};

/** Minutes since midnight in the school's timezone, refreshed every 30 seconds. */
function useSchoolMinutes() {
  const { me } = useAuth();
  const tz = me?.institution?.timezone ?? 'Africa/Nairobi';
  const calc = () => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    return Number(parts.find((p) => p.type === 'hour')?.value ?? 0) * 60 + Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  };
  const [m, setM] = useState(calc);
  useEffect(() => {
    const t = setInterval(() => setM(calc()), 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tz]);
  return m;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

// ───────────────────────── Timetable page
type View = { kind: 'mine' } | { kind: 'class'; id: string } | { kind: 'teacher'; id: string };

export function TimetablePage() {
  const meta = useApi<Meta>('/timetable/meta');
  const [view, setView] = useState<View | null>(null);
  const [weekOf, setWeekOf] = useState(schoolToday());
  const [edit, setEdit] = useState<{ weekday: number; period: Period; slot: Slot | null } | null>(null);
  const [generate, setGenerate] = useState(false);
  const [bells, setBells] = useState(false);

  useEffect(() => {
    if (!meta.data || view) return;
    const m = meta.data;
    if (m.myStaffId && !m.canManage) setView({ kind: 'mine' });
    else if (m.classes.length) setView({ kind: 'class', id: m.classes[0].id });
    else setView({ kind: 'mine' });
  }, [meta.data, view]);

  const path = !view ? null : `/timetable?${view.kind === 'mine' ? 'mine=1' : view.kind === 'class' ? `classId=${view.id}` : `teacherId=${view.id}`}&date=${weekOf}`;
  const week = useApi<Week>(path);

  if (meta.error) return <ErrorState error={meta.error} onRetry={meta.reload} />;
  if (!meta.data || !view) return <Spinner />;
  const m = meta.data;
  const editable = m.canManage && view.kind === 'class';
  const classRow = view.kind === 'class' ? m.classes.find((c) => c.id === view.id) : null;

  const pickerValue = view.kind === 'mine' ? 'mine' : `${view.kind}:${view.id}`;
  return (
    <div>
      <PageHeader
        eyebrow="Timetable"
        title={week.data?.title ?? 'Timetable'}
        description={editable ? say('Tap a lesson to change it. Teachers can never be booked in two places at once.') : 'The weekly lesson plan. Today is highlighted and the current lesson is marked.'}
        actions={
          m.canManage ? (
            <>
              <Button variant="secondary" onClick={() => setBells(true)}><BellIcon className="h-4 w-4" /> Bell schedule</Button>
              <Button onClick={() => setGenerate(true)}><MagicWand className="h-4 w-4" /> Auto-generate</Button>
            </>
          ) : undefined
        }
      />
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <Select
          aria-label="Choose a timetable"
          className="sm:w-72"
          value={pickerValue}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'mine') setView({ kind: 'mine' });
            else {
              const [kind, id] = v.split(':');
              setView({ kind: kind as 'class' | 'teacher', id });
            }
          }}
        >
          {m.myStaffId && <option value="mine">My timetable</option>}
          <optgroup label={say('Classes')}>{m.classes.map((c) => <option key={c.id} value={`class:${c.id}`}>{c.name}</option>)}</optgroup>
          <optgroup label={say('Teachers')}>{m.teachers.map((t) => <option key={t.id} value={`teacher:${t.id}`}>{t.name}</option>)}</optgroup>
        </Select>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" aria-label="Previous week" onClick={() => setWeekOf(shiftDate(weekOf, -7))}><CaretLeft className="h-4 w-4" /></Button>
          <span className="caption-4 min-w-[150px] text-center text-ink-soft">{week.data ? `Week of ${fmtDate(week.data.days[0].date, { day: 'numeric', month: 'short' })}` : '…'}</span>
          <Button variant="ghost" size="sm" aria-label="Next week" onClick={() => setWeekOf(shiftDate(weekOf, 7))}><CaretRight className="h-4 w-4" /></Button>
          {weekOf !== schoolToday() && <Button variant="secondary" size="sm" onClick={() => setWeekOf(schoolToday())}>This week</Button>}
        </div>
      </div>

      {week.error ? (
        <ErrorState error={week.error} onRetry={week.reload} />
      ) : !week.data ? (
        <Spinner />
      ) : !week.data.hasStaffRecord ? (
        <EmptyState icon={<CalendarClock className="h-6 w-6" />} title="No personal timetable" description={say('Your account is not linked to a staff record, so there is no timetable of your own. Pick a class or teacher above.')} />
      ) : week.data.slots.length === 0 && !editable ? (
        <EmptyState icon={<CalendarClock className="h-6 w-6" />} title="No lessons yet" description={m.canManage ? say('Use Auto-generate to build the timetable from class allocations.') : 'The timetable has not been published yet.'} />
      ) : (
        <WeekGrid week={week.data} onCell={editable ? (weekday, period, slot) => setEdit({ weekday, period, slot }) : undefined} />
      )}

      {edit && classRow && (
        <EditSlotModal meta={m} classId={classRow.id} className={classRow.name} defaultRoom={classRow.room} {...edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); week.reload(); }} />
      )}
      {generate && <GenerateModal meta={m} classId={classRow?.id ?? null} className={classRow?.name ?? null} onClose={() => setGenerate(false)} onApplied={() => { setGenerate(false); week.reload(); }} />}
      {bells && <BellScheduleModal periods={m.periods} onClose={() => setBells(false)} onSaved={() => { setBells(false); meta.reload(); week.reload(); }} />}
    </div>
  );
}

function SlotCard({ slot, view, current }: { slot: Slot; view: Week['view']; current?: boolean }) {
  return (
    <div className={clsx('h-full rounded-lg border px-2 py-1.5 text-left', slot.isCover ? 'border-dashed border-brand bg-brand-soft text-ink' : subjectColour(slot.subjectName), current && 'ring-2 ring-brand ring-offset-1')}>
      <p className="truncate text-xs font-semibold">{slot.subjectName}</p>
      <p className="truncate text-[11px] opacity-80">{view === 'class' ? slot.teacherName ?? say('No teacher') : slot.className}{slot.room ? ` · ${slot.room}` : ''}</p>
      {slot.isCover && <p className="truncate text-[11px] font-semibold text-brand">Cover for {slot.coveringFor ?? 'a colleague'}</p>}
      {slot.cover && <p className="truncate text-[11px] font-semibold text-brand">Cover: {slot.cover.teacherName}</p>}
    </div>
  );
}

function WeekGrid({ week, onCell }: { week: Week; onCell?: (weekday: number, period: Period, slot: Slot | null) => void }) {
  const now = useSchoolMinutes();
  const todayWd = week.days.find((d) => d.date === week.today)?.weekday ?? null;
  const [day, setDay] = useState<number>(todayWd ?? 1);
  const at = (wd: number, pid: string) => week.slots.filter((s) => s.weekday === wd && s.periodId === pid);
  const isNow = (p: Period, wd: number) => wd === todayWd && now >= mins(p.startsAt) && now < mins(p.endsAt);

  return (
    <>
      {/* Phone: one day at a time */}
      <div className="sm:hidden">
        <div className="mb-3 grid grid-cols-5 gap-1 rounded-xl border border-surface-line bg-white p-1" role="tablist">
          {week.days.map((d) => (
            <button key={d.weekday} role="tab" aria-selected={day === d.weekday} onClick={() => setDay(d.weekday)} className={clsx('rounded-lg py-2 text-xs font-semibold', day === d.weekday ? 'bg-brand text-white' : d.weekday === todayWd ? 'text-brand' : 'text-ink-soft')}>
              {d.name.slice(0, 3)}
            </button>
          ))}
        </div>
        <Card>
          <ul className="divide-y divide-surface-line">
            {week.periods.map((p) => {
              const here = at(day, p.id);
              if (p.kind !== 'lesson')
                return <li key={p.id} className="bg-surface-sunken px-4 py-1.5 text-xs text-ink-faint">{p.name} · {p.startsAt}–{p.endsAt}</li>;
              return (
                <li key={p.id} className="flex gap-3 px-4 py-2.5">
                  <div className="w-14 shrink-0 pt-1 text-xs tabular-nums text-ink-soft">{p.startsAt}<span className="block text-ink-faint">{p.name.replace('Lesson ', 'L')}</span></div>
                  <button className="min-w-0 flex-1 space-y-1 text-left disabled:cursor-default" disabled={!onCell} onClick={() => onCell?.(day, p, here.find((s) => !s.isCover) ?? null)}>
                    {here.length ? here.map((s) => <SlotCard key={s.id} slot={s} view={week.view} current={isNow(p, day)} />) : <div className="rounded-lg border border-dashed border-surface-line px-2 py-2 text-xs text-ink-faint">{onCell ? 'Free · tap to add' : 'Free'}</div>}
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      {/* Tablet and up: the full week */}
      <Card className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[720px] table-fixed">
          <thead className="border-b border-surface-line bg-surface-sunken/60">
            <tr>
              <th className="th w-24">Time</th>
              {week.days.map((d) => (
                <th key={d.weekday} className={clsx('th', d.weekday === todayWd && 'bg-brand-soft text-brand')}>
                  {d.name}<span className="block font-normal normal-case tracking-normal">{fmtDate(d.date)}{d.weekday === todayWd ? ' · today' : ''}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-line">
            {week.periods.map((p) =>
              p.kind !== 'lesson' ? (
                <tr key={p.id} className="bg-surface-sunken">
                  <td className="px-4 py-1 text-[11px] tabular-nums text-ink-faint">{p.startsAt}</td>
                  <td colSpan={5} className="px-4 py-1 text-center text-[11px] uppercase tracking-wider text-ink-faint">{p.name}</td>
                </tr>
              ) : (
                <tr key={p.id}>
                  <td className="px-4 py-2 align-top text-xs tabular-nums text-ink-soft">{p.startsAt}–{p.endsAt}<span className="block text-ink-faint">{p.name}</span></td>
                  {week.days.map((d) => {
                    const here = at(d.weekday, p.id);
                    return (
                      <td key={d.weekday} className={clsx('h-16 p-1 align-top', d.weekday === todayWd && 'bg-brand-soft')}>
                        <button
                          className={clsx('flex h-full w-full flex-col gap-1 rounded-lg text-left transition duration-300 ease-out', onCell && 'hover:-translate-y-px hover:shadow-pop', !onCell && 'cursor-default')}
                          disabled={!onCell}
                          aria-label={`${d.name} ${p.name}${here[0] ? `: ${here[0].subjectName}` : ': free'}`}
                          onClick={() => onCell?.(d.weekday, p, here.find((s) => !s.isCover) ?? null)}
                        >
                          {here.length ? here.map((s) => <SlotCard key={s.id} slot={s} view={week.view} current={isNow(p, d.weekday)} />) : onCell ? <span className="flex h-full w-full items-center justify-center rounded-lg border border-dashed border-surface-line text-ink-faint"><Plus className="h-3.5 w-3.5" /></span> : null}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ),
            )}
          </tbody>
        </table>
      </Card>
    </>
  );
}

function EditSlotModal({ meta, classId, className, defaultRoom, weekday, period, slot, onClose, onSaved }: {
  meta: Meta; classId: string; className: string; defaultRoom: string | null; weekday: number; period: Period; slot: Slot | null; onClose: () => void; onSaved: () => void;
}) {
  const options = meta.classSubjects.filter((cs) => cs.classId === classId);
  const [subjectId, setSubjectId] = useState(slot?.subjectId ?? options[0]?.subjectId ?? '');
  const [teacherId, setTeacherId] = useState(slot?.teacherId ?? options[0]?.teacherId ?? '');
  const [room, setRoom] = useState(slot?.room ?? defaultRoom ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

  const save = async (clear = false) => {
    setBusy(true);
    setErr(null);
    try {
      await api.put('/timetable/slots', { classId, weekday, periodId: period.id, subjectId: clear ? null : subjectId, teacherId: teacherId || null, room: room || null });
      toast(clear ? 'Lesson removed' : 'Lesson saved');
      onSaved();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`${className} · ${days[weekday - 1]}, ${period.name}`}>
      <div className="space-y-4">
        <p className="caption-4 text-ink-soft">{period.startsAt}–{period.endsAt}</p>
        {err && <Alert tone="bad" title="Not saved">{err}</Alert>}
        {options.length === 0 ? (
          <Alert tone="warn">{say('This class has no learning areas allocated yet. Add them in Classes first.')}</Alert>
        ) : (
          <>
            <Field label={say('Learning area')}>
              <Select value={subjectId} onChange={(e) => { setSubjectId(e.target.value); setTeacherId(options.find((o) => o.subjectId === e.target.value)?.teacherId ?? ''); }}>
                {options.map((o) => <option key={o.subjectId} value={o.subjectId}>{o.subjectName}</option>)}
              </Select>
            </Field>
            <Field label={say('Teacher')} hint={say('Defaults to the teacher allocated to this learning area.')}>
              <Select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
                <option value="">{say('No teacher yet')}</option>
                {meta.teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
            <Field label="Room"><Input value={room} onChange={(e) => setRoom(e.target.value)} maxLength={40} /></Field>
          </>
        )}
        <div className="flex flex-wrap justify-between gap-2 pt-2">
          {slot ? <Button variant="ghost" onClick={() => save(true)} disabled={busy}>Make free period</Button> : <span />}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={() => save()} loading={busy} disabled={!subjectId}>Save lesson</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

type Plan = { classes: number; lessons: number; unplaced: { classId: string; className: string; subjectName: string; teacherName: string | null; missing: number; reason: string }[]; warnings: string[]; applied: boolean };

function GenerateModal({ classId, className, onClose, onApplied }: { meta: Meta; classId: string | null; className: string | null; onClose: () => void; onApplied: () => void }) {
  const [scope, setScope] = useState<'class' | 'school'>(classId ? 'class' : 'school');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const run = async (apply: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<Plan>('/timetable/generate', { classId: scope === 'class' && classId ? classId : undefined, apply });
      if (apply) {
        toast(`Timetable saved: ${r.lessons} lessons placed`);
        onApplied();
      } else setPlan(r);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Auto-generate timetable" wide>
      <div className="space-y-4">
        <p className="body-6 text-ink-soft">{say('Owlbrain spreads each learning area across the week (at most two a day), using the teachers allocated in Classes and the weekly lesson counts for each grade. Nothing changes until you apply.')}</p>
        {classId && (
          <div className="inline-flex rounded-lg border border-surface-line bg-white p-0.5 text-sm" role="tablist">
            <button role="tab" aria-selected={scope === 'class'} onClick={() => { setScope('class'); setPlan(null); }} className={clsx('rounded-md px-4 py-1.5', scope === 'class' ? 'bg-brand text-white' : 'text-ink-soft')}>{className} only</button>
            <button role="tab" aria-selected={scope === 'school'} onClick={() => { setScope('school'); setPlan(null); }} className={clsx('rounded-md px-4 py-1.5', scope === 'school' ? 'bg-brand text-white' : 'text-ink-soft')}>Whole school</button>
          </div>
        )}
        {err && <Alert tone="bad">{err}</Alert>}
        {plan && (
          <div className="space-y-3">
            <Alert tone={plan.unplaced.length ? 'warn' : 'ok'} title={say`${plan.lessons} lessons for ${plan.classes} class${plan.classes === 1 ? '' : 'es'}`}>
              {plan.unplaced.length ? `${plan.unplaced.reduce((a, u) => a + u.missing, 0)} lesson(s) could not be placed. See below.` : say('Every lesson fits without a teacher clash.')}
            </Alert>
            {plan.unplaced.length > 0 && (
              <ul className="space-y-1 text-sm">
                {plan.unplaced.map((u, i) => <li key={i}><span className="font-medium">{u.className} {u.subjectName}</span>: {u.missing} short. {u.reason}.</li>)}
              </ul>
            )}
            {plan.warnings.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-xs text-ink-soft">{plan.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            )}
            <Alert tone="warn">Applying replaces the current timetable for {scope === 'class' ? className : say('every class')}, including any cover already assigned to those lessons.</Alert>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {plan ? <Button onClick={() => run(true)} loading={busy}>Apply timetable</Button> : <Button onClick={() => run(false)} loading={busy}><MagicWand className="h-4 w-4" /> Preview</Button>}
        </div>
      </div>
    </Modal>
  );
}

function BellScheduleModal({ periods, onClose, onSaved }: { periods: Period[]; onClose: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState(periods.map((p) => ({ id: p.id as string | undefined, name: p.name, startsAt: p.startsAt, endsAt: p.endsAt, kind: p.kind })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const add = () => {
    const last = rows.at(-1);
    const start = last?.endsAt ?? '08:00';
    const end = `${String(Math.min(23, Math.floor((mins(start) + 40) / 60))).padStart(2, '0')}:${String((mins(start) + 40) % 60).padStart(2, '0')}`;
    setRows([...rows, { id: undefined, name: `Lesson ${rows.filter((r) => r.kind === 'lesson').length + 1}`, startsAt: start, endsAt: end, kind: 'lesson' }]);
  };
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.put('/timetable/periods', { periods: rows });
      toast('Bell schedule saved');
      onSaved();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Bell schedule" wide>
      <div className="space-y-3">
        <p className="body-6 text-ink-soft">The periods of a school day. Removing a lesson period also removes its lessons from the timetable.</p>
        {err && <Alert tone="bad">{err}</Alert>}
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_auto] gap-2 rounded-xl border border-surface-line p-2 sm:grid-cols-[1.4fr_0.8fr_0.8fr_1fr_auto]">
              <Input aria-label="Name" value={r.name} onChange={(e) => set(i, { name: e.target.value })} className="col-span-2 sm:col-span-1" />
              <Input aria-label="Starts" type="time" value={r.startsAt} onChange={(e) => set(i, { startsAt: e.target.value })} />
              <Input aria-label="Ends" type="time" value={r.endsAt} onChange={(e) => set(i, { endsAt: e.target.value })} />
              <Select aria-label="Kind" value={r.kind} onChange={(e) => set(i, { kind: e.target.value as Period['kind'] })}>
                <option value="lesson">Lesson</option><option value="break">Break</option><option value="lunch">Lunch</option><option value="assembly">Assembly</option><option value="games">Games</option>
              </Select>
              <Button variant="ghost" size="sm" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.name}`}>Remove</Button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <Button variant="secondary" onClick={add}><Plus className="h-4 w-4" /> Add period</Button>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={save} loading={busy}>Save schedule</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ───────────────────────── Lesson cover
type CoverLesson = {
  slotId: string; periodId: string; periodName: string; startsAt: string; endsAt: string; className: string; subjectName: string; room: string | null;
  teacherId: string; teacherName: string; reason: 'leave' | 'not_clocked_in'; reasonLabel: string;
  cover: { id: string; teacherId: string; teacherName: string } | null;
  suggestions: { teacherId: string; name: string; sameSubject: boolean; lessonsToday: number }[];
};
type CoverDay = { date: string; weekday: number; isToday: boolean; schoolStartsAt: string; checkedClockIns: boolean; away: { staffId: string; name: string; reason: string; label: string }[]; lessons: CoverLesson[] };

export function CoverPage() {
  const { can } = useAuth();
  const today = schoolToday();
  const [date, setDate] = useState(today);
  const { data, error, reload } = useApi<CoverDay>(can('timetable.manage') ? `/timetable/cover?date=${date}` : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const toast = useToast();

  if (!can('timetable.manage')) return <EmptyState icon={<Swap className="h-6 w-6" />} title="Lesson cover is for school leaders" description="Ask the deputy principal if you need a lesson covered." />;
  if (error) return <ErrorState error={error} onRetry={reload} />;

  const assign = async (l: CoverLesson, teacherId: string) => {
    setBusy(l.slotId);
    try {
      const r = await api.post<{ teacherName: string }>('/timetable/cover', { slotId: l.slotId, date, teacherId });
      toast(`${r.teacherName} is covering ${l.className} ${l.subjectName}. They have been sent a message.`);
      await reload();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(null);
    }
  };
  const remove = async (l: CoverLesson) => {
    setBusy(l.slotId);
    try {
      await api.post('/timetable/cover/remove', { slotId: l.slotId, date });
      toast('Cover removed');
      await reload();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(null);
    }
  };
  const open = data?.lessons.filter((l) => !l.cover).length ?? 0;
  return (
    <div>
      <PageHeader
        eyebrow="Timetable"
        title="Lesson cover"
        description={data ? say`${fmtLongDate(date)}. Lessons whose teacher is on leave${data.isToday ? ` or has not clocked in by ${data.schoolStartsAt}` : ''}.` : fmtLongDate(date)}
        actions={
          <>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value || today)} className="w-auto" aria-label="Date" />
            <Link to="/app/timetable"><Button variant="secondary"><CalendarBlank className="h-4 w-4" /> Timetable</Button></Link>
          </>
        }
      />
      {!data ? (
        <Spinner />
      ) : data.weekday > 5 ? (
        <EmptyState icon={<CalendarClock className="h-6 w-6" />} title="No lessons at the weekend" description="Pick a school day." />
      ) : (
        <div className="space-y-4">
          {data.isToday && !data.checkedClockIns && <Alert tone="brand">Clock-ins are checked from {data.schoolStartsAt}. Until then only staff on leave are listed.</Alert>}
          <Card title={data.away.length ? `${data.away.length} staff away` : 'Everyone is in'} subtitle={data.away.length ? 'On approved leave or not clocked in' : undefined}>
            {data.away.length > 0 && (
              <ul className="flex flex-wrap gap-2 p-4">
                {data.away.map((a) => (
                  <li key={a.staffId} className="flex items-center gap-2 rounded-full border border-surface-line py-1 pl-1 pr-3 text-sm">
                    <Avatar name={a.name} size={24} /> {a.name} <Badge tone={a.reason === 'leave' ? 'brand' : 'warn'}>{a.label}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title={data.lessons.length ? (open ? `${open} lesson${open === 1 ? '' : 's'} need cover` : 'All lessons are covered') : 'No lessons need cover'} subtitle={data.lessons.length ? say('Suggestions are free that period and present: same learning area first, then the lightest day.') : undefined}>
            {data.lessons.length === 0 ? (
              <div className="p-5"><EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="Nothing to cover" description={say('No teacher with lessons on this day is away.')} /></div>
            ) : (
              <ul className="divide-y divide-surface-line">
                {data.lessons.map((l) => {
                  const top = l.suggestions[0];
                  const picked = choice[l.slotId] ?? top?.teacherId ?? '';
                  return (
                    <li key={l.slotId} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center md:justify-between">
                      <div className="min-w-0">
                        <p className="font-semibold">{l.className} · {l.subjectName}</p>
                        <p className="caption-4 text-ink-soft"><Clock className="mr-1 inline h-3.5 w-3.5" />{l.periodName}, {l.startsAt}–{l.endsAt}{l.room ? ` · ${l.room}` : ''} · usually {l.teacherName} <Badge tone={l.reason === 'leave' ? 'brand' : 'warn'}>{l.reasonLabel}</Badge></p>
                      </div>
                      {l.cover ? (
                        <div className="flex items-center gap-2">
                          <Badge tone="ok"><CheckCircle2 className="h-3.5 w-3.5" /> {l.cover.teacherName} covering</Badge>
                          <Button size="sm" variant="ghost" onClick={() => remove(l)} loading={busy === l.slotId}>Remove</Button>
                        </div>
                      ) : !top ? (
                        <Badge tone="bad">{say('No free teacher this period')}</Badge>
                      ) : (
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                          {l.suggestions.length > 1 && (
                            <Select aria-label={say('Cover teacher')} value={picked} onChange={(e) => setChoice({ ...choice, [l.slotId]: e.target.value })} className="h-8 py-0 text-xs sm:w-64">
                              {l.suggestions.map((s) => <option key={s.teacherId} value={s.teacherId}>{s.name}{s.sameSubject ? ' · same area' : ''} · {s.lessonsToday} lessons</option>)}
                            </Select>
                          )}
                          <Button size="sm" onClick={() => assign(l, picked)} loading={busy === l.slotId}>
                            Assign {l.suggestions.find((s) => s.teacherId === picked)?.name.split(' ')[0] ?? top.name.split(' ')[0]}
                          </Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Leave
type Balance = { kind: string; label: string; entitled: number | null; used: number; pending: number; remaining: number | null };
type LeaveReq = { id: string; staffId: string; staffName: string; jobTitle: string; kind: string; startsOn: string; endsOn: string; workingDays: number; reason: string | null; status: string; decisionNote: string | null; decidedBy: string | null; balance?: Balance };
const KINDS: [string, string][] = [['annual', 'Annual leave'], ['sick', 'Sick leave'], ['maternity', 'Maternity leave'], ['paternity', 'Paternity leave'], ['compassionate', 'Compassionate leave'], ['study', 'Study leave'], ['other', 'Other leave']];
const kindLabel = (k: string) => KINDS.find(([x]) => x === k)?.[1] ?? k;
const statusTone = (s: string) => (s === 'approved' ? 'ok' : s === 'pending' ? 'warn' : s === 'declined' ? 'bad' : 'neutral') as 'ok' | 'warn' | 'bad' | 'neutral';
const dateRange = (a: string, b: string) => (a === b ? fmtDate(a, { weekday: 'short', day: 'numeric', month: 'short' }) : `${fmtDate(a)} – ${fmtDate(b, { day: 'numeric', month: 'short', year: 'numeric' })}`);

export function LeavePage() {
  const { can } = useAuth();
  const mine = useApi<{ staffId: string | null; year: number; balances: Balance[]; requests: LeaveReq[] }>('/leave/mine');
  const manager = can('leave.manage');
  const [form, setForm] = useState(false);
  const toast = useToast();

  if (mine.error) return <ErrorState error={mine.error} onRetry={mine.reload} />;
  if (!mine.data) return <Spinner />;
  const d = mine.data;
  const shown = d.balances.filter((b) => b.entitled !== null && (b.kind === 'annual' || b.kind === 'sick' || b.used || b.pending));

  const cancel = async (id: string) => {
    try {
      await api.post(`/leave/${id}/cancel`);
      toast('Request cancelled');
      mine.reload();
    } catch (e) {
      toast(errText(e), 'bad');
    }
  };
  return (
    <div>
      <PageHeader eyebrow="Staff" title="Leave" description="Request time off, see what you have left this year and, for leaders, approve requests." actions={(d.staffId || manager) && <Button onClick={() => setForm(true)}><Plus className="h-4 w-4" /> Request leave</Button>} />
      <div className="space-y-6">
        {manager && <LeaveQueue onChange={mine.reload} />}
        {d.staffId ? (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {shown.map((b) => (
                <div key={b.kind} className="card p-4">
                  <p className="caption-4 text-ink-soft">{b.label} {d.year}</p>
                  <p className="heading-6 mt-1 tabular-nums">{b.remaining}<span className="body-6 text-ink-faint"> / {b.entitled} days left</span></p>
                  <p className="caption-5 mt-1 text-ink-faint">{b.used} used{b.pending ? ` · ${b.pending} pending` : ''}</p>
                </div>
              ))}
            </div>
            <Card title="My requests">
              {d.requests.length === 0 ? (
                <div className="p-5"><EmptyState icon={<CalendarBlank className="h-6 w-6" />} title="No leave requests yet" description="When you request leave it shows here with its status." /></div>
              ) : (
                <ul className="divide-y divide-surface-line">
                  {d.requests.map((r) => (
                    <li key={r.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="font-medium">{kindLabel(r.kind)} · {dateRange(r.startsOn, r.endsOn)}</p>
                        <p className="caption-4 text-ink-soft">{r.workingDays} working day{r.workingDays === 1 ? '' : 's'}{r.reason ? ` · ${r.reason}` : ''}{r.decisionNote ? ` · “${r.decisionNote}”` : ''}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge tone={statusTone(r.status)}>{r.status}</Badge>
                        {(r.status === 'pending' || (r.status === 'approved' && r.startsOn > schoolToday())) && <Button size="sm" variant="ghost" onClick={() => cancel(r.id)}>Cancel</Button>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </>
        ) : (
          !manager && <EmptyState title="No staff record" description="Your account is not linked to a staff record, so you cannot request leave here." />
        )}
        {manager && <WhosAway />}
      </div>
      {form && <LeaveForm manager={manager} hasOwn={!!d.staffId} balances={d.balances} onClose={() => setForm(false)} onSaved={() => { setForm(false); mine.reload(); }} />}
    </div>
  );
}

function LeaveForm({ manager, hasOwn, balances, onClose, onSaved }: { manager: boolean; hasOwn: boolean; balances: Balance[]; onClose: () => void; onSaved: () => void }) {
  const staff = useApi<{ id: string; name: string }[]>(manager ? '/leave/staff' : null);
  const [v, setV] = useState({ kind: 'annual', startsOn: schoolToday(), endsOn: schoolToday(), reason: '', staffId: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const toast = useToast();
  const days = workingDaysBetween(v.startsOn, v.endsOn);
  const bal = !v.staffId ? balances.find((b) => b.kind === v.kind) : undefined;
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post('/leave', { kind: v.kind, startsOn: v.startsOn, endsOn: v.endsOn, reason: v.reason || undefined, staffId: v.staffId || undefined });
      toast('Leave request sent');
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Request leave">
      <div className="space-y-4">
        {err instanceof ApiError && <Alert tone="bad">{err.message}</Alert>}
        {manager && (
          <Field label="For" hint="Leaders can record leave for a colleague.">
            <Select value={v.staffId} onChange={(e) => setV({ ...v, staffId: e.target.value })}>
              {hasOwn && <option value="">Myself</option>}
              {!hasOwn && <option value="">Choose a staff member</option>}
              {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Kind of leave" error={fieldError(err, 'kind')}>
          <Select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="First day" error={fieldError(err, 'startsOn')}><Input type="date" value={v.startsOn} onChange={(e) => setV({ ...v, startsOn: e.target.value, endsOn: v.endsOn < e.target.value ? e.target.value : v.endsOn })} /></Field>
          <Field label="Last day" error={fieldError(err, 'endsOn')}><Input type="date" value={v.endsOn} min={v.startsOn} onChange={(e) => setV({ ...v, endsOn: e.target.value })} /></Field>
        </div>
        <p className="caption-4 text-ink-soft">{days} working day{days === 1 ? '' : 's'} (weekends not counted){bal && bal.remaining !== null ? ` · ${bal.remaining - bal.pending} ${bal.label.toLowerCase()} days available` : ''}</p>
        <Field label="Reason (optional)"><Input value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} maxLength={500} placeholder="e.g. Family wedding" /></Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy} disabled={!days || (!hasOwn && !v.staffId)}>Send request</Button>
        </div>
      </div>
    </Modal>
  );
}

function LeaveQueue({ onChange }: { onChange: () => void }) {
  const { data, error, reload } = useApi<LeaveReq[]>('/leave/requests?status=pending');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const decide = async (r: LeaveReq, decision: 'approve' | 'decline') => {
    setBusy(r.id);
    try {
      await api.post(`/leave/${r.id}/decide`, { decision, note: notes[r.id] || undefined });
      toast(`${r.staffName}'s leave ${decision === 'approve' ? 'approved' : 'declined'}. They have been told.`);
      reload();
      onChange();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card title={data ? (data.length ? `${data.length} request${data.length === 1 ? '' : 's'} waiting for you` : 'No requests waiting') : 'Requests waiting'}>
      {!data ? <Spinner /> : data.length === 0 ? null : (
        <ul className="divide-y divide-surface-line">
          {data.map((r) => (
            <li key={r.id} className="space-y-2 px-5 py-4">
              <div className="flex items-start gap-3">
                <Avatar name={r.staffName} size={32} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.staffName} · {kindLabel(r.kind)}</p>
                  <p className="caption-4 text-ink-soft">{dateRange(r.startsOn, r.endsOn)} · {r.workingDays} working day{r.workingDays === 1 ? '' : 's'}{r.reason ? ` · ${r.reason}` : ''}</p>
                  {r.balance && r.balance.entitled !== null && <p className="caption-5 text-ink-faint">{r.balance.used} of {r.balance.entitled} days used this year</p>}
                </div>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input placeholder="Note to the staff member (optional)" value={notes[r.id] ?? ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} className="h-8 text-xs" />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => decide(r, 'approve')} loading={busy === r.id}>Approve</Button>
                  <Button size="sm" variant="secondary" onClick={() => decide(r, 'decline')} disabled={busy === r.id}>Decline</Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function WhosAway() {
  const { data, error, reload } = useApi<{ from: string; to: string; items: LeaveReq[] }>('/leave/away?days=30');
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <Card title="Who's away in the next 30 days" subtitle={data ? `${fmtDate(data.from)} to ${fmtDate(data.to)}` : undefined}>
      {!data ? <Spinner /> : data.items.length === 0 ? (
        <div className="p-5"><EmptyState icon={<Users className="h-6 w-6" />} title="Nobody is away" description="No approved or pending leave in the next 30 days." /></div>
      ) : (
        <ul className="divide-y divide-surface-line">
          {data.items.map((r) => (
            <li key={r.id} className="flex items-center gap-3 px-5 py-3">
              <Avatar name={r.staffName} size={28} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{r.staffName}</p>
                <p className="caption-5 text-ink-soft">{kindLabel(r.kind)} · {dateRange(r.startsOn, r.endsOn)}</p>
              </div>
              <Badge tone={statusTone(r.status)}>{r.status === 'approved' ? 'Away' : 'Pending'}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───────────────────────── Attendance corrections
type Correction = { id: string; studentName: string; admissionNo: string; className: string | null; date: string; fromStatus: string | null; toStatus: string; reason: string; status: string; requestedBy: string | null; decidedBy: string | null; decisionNote: string | null; createdAt: string };
const MARKS = ['present', 'late', 'absent', 'excused'];
const markLabel = (s: string | null) => (s ? s[0].toUpperCase() + s.slice(1) : 'Not marked');

export function CorrectionsPage() {
  const { data, error, reload } = useApi<{ canReview: boolean; items: Correction[] }>('/attendance/corrections');
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const pending = data.items.filter((i) => i.status === 'pending');
  const history = data.items.filter((i) => i.status !== 'pending');
  const decide = async (c: Correction, decision: 'approve' | 'decline') => {
    setBusy(c.id);
    try {
      await api.post(`/attendance/corrections/${c.id}/decide`, { decision });
      toast(decision === 'approve' ? `Register updated: ${c.studentName} is now ${c.toStatus}` : 'Correction declined');
      reload();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div>
      <PageHeader eyebrow="Attendance" title="Register corrections" description={data.canReview ? say('Review changes teachers have asked for. Your own corrections apply straight away.') : say('Ask for a learner’s mark to be changed. A school leader reviews it before the register changes.')} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <CorrectionForm leader={data.canReview} onSaved={reload} />
        <div className="space-y-6">
          <Card title={data.canReview ? (pending.length ? `${pending.length} waiting for review` : 'Nothing waiting for review') : pending.length ? `${pending.length} waiting for review` : 'No requests waiting'}>
            {pending.length === 0 ? (
              <div className="p-5"><EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="All clear" description="No corrections are waiting." /></div>
            ) : (
              <ul className="divide-y divide-surface-line">
                {pending.map((c) => (
                  <li key={c.id} className="space-y-2 px-5 py-4">
                    <CorrectionLine c={c} />
                    {data.canReview && (
                      <div className="flex gap-2">
                        <Button size="sm" onClick={() => decide(c, 'approve')} loading={busy === c.id}>Approve and update register</Button>
                        <Button size="sm" variant="secondary" onClick={() => decide(c, 'decline')} disabled={busy === c.id}>Decline</Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="History">
            {history.length === 0 ? <p className="caption-4 p-5 text-ink-soft">No corrections yet.</p> : (
              <ul className="divide-y divide-surface-line">
                {history.map((c) => <li key={c.id} className="px-5 py-3"><CorrectionLine c={c} /></li>)}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

function CorrectionLine({ c }: { c: Correction }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{c.studentName}</p>
        <span className="caption-5 text-ink-faint">{c.className} · {fmtDate(c.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
        <Badge tone={statusTone(c.status)}>{c.status}</Badge>
      </div>
      <p className="caption-4 mt-0.5 text-ink-soft">{markLabel(c.fromStatus)} → <span className="font-semibold text-ink">{markLabel(c.toStatus)}</span> · {c.reason}</p>
      <p className="caption-5 text-ink-faint">Asked by {c.requestedBy ?? 'someone'}{c.decidedBy && c.status !== 'pending' ? ` · ${c.status} by ${c.decidedBy}` : ''}{c.decisionNote ? ` · “${c.decisionNote}”` : ''}</p>
    </div>
  );
}

function CorrectionForm({ leader, onSaved }: { leader: boolean; onSaved: () => void }) {
  const classes = useApi<{ id: string; name: string }[]>('/attendance/corrections/classes');
  const [classId, setClassId] = useState('');
  const [date, setDate] = useState(schoolToday());
  const [studentId, setStudentId] = useState('');
  const [toStatus, setToStatus] = useState('present');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const toast = useToast();
  useEffect(() => {
    if (!classId && classes.data?.length) setClassId(classes.data[0].id);
  }, [classes.data, classId]);
  const marks = useApi<{ id: string; name: string; admissionNo: string; status: string | null; pendingCorrection: boolean }[]>(classId && date ? `/attendance/corrections/marks?classId=${classId}&date=${date}` : null);
  const learner = useMemo(() => marks.data?.find((m) => m.id === studentId), [marks.data, studentId]);

  if (classes.error) return <ErrorState error={classes.error} onRetry={classes.reload} />;
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ applied: boolean }>('/attendance/corrections', { studentId, date, toStatus, reason });
      toast(r.applied ? 'Register corrected' : 'Correction sent for review');
      setReason('');
      setStudentId('');
      marks.reload();
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={leader ? 'Correct a mark' : 'Ask for a correction'} subtitle={leader ? 'Applies immediately and is recorded in the audit log.' : say('Only for classes you teach.')}>
      {!classes.data ? <Spinner /> : classes.data.length === 0 ? (
        <div className="p-5"><EmptyState icon={<ClipboardList className="h-6 w-6" />} title={say('No classes')} description={say('You are not assigned to any class yet.')} /></div>
      ) : (
        <div className="space-y-4 p-5">
          {err instanceof ApiError && <Alert tone="bad">{err.message}</Alert>}
          <div className="grid grid-cols-2 gap-3">
            <Field label={say('Class')}><Select value={classId} onChange={(e) => { setClassId(e.target.value); setStudentId(''); }}>{classes.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Date" error={fieldError(err, 'date')}><Input type="date" value={date} max={schoolToday()} onChange={(e) => { setDate(e.target.value || schoolToday()); setStudentId(''); }} /></Field>
          </div>
          <Field label={say('Learner')}>
            <Select value={studentId} onChange={(e) => setStudentId(e.target.value)} disabled={!marks.data}>
              <option value="">{marks.loading ? 'Loading…' : say('Choose a learner')}</option>
              {marks.data?.map((m) => <option key={m.id} value={m.id} disabled={m.pendingCorrection}>{m.name} · {markLabel(m.status)}{m.pendingCorrection ? ' (waiting for review)' : ''}</option>)}
            </Select>
          </Field>
          {learner && <p className="caption-4 text-ink-soft">Currently: <span className="font-semibold text-ink">{markLabel(learner.status)}</span></p>}
          <Field label="Change to" error={fieldError(err, 'toStatus')}>
            <div className="grid grid-cols-4 gap-2">
              {MARKS.map((s) => (
                <button key={s} type="button" onClick={() => setToStatus(s)} disabled={learner?.status === s} className={clsx('h-11 rounded-xl border text-sm font-semibold transition duration-300 ease-out disabled:opacity-40', toStatus === s ? 'border-brand bg-brand text-white' : 'border-surface-line bg-white text-ink-soft')}>{markLabel(s)}</button>
              ))}
            </div>
          </Field>
          <Field label="Reason" error={fieldError(err, 'reason')}><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Arrived late after the register was taken" /></Field>
          <Button className="w-full" onClick={submit} loading={busy} disabled={!studentId || reason.trim().length < 3 || learner?.status === toStatus}>{leader ? 'Correct the register' : 'Send for review'}</Button>
        </div>
      )}
    </Card>
  );
}

// ───────────────────────── Dashboard card
type TodayLesson = { id: string; className: string; subjectName: string; room: string | null; periodName: string; startsAt: string; endsAt: string; isCover: boolean; coveringFor: string | null; coveredBy: string | null };

/** The signed-in teacher's lessons today (with cover duties), current/next highlighted. Safe for any user. */
export function TodayTimetableCard() {
  const { can } = useAuth();
  const allowed = can('timetable.view', 'timetable.manage');
  const { data, error } = useApi<{ date: string; weekday: number; hasTimetable: boolean; lessons: TodayLesson[] }>(allowed ? '/timetable/today' : null, { live: true });
  const now = useSchoolMinutes();
  const link = <Link to="/app/timetable" className="text-xs font-medium text-brand">Full timetable →</Link>;
  if (!allowed) return null;
  if (error) return <Card title="Today's lessons"><p className="caption-4 p-5 text-ink-soft">Your timetable could not be loaded right now.</p></Card>;
  if (!data) return <Card title="Today's lessons"><div className="p-5"><Spinner /></div></Card>;
  if (!data.hasTimetable) return <Card title="Today's lessons" action={link}><p className="caption-4 p-5 text-ink-soft">You have no timetabled lessons.</p></Card>;
  if (data.weekday > 5 || !data.lessons.length) return <Card title="Today's lessons" action={link}><p className="caption-4 p-5 text-ink-soft">{data.weekday > 5 ? 'No lessons today. Enjoy the weekend.' : 'No lessons for you today.'}</p></Card>;
  const current = data.lessons.find((l) => now >= mins(l.startsAt) && now < mins(l.endsAt));
  const next = current ? null : data.lessons.find((l) => mins(l.startsAt) > now);
  const done = data.lessons.filter((l) => mins(l.endsAt) <= now).length;
  return (
    <Card title="Today's lessons" subtitle={`${data.lessons.length} lesson${data.lessons.length === 1 ? '' : 's'}${done ? ` · ${done} done` : ''}`} action={link}>
      <ul className="divide-y divide-surface-line">
        {data.lessons.map((l) => {
          const isCur = l === current, isNext = l === next, past = mins(l.endsAt) <= now;
          return (
            <li key={`${l.id}:${l.isCover}`} className={clsx('flex items-center gap-3 px-5 py-2.5', isCur && 'bg-brand-soft', past && 'opacity-60')}>
              <div className="w-12 shrink-0 text-xs tabular-nums text-ink-soft">{l.startsAt}</div>
              <span className={clsx('h-8 w-1 shrink-0 rounded-full border', l.isCover ? 'border-brand bg-brand' : subjectColour(l.subjectName))} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{l.subjectName} · {l.className}</p>
                <p className="caption-5 truncate text-ink-soft">{l.periodName}{l.room ? ` · ${l.room}` : ''}{l.isCover ? ` · cover for ${l.coveringFor ?? 'a colleague'}` : ''}{l.coveredBy ? ` · covered by ${l.coveredBy}` : ''}</p>
              </div>
              {isCur ? <Badge tone="brand">Now</Badge> : isNext ? <Badge tone="neutral">Next</Badge> : l.isCover ? <Badge tone="warn">Cover</Badge> : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
