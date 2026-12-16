import { say } from '../lib/say';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Notebook, Printer, PaperPlaneTilt, LinkSimple, Exam, Trash, PencilSimple, MagicWand, Confetti, ArrowCounterClockwise, Student } from '@phosphor-icons/react';
import { ArrowLeft, Check, CheckCheck, ChevronRight, Clock, MapPin, Plus, Users, CalendarClock, Lock } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTerms } from '../lib/terms';
import { fmtDate } from '../lib/format';
import { tr, useT, type Key } from '../lib/i18n';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Progress, Select, Skeleton, Spinner, useToast, type Tone } from '../components/ui';

/**
 * Homework & assignments, and the exam timetable.
 *   Teachers: "To mark" queue, set work, a phone-first roster for quick marking and paper ticks.
 *   Learners: due soon / overdue / done, with big friendly cards for younger learners.
 *   Parents: per child, what's due, what's missing and the teacher's feedback.
 *   Exams: sessions, papers, clash-checked invigilation, a suggested draft and a printable timetable.
 */

// ════════════════ Types
type Kind = 'homework' | 'assignment' | 'project' | 'reading' | 'practical' | 'cat';
type Status = 'not_started' | 'submitted' | 'late' | 'returned' | 'missing';
type Grading = 'none' | 'score' | 'level';
interface Resource { title: string; url: string }
interface Hw {
  id: string; classId: string; className: string; stage: string; subjectId: string; subjectName: string; teacherId: string | null; teacherName: string | null;
  kind: Kind; title: string; instructions: string | null; setOn: string; dueOn: string; dueTime: string; grading: Grading; maxScore: number | null;
  submissionType: 'online' | 'paper'; resources: Resource[]; status: 'open' | 'closed';
}
interface HwCounts extends Hw { learners: number; handedIn: number; toMark: number; returned: number; late: number; missing: number; overdue: boolean }
interface PortalItem extends Omit<Hw, 'status'> { status: Status; submittedAt: string | null; isLate: boolean; onPaper: boolean; returnedAt: string | null; answer: string | null; link: string | null; score: number | null; level: string | null; feedback: string | null; hwStatus?: string }
interface PortalLearner { id: string; firstName: string; lastName: string; classId: string | null; className: string | null; stage: string | null; relation: 'guardian' | 'self'; young: boolean; canSubmit: boolean; items: PortalItem[]; counts: { dueSoon: number; overdue: number; done: number; feedback: number } }
interface Mine { today: string; now: string; learners: PortalLearner[] }
interface Pair { classId: string; className: string; stage: string; subjectId: string; subjectName: string; mine: boolean }
interface Meta { pairs: Pair[]; kinds: { key: Kind; label: string }[]; levels: { code: string; label: string }[]; canSet: boolean; leader: boolean; seesAll: boolean; today: string; now: string }
interface RosterRow { studentId: string; firstName: string; lastName: string; admissionNo: string; answer: string | null; link: string | null; onPaper: boolean; submittedAt: string | null; isLate: boolean; score: number | null; level: string | null; feedback: string | null; markedAt: string | null; returnedAt: string | null; submittedBy: string | null; byGuardian: boolean; status: Status }

// ════════════════ Words, emoji and dates
export const KIND_LABEL: Record<Kind, string> = { homework: 'Homework', assignment: 'Assignment', project: 'Project', reading: 'Reading', practical: 'Practical task', cat: 'CAT' };
const KIND_EMOJI: Record<Kind, string> = { homework: '📝', assignment: '📄', project: '🛠️', reading: '📖', practical: '🔧', cat: '⏱️' };
const SUBJECT_EMOJI: [RegExp, string][] = [
  [/math|calculus|statistic|discrete/i, '🔢'], [/english|literature|language/i, '📖'], [/kiswahili/i, '🗣️'], [/science|biology|chemistry|physics/i, '🔬'],
  [/social|history|geography|citizen/i, '🌍'], [/art|music|creative|theatre/i, '🎨'], [/sport|physical|games|movement/i, '⚽'],
  [/religio|cre|ire/i, '🙏'], [/agri|nutrition/i, '🌱'], [/computer|ict|digital|informatics|programming|software/i, '💻'], [/electric|mechanic|plumb|weld|motor|build/i, '🔧'],
  [/business|account|commerce/i, '📊'],
];
const emojiFor = (subject: string) => SUBJECT_EMOJI.find(([re]) => re.test(subject))?.[1] ?? '📚';

const STATUS: Record<Status, { label: string; kid: string; tone: Tone }> = {
  not_started: { label: 'To do', kid: 'To do ✏️', tone: 'neutral' },
  submitted: { label: 'Handed in', kid: 'Handed in ✅', tone: 'brand' },
  late: { label: 'Handed in late', kid: 'Handed in (a bit late)', tone: 'warn' },
  returned: { label: 'Marked', kid: 'Marked ⭐', tone: 'ok' },
  missing: { label: 'Missing', kid: 'Not handed in yet', tone: 'bad' },
};
const KID_LEVEL: Record<string, Key> = { EE: 'kid.EE', ME: 'kid.ME', AE: 'kid.AE', BE: 'kid.BE' };
/** Status words in the active language (STATUS keeps the tones). */
const statusText = (status: Status, kid?: boolean) => tr(`hws.${status}${kid ? '.kid' : ''}` as Key);
const kindLabel = (kind: Kind) => tr(`hwk.${kind}` as Key);
const LEVEL_TONE: Record<string, Tone> = { EE: 'ok', ME: 'brand', AE: 'warn', BE: 'bad' };

const dayDiff = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
const weekday = (d: string) => fmtDate(d, { weekday: 'long' });
const shortDay = (d: string) => fmtDate(d, { weekday: 'short', day: 'numeric', month: 'short' });

/** "Due tomorrow 📚", "Due today at 17:00", "Due Friday", "Was due Tue 3 Dec". */
export function dueText(dueOn: string, dueTime: string, today: string, kid = false) {
  const d = dayDiff(today, dueOn);
  const at = dueTime && dueTime !== '23:59' && dueTime !== '08:00' ? tr('hw.at', { time: dueTime }) : '';
  if (d < 0) return d === -1 ? tr('hw.wasDueYesterday') : tr('hw.wasDue', { day: shortDay(dueOn) });
  if (d === 0) return `${tr('hw.dueToday', { at })}${kid ? ' ⏰' : ''}`;
  if (d === 1) return `${tr('hw.dueTomorrow', { at })}${kid ? ' 📚' : ''}`;
  if (d < 7) return tr('hw.dueDay', { day: weekday(dueOn), at });
  return tr('hw.dueDay', { day: shortDay(dueOn), at: '' });
}

function StatusBadge({ status, kid }: { status: Status; kid?: boolean }) {
  return <Badge tone={STATUS[status].tone}>{statusText(status, kid)}</Badge>;
}

function gradeText(item: { score: number | null; level: string | null; maxScore: number | null }, kid?: boolean) {
  if (item.score != null) return `${item.score}${item.maxScore ? `/${item.maxScore}` : ''}`;
  if (item.level) return kid ? (KID_LEVEL[item.level.slice(0, 2)] ? tr(KID_LEVEL[item.level.slice(0, 2)]) : item.level) : item.level;
  return null;
}

/** Instructions in "markdown-light": paragraphs, - bullets, 1. numbers, **bold** and bare links. */
export function RichText({ text, className }: { text: string | null; className?: string }) {
  if (!text) return null;
  const inline = (s: string, key: number) => {
    const parts = s.split(/(\*\*[^*]+\*\*|https?:\/\/[^\s)]+)/g).filter(Boolean);
    return (
      <Fragment key={key}>
        {parts.map((p, i) =>
          p.startsWith('**') ? <strong key={i} className="font-semibold">{p.slice(2, -2)}</strong>
          : /^https?:\/\//.test(p) ? <a key={i} href={p} target="_blank" rel="noreferrer noopener" className="break-all font-medium text-brand underline-offset-2 hover:underline">{p}</a>
          : <Fragment key={i}>{p}</Fragment>,
        )}
      </Fragment>
    );
  };
  const blocks: ReactNode[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    if (/^\s*[-*•]\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l)) {
      const ordered = /^\s*\d/.test(l);
      const items: string[] = [];
      while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/).test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ''));
      const Tag = ordered ? 'ol' : 'ul';
      blocks.push(<Tag key={i} className={clsx('my-2 space-y-1 pl-5', ordered ? 'list-decimal' : 'list-disc')}>{items.map((it, k) => <li key={k}>{inline(it, k)}</li>)}</Tag>);
    } else if (l.trim()) {
      const para: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) para.push(lines[i++]);
      blocks.push(<p key={i} className="my-2 [text-wrap:pretty]">{para.map((p, k) => <Fragment key={k}>{k > 0 && <br />}{inline(p, k)}</Fragment>)}</p>);
    } else i++;
  }
  return <div className={clsx('body-6 text-ink', className)}>{blocks}</div>;
}

function Segmented<T extends string>({ value, onChange, options, className }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; className?: string }) {
  return (
    <div className={clsx('flex flex-wrap gap-1 rounded-xl bg-navy/5 p-1', className)} role="radiogroup">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={clsx('min-h-[36px] flex-1 whitespace-nowrap rounded-lg px-3 text-sm font-medium transition duration-300 ease-out', value === o.value ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Chip({ active, onClick, children, tone = 'brand' }: { active: boolean; onClick: () => void; children: ReactNode; tone?: 'brand' | 'bad' }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={clsx('inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition duration-300 ease-out',
        active ? (tone === 'bad' ? 'bg-bad text-white' : 'bg-brand text-white') : 'bg-white text-ink-soft shadow-card hover:text-ink')}>
      {children}
    </button>
  );
}

/** Who is looking: portal users (parents and learners) get the family view. */
function usePortalMode() {
  const { me, can } = useAuth();
  const dash = me?.activeRole?.dashboard;
  const staff = can('homework.manage', 'students.view');
  return { portal: dash === 'parent' || dash === 'student' || (!staff && can('children.view', 'self.view')), staff };
}

// ════════════════ /app/homework
export function HomeworkPage() {
  const { portal } = usePortalMode();
  return portal ? <FamilyHomework /> : <StaffHomework />;
}

// ──────────────── Staff
function StaffHomework() {
  const t = useTerms();
  const { can } = useAuth();
  const meta = useApi<Meta>('/homework/meta');
  const list = useApi<{ now: string; items: HwCounts[] }>('/homework');
  const [tab, setTab] = useState<'mark' | 'due' | 'all'>('mark');
  const [classId, setClassId] = useState('');
  const [openSet, setOpenSet] = useState(false);
  const today = meta.data?.today ?? list.data?.now.slice(0, 10) ?? '';

  const items = list.data?.items ?? [];
  const filtered = items.filter((h) => !classId || h.classId === classId);
  const toMark = filtered.filter((h) => h.toMark > 0).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  const due = filtered.filter((h) => h.dueOn >= today && h.status === 'open').sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.dueTime.localeCompare(b.dueTime));
  const shown = tab === 'mark' ? toMark : tab === 'due' ? due : filtered;
  const classes = useMemo(() => [...new Map(items.map((h) => [h.classId, h.className])).entries()].sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true })), [items]);
  const totals = { toMark: filtered.reduce((s, h) => s + h.toMark, 0), missing: filtered.filter((h) => h.status === 'open').reduce((s, h) => s + h.missing, 0), open: due.length };

  useEffect(() => {
    if (list.data && tab === 'mark' && !toMark.length) setTab('due');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.data]);

  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (!list.data || !meta.data) return <Spinner />;
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={meta.data.seesAll && !meta.data.canSet ? 'Across the school' : 'Teaching'}
        title={say('homework') === 'homework' ? 'Homework & assignments' : say('Homework')}
        description="Set work, see who handed it in, give feedback."
        actions={
          <>
            {can('exams.manage', 'timetable.view') && <Link to="/app/exams"><Button variant="secondary"><Exam className="h-4 w-4" /> Exam timetable</Button></Link>}
            {meta.data.canSet && <Button onClick={() => setOpenSet(true)}><Plus className="h-4 w-4" /> Set work</Button>}
          </>
        }
      />
      <div className="grid grid-cols-3 gap-3">
        <MiniStat label="To mark" value={totals.toMark} tone={totals.toMark ? 'brand' : undefined} onClick={() => setTab('mark')} />
        <MiniStat label="Missing" value={totals.missing} tone={totals.missing ? 'bad' : undefined} onClick={() => setTab('all')} />
        <MiniStat label="Open" value={totals.open} onClick={() => setTab('due')} />
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented value={tab} onChange={setTab} className="sm:w-auto" options={[
          { value: 'mark', label: <>To mark{toMark.length > 0 && <span className="ml-1 rounded-full bg-brand px-1.5 text-xs text-white">{toMark.length}</span>}</> },
          { value: 'due', label: 'Due soon' },
          { value: 'all', label: 'All work' },
        ]} />
        {classes.length > 1 && (
          <Select value={classId} onChange={(e) => setClassId(e.target.value)} className="sm:w-56" aria-label={`Filter by ${t.klass}`}>
            <option value="">All {t.classes}</option>
            {classes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select>
        )}
      </div>
      {shown.length ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {shown.map((h) => <HwRow key={h.id} h={h} today={today} />)}
        </div>
      ) : (
        <div className="card">
          <EmptyState
            icon={tab === 'mark' ? <CheckCheck /> : <Notebook />}
            title={tab === 'mark' ? 'All caught up 🎉' : tab === 'due' ? 'Nothing due right now' : 'No work set yet'}
            description={tab === 'mark' ? 'Nothing is waiting for marking. New hand-ins appear here.' : meta.data.canSet ? `Set homework, an assignment or a project for a ${t.klass} you teach.` : undefined}
            action={meta.data.canSet && tab !== 'mark' ? <Button onClick={() => setOpenSet(true)}><Plus className="h-4 w-4" /> Set work</Button> : undefined}
          />
        </div>
      )}
      {openSet && <SetWorkModal meta={meta.data} onClose={() => setOpenSet(false)} onSaved={() => { setOpenSet(false); list.reload(); }} />}
    </div>
  );
}

function MiniStat({ label, value, tone, onClick }: { label: string; value: number; tone?: 'brand' | 'bad'; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} className="card p-3 text-left transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop sm:p-4">
      <p className={clsx('text-2xl font-semibold tabular-nums', tone === 'brand' && 'text-brand', tone === 'bad' && 'text-bad')}>{value}</p>
      <p className="caption-5 text-ink-soft">{label}</p>
    </button>
  );
}

function HwRow({ h, today }: { h: HwCounts; today: string }) {
  const pctIn = h.learners ? Math.round((100 * h.handedIn) / h.learners) : 0;
  return (
    <Link to={`/app/homework/${h.id}`} className="card group flex gap-3 p-4 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-sky-soft text-xl" aria-hidden>{emojiFor(h.subjectName)}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-start justify-between gap-2">
          <span className="min-w-0">
            <span className="block truncate font-semibold">{h.title}</span>
            <span className="block truncate text-xs text-ink-soft">{h.className} · {h.subjectName} · {say(KIND_LABEL[h.kind])}</span>
          </span>
          <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-ink-faint transition group-hover:translate-x-0.5" />
        </span>
        <span className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className={clsx('inline-flex items-center gap-1 text-xs font-medium', h.overdue ? 'text-ink-soft' : dayDiff(today, h.dueOn) <= 1 ? 'text-brand' : 'text-ink-soft')}>
            <Clock className="h-3.5 w-3.5" /> {dueText(h.dueOn, h.dueTime, today)}
          </span>
          {h.status === 'closed' && <Badge><Lock className="h-3 w-3" /> Closed</Badge>}
          {h.submissionType === 'paper' && <Badge>On paper</Badge>}
          {h.toMark > 0 && <Badge tone="brand">{h.toMark} to mark</Badge>}
          {h.missing > 0 && h.status === 'open' && <Badge tone="bad">{h.missing} missing</Badge>}
        </span>
        <span className="mt-2.5 flex items-center gap-2">
          <span className="flex-1"><Progress value={pctIn} tone={pctIn >= 80 ? 'ok' : h.overdue && pctIn < 60 ? 'warn' : 'brand'} /></span>
          <span className="shrink-0 text-xs tabular-nums text-ink-soft">{h.handedIn}/{h.learners} in</span>
        </span>
      </span>
    </Link>
  );
}

// ──────────────── Set / edit work
interface Draft { kind: Kind; title: string; instructions: string; subjectId: string; classIds: string[]; setOn: string; dueOn: string; dueTime: string; grading: Grading; maxScore: string; submissionType: 'online' | 'paper'; resources: Resource[] }

function SetWorkModal({ meta, onClose, onSaved, edit }: { meta: Meta; onClose: () => void; onSaved: (h?: Hw) => void; edit?: Hw }) {
  const t = useTerms();
  const toast = useToast();
  const subjects = useMemo(() => [...new Map(meta.pairs.map((p) => [p.subjectId, p.subjectName])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [meta.pairs]);
  const mineFirst = meta.pairs.find((p) => p.mine) ?? meta.pairs[0];
  const tomorrow = (() => {
    const d = new Date(meta.today + 'T00:00:00Z');
    do d.setUTCDate(d.getUTCDate() + 1);
    while ([0, 6].includes(d.getUTCDay()));
    return d.toISOString().slice(0, 10);
  })();
  const [f, setF] = useState<Draft>(() =>
    edit
      ? { kind: edit.kind, title: edit.title, instructions: edit.instructions ?? '', subjectId: edit.subjectId, classIds: [edit.classId], setOn: edit.setOn, dueOn: edit.dueOn, dueTime: edit.dueTime, grading: edit.grading, maxScore: edit.maxScore ? String(edit.maxScore) : '', submissionType: edit.submissionType, resources: edit.resources }
      : { kind: 'homework', title: '', instructions: '', subjectId: mineFirst?.subjectId ?? '', classIds: mineFirst ? [mineFirst.classId] : [], setOn: meta.today, dueOn: tomorrow, dueTime: '08:00', grading: 'none', maxScore: '', submissionType: 'online', resources: [] },
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const classOptions = meta.pairs.filter((p) => p.subjectId === f.subjectId);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setF((x) => ({ ...x, [k]: v }));

  const save = async () => {
    setBusy(true);
    setErr(null);
    const payload = {
      kind: f.kind, title: f.title, instructions: f.instructions || null, setOn: f.setOn, dueOn: f.dueOn, dueTime: f.dueTime, grading: f.grading,
      maxScore: f.grading === 'score' ? Number(f.maxScore) || null : null, submissionType: f.submissionType, resources: f.resources.filter((r) => r.url.trim()),
    };
    try {
      if (edit) {
        const h = await api.patch<Hw>(`/homework/${edit.id}`, payload);
        toast('Changes saved');
        onSaved(h);
      } else {
        const r = await api.post<{ items: Hw[] }>('/homework', { ...payload, subjectId: f.subjectId, classIds: f.classIds });
        toast(r.items.length > 1 ? `Set for ${r.items.length} ${t.classes}` : `Set for ${r.items[0].className}`);
        onSaved(r.items[0]);
      }
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={edit ? 'Edit work' : 'Set work'} wide>
      <div className="space-y-4">
        {err instanceof ApiError && !err.fields && <Alert tone="bad">{err.message}</Alert>}
        <Segmented value={f.kind} onChange={(v) => set('kind', v)} options={meta.kinds.map((k) => ({ value: k.key, label: <span className="text-xs sm:text-sm">{KIND_EMOJI[k.key]} {k.label}</span> }))} />
        {!edit && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.Subject} error={fieldError(err, 'subjectId')}>
              <Select value={f.subjectId} onChange={(e) => { const s = e.target.value; setF((x) => ({ ...x, subjectId: s, classIds: meta.pairs.filter((p) => p.subjectId === s).slice(0, 1).map((p) => p.classId) })); }}>
                {subjects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </Select>
            </Field>
            <Field label={classOptions.length > 1 ? `${t.Classes} (choose one or more)` : t.Class} error={fieldError(err, 'classIds')}>
              <div className="flex flex-wrap gap-2">
                {classOptions.map((p) => (
                  <Chip key={p.classId} active={f.classIds.includes(p.classId)} onClick={() => set('classIds', f.classIds.includes(p.classId) ? f.classIds.filter((x) => x !== p.classId) : [...f.classIds, p.classId])}>
                    {f.classIds.includes(p.classId) && <Check className="h-3.5 w-3.5" />}{p.className}
                  </Chip>
                ))}
              </div>
            </Field>
          </div>
        )}
        <Field label="Title" error={fieldError(err, 'title')}>
          <Input value={f.title} onChange={(e) => set('title', e.target.value)} maxLength={160} placeholder={f.kind === 'reading' ? say('e.g. Read chapter 4 of the class reader') : 'e.g. Fractions: page 42, questions 1 to 10'} autoFocus />
        </Field>
        <Field label="Instructions" hint="Start a line with - for a list, 1. for steps, and wrap words in **stars** for bold." error={fieldError(err, 'instructions')}>
          <textarea className="input min-h-[110px]" value={f.instructions} onChange={(e) => set('instructions', e.target.value)} maxLength={5000} placeholder="What to do, how to present it and what to bring." />
        </Field>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="Set on"><Input type="date" value={f.setOn} onChange={(e) => set('setOn', e.target.value)} /></Field>
          <Field label="Due on" error={fieldError(err, 'dueOn')}><Input type="date" value={f.dueOn} min={f.setOn} onChange={(e) => set('dueOn', e.target.value)} /></Field>
          <Field label="Due by" className="col-span-2 sm:col-span-1"><Input type="time" value={f.dueTime} onChange={(e) => set('dueTime', e.target.value)} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="How it’s handed in">
            <Segmented value={f.submissionType} onChange={(v) => set('submissionType', v)} options={[{ value: 'online', label: 'Online' }, { value: 'paper', label: 'On paper' }]} />
          </Field>
          <Field label="Marking" error={fieldError(err, 'maxScore')}>
            <Segmented value={f.grading} onChange={(v) => set('grading', v)} options={[{ value: 'none', label: 'Feedback' }, { value: 'score', label: 'Score' }, { value: 'level', label: 'Level' }]} />
          </Field>
        </div>
        {f.grading === 'score' && (
          <Field label="Out of" error={fieldError(err, 'maxScore')} className="max-w-[160px]"><Input type="number" inputMode="numeric" min={1} value={f.maxScore} onChange={(e) => set('maxScore', e.target.value)} placeholder="e.g. 20" /></Field>
        )}
        {f.grading === 'level' && <p className="caption-5 text-ink-soft">Marked with the school’s rubric: {meta.levels.map((l) => l.code).join(', ')}.</p>}
        <div>
          <p className="label">Resources</p>
          <div className="space-y-2">
            {f.resources.map((r, i) => (
              <div key={i} className="flex gap-2">
                <Input className="w-1/3 min-w-0" value={r.title} placeholder="Name" onChange={(e) => set('resources', f.resources.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)))} />
                <Input className="min-w-0 flex-1" value={r.url} placeholder="https://" inputMode="url" error={fieldError(err, `resources.${i}.url`)} onChange={(e) => set('resources', f.resources.map((x, k) => (k === i ? { ...x, url: e.target.value } : x)))} />
                <Button variant="ghost" size="sm" className="h-10 shrink-0" aria-label="Remove link" onClick={() => set('resources', f.resources.filter((_, k) => k !== i))}><Trash className="h-4 w-4" /></Button>
              </div>
            ))}
            {fieldError(err, 'resources') && <p className="caption-4 text-bad">{fieldError(err, 'resources')}</p>}
            {f.resources.length < 5 && <Button variant="secondary" size="sm" onClick={() => set('resources', [...f.resources, { title: '', url: '' }])}><LinkSimple className="h-4 w-4" /> Add a link</Button>}
          </div>
        </div>
        <div className="sticky bottom-0 -mx-5 -mb-5 flex justify-end gap-2 border-t border-surface-line bg-white px-5 py-3">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!f.title.trim() || (!edit && !f.classIds.length)}>{edit ? 'Save changes' : f.classIds.length > 1 ? `Set for ${f.classIds.length} ${t.classes}` : 'Set work'}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ════════════════ /app/homework/:id
export function HomeworkDetail() {
  const { id } = useParams();
  const [search] = useSearchParams();
  const sid = search.get('studentId');
  const { data, error, loading, reload } = useApi<any>(`/homework/${id}${sid ? `?studentId=${sid}` : ''}`);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  return data.view === 'staff' ? <StaffDetail data={data} reload={reload} /> : <FamilyDetail data={data} reload={reload} />;
}

function BackLink({ to, label }: { to: string; label: string }) {
  return <Link to={to} className="mb-3 inline-flex min-h-[32px] items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> {label}</Link>;
}

function ResourceList({ items }: { items: Resource[] }) {
  if (!items?.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {items.map((r, i) => (
        <a key={i} href={r.url} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-sky-soft px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand-soft">
          <LinkSimple className="h-4 w-4 shrink-0" /> <span className="truncate">{r.title || r.url.replace(/^https?:\/\//, '')}</span>
        </a>
      ))}
    </div>
  );
}

function StaffDetail({ data, reload }: { data: { homework: HwCounts; roster: RosterRow[]; canManage: boolean; levels: { code: string; label: string }[]; now: string }; reload: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const nav = useNavigate();
  const h = data.homework;
  const today = data.now.slice(0, 10);
  const [filter, setFilter] = useState<'all' | 'mark' | 'missing' | 'done'>(h.toMark ? 'mark' : 'all');
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const meta = useApi<Meta>(edit ? '/homework/meta' : null);

  const rows = data.roster.filter((r) =>
    filter === 'all' ? true : filter === 'mark' ? (r.submittedAt && !r.returnedAt) : filter === 'missing' ? (r.status === 'missing' || r.status === 'not_started') : r.status === 'returned',
  );
  const markedNotReturned = data.roster.filter((r) => r.markedAt && !r.returnedAt).length;
  const act = async (key: string, fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(key);
    try {
      const r = await fn();
      toast(ok(r));
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const nextToMark = (after: string) => {
    const list = data.roster.filter((r) => r.studentId !== after && (r.submittedAt ? !r.returnedAt : h.submissionType === 'paper'));
    return list.find((r) => r.submittedAt)?.studentId ?? null;
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <BackLink to="/app/homework" label={say('Homework')} />
        <div className="card overflow-hidden">
          <div className="flex gap-3 p-5">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-soft text-2xl" aria-hidden>{emojiFor(h.subjectName)}</span>
            <div className="min-w-0 flex-1">
              <p className="eyebrow text-brand">{say(KIND_LABEL[h.kind])} · {h.subjectName}</p>
              <h1 className="heading-6 mt-1 [text-wrap:balance]">{h.title}</h1>
              <p className="caption-5 mt-1 text-ink-soft">{h.className} · set {shortDay(h.setOn)}{h.teacherName ? ` by ${h.teacherName}` : ''}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Badge tone={h.overdue ? 'neutral' : 'brand'}><Clock className="h-3 w-3" /> {dueText(h.dueOn, h.dueTime, today)}{h.dueTime ? ` · ${h.dueTime}` : ''}</Badge>
                <Badge>{h.submissionType === 'paper' ? 'Handed in on paper' : 'Handed in online'}</Badge>
                <Badge>{h.grading === 'score' ? `Scored out of ${h.maxScore}` : h.grading === 'level' ? 'Rubric level' : 'Feedback only'}</Badge>
                {h.status === 'closed' && <Badge tone="warn"><Lock className="h-3 w-3" /> Closed</Badge>}
              </div>
            </div>
          </div>
          {(h.instructions || h.resources.length > 0) && (
            <div className="border-t border-surface-line px-5 py-3">
              <RichText text={h.instructions} />
              <ResourceList items={h.resources} />
            </div>
          )}
          {data.canManage && (
            <div className="flex flex-wrap gap-2 border-t border-surface-line bg-surface-sunken px-5 py-3">
              <Button size="sm" variant="secondary" onClick={() => setEdit(true)}><PencilSimple className="h-4 w-4" /> Edit</Button>
              <Button size="sm" variant="secondary" loading={busy === 'status'} onClick={() => act('status', () => api.post(`/homework/${h.id}/${h.status === 'open' ? 'close' : 'reopen'}`), () => (h.status === 'open' ? 'Closed: no more hand-ins' : 'Reopened'))}>
                {h.status === 'open' ? <><Lock className="h-4 w-4" /> Close</> : <><ArrowCounterClockwise className="h-4 w-4" /> Reopen</>}
              </Button>
              {h.overdue && h.missing > 0 && (
                <Button size="sm" variant="secondary" loading={busy === 'remind'} onClick={() => {
                  if (!confirm(`Send an SMS to the ${t.guardian}s of ${h.missing} ${h.missing === 1 ? t.learner : t.learners} who haven’t handed this in? Only ${t.guardian}s who agreed to SMS are messaged, once.`)) return;
                  act('remind', () => api.post<any>(`/homework/${h.id}/remind`, {}), (r) => (r.queued ? `SMS queued for ${r.queued} ${r.queued === 1 ? t.guardian : `${t.guardian}s`}` : 'No new SMS: already sent, or no consent'));
                }}><PaperPlaneTilt className="h-4 w-4" /> Remind {t.guardian}s</Button>
              )}
              <Button size="sm" variant="ghost" className="text-bad hover:bg-red-50 hover:text-bad" loading={busy === 'delete'} onClick={() => {
                if (!confirm('Delete this work and every hand-in? This cannot be undone.')) return;
                setBusy('delete');
                api.post(`/homework/${h.id}/delete`).then(() => { toast('Deleted'); nav('/app/homework'); }, (e) => { toast((e as Error).message, 'bad'); setBusy(null); });
              }}><Trash className="h-4 w-4" /> Delete</Button>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-4 gap-2">
        {[
          ['Handed in', `${h.handedIn}/${h.learners}`, ''],
          ['To mark', h.toMark, h.toMark ? 'text-brand' : ''],
          ['Missing', h.missing, h.missing ? 'text-bad' : ''],
          ['Returned', h.returned, h.returned ? 'text-growth' : ''],
        ].map(([l, v, c]) => (
          <div key={l as string} className="card px-2 py-3 text-center">
            <p className={clsx('text-lg font-semibold tabular-nums sm:text-xl', c)}>{v}</p>
            <p className="caption-5 text-ink-soft">{l}</p>
          </div>
        ))}
      </div>

      <Card
        title={`${t.Learners} (${data.roster.length})`}
        action={data.canManage && (
          <div className="flex flex-wrap justify-end gap-2">
            {h.submissionType === 'paper' && h.handedIn < h.learners && (
              <Button size="sm" variant="secondary" loading={busy === 'paper'} onClick={() => act('paper', () => api.post<any>(`/homework/${h.id}/paper`, { all: true }), (r) => `${r.updated} ticked as handed in`)}>
                <CheckCheck className="h-4 w-4" /> All handed in
              </Button>
            )}
            {(markedNotReturned > 0 || (h.grading === 'none' && h.toMark > 0)) && (
              <Button size="sm" loading={busy === 'return'} onClick={() => act('return', () => api.post<any>(`/homework/${h.id}/return-all`), (r) => `${r.returned} returned to ${t.learners}`)}>
                Return {h.grading === 'none' ? 'all' : `${markedNotReturned} marked`}
              </Button>
            )}
          </div>
        )}
      >
        <div className="-mb-px flex gap-2 overflow-x-auto border-b border-surface-line px-4 py-3">
          <Chip active={filter === 'all'} onClick={() => setFilter('all')}>All</Chip>
          <Chip active={filter === 'mark'} onClick={() => setFilter('mark')}>To mark · {h.toMark}</Chip>
          <Chip active={filter === 'missing'} onClick={() => setFilter('missing')} tone="bad">Not in · {h.learners - h.handedIn}</Chip>
          <Chip active={filter === 'done'} onClick={() => setFilter('done')}>Returned · {h.returned}</Chip>
        </div>
        {rows.length ? (
          <ul className="divide-y divide-surface-line">
            {rows.map((r) => (
              <RosterItem key={r.studentId} hw={h} row={r} levels={data.levels} canManage={data.canManage} open={open === r.studentId}
                onToggle={() => setOpen(open === r.studentId ? null : r.studentId)}
                onSaved={(advance) => { reload(); setOpen(advance ? nextToMark(r.studentId) : null); }} />
            ))}
          </ul>
        ) : (
          <p className="px-5 py-8 text-center text-sm text-ink-soft">{filter === 'mark' ? 'Nothing waiting for marking 🎉' : filter === 'missing' ? `Every ${t.learner} has handed this in 🙌` : 'Nobody here yet.'}</p>
        )}
      </Card>
      {edit && meta.data && <SetWorkModal meta={meta.data} edit={h} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}
    </div>
  );
}

const QUICK_FEEDBACK = ['Excellent work! 🌟', 'Well done 👍', 'Show your working', 'Neat and clear', 'Check your spelling', 'Please see me'];

function RosterItem({ hw, row, levels, canManage, open, onToggle, onSaved }: { hw: HwCounts; row: RosterRow; levels: { code: string; label: string }[]; canManage: boolean; open: boolean; onToggle: () => void; onSaved: (advance: boolean) => void }) {
  const toast = useToast();
  const [score, setScore] = useState(row.score != null ? String(row.score) : '');
  const [level, setLevel] = useState(row.level ?? '');
  const [feedback, setFeedback] = useState(row.feedback ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const name = `${row.firstName} ${row.lastName}`;
  const grade = gradeText({ score: row.score, level: row.level, maxScore: hw.maxScore });

  const mark = async (returnNow: boolean) => {
    setBusy(returnNow ? 'return' : 'save');
    setErr(null);
    try {
      await api.post(`/homework/${hw.id}/mark`, { studentId: row.studentId, score: score === '' ? null : Number(score), level: level || null, feedback: feedback || null, returnNow });
      toast(returnNow ? `Returned to ${row.firstName}` : 'Saved, not returned yet');
      onSaved(true);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  };
  const tick = async (handedIn: boolean) => {
    setBusy('tick');
    try {
      await api.post(`/homework/${hw.id}/paper`, { studentIds: [row.studentId], handedIn });
      onSaved(false);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className={clsx(open && 'bg-surface-sunken')}>
      <div className="flex items-center gap-3 px-4 py-3">
        <button type="button" onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-expanded={open}>
          <Avatar name={name} size={36} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{name}</span>
            <span className="block truncate text-xs text-ink-soft">
              {row.submittedAt ? `${row.onPaper ? 'On paper' : row.byGuardian ? `Sent by ${row.submittedBy ?? say('a parent')}` : 'Online'} · ${fmtDate(row.submittedAt, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : `Adm. ${row.admissionNo}`}
            </span>
          </span>
        </button>
        {grade ? (
          <Badge tone={row.returnedAt ? (row.level ? (LEVEL_TONE[row.level.slice(0, 2)] ?? 'ok') : 'ok') : 'warn'}>{grade}{!row.returnedAt && ' · not returned'}</Badge>
        ) : row.markedAt && !row.returnedAt ? <Badge tone="warn">Marked</Badge> : <StatusBadge status={row.status} />}
        {canManage && hw.submissionType === 'paper' && !row.markedAt && (
          <button type="button" onClick={() => tick(!row.submittedAt)} disabled={busy === 'tick'} aria-label={row.submittedAt ? `Untick ${name}` : `Tick ${name} as handed in`}
            className={clsx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border-2 transition duration-300 ease-out', row.submittedAt ? 'border-growth bg-growth text-white' : 'border-surface-line bg-white text-ink-faint hover:border-growth')}>
            <Check className="h-5 w-5" weight="bold" />
          </button>
        )}
      </div>
      {open && (
        <div className="animate-fade space-y-3 px-4 pb-4">
          {(row.answer || row.link) && (
            <div className="rounded-2xl border border-surface-line bg-white p-3">
              <p className="caption-3 mb-1 text-ink-soft">{row.firstName}’s work{row.isLate && <span className="ml-2"><Badge tone="warn">Late</Badge></span>}</p>
              <RichText text={row.answer} />
              {row.link && <a href={row.link} target="_blank" rel="noreferrer noopener" className="mt-1 inline-flex max-w-full items-center gap-1 break-all text-sm font-medium text-brand"><LinkSimple className="h-4 w-4 shrink-0" /> {row.link}</a>}
            </div>
          )}
          {!row.submittedAt && hw.submissionType === 'online' && <p className="text-sm text-ink-soft">{say('Nothing handed in yet. You can still record a mark (for work handed to you in class).')}</p>}
          {canManage ? (
            <>
              {err instanceof ApiError && <Alert tone="bad">{err.message}</Alert>}
              {hw.grading === 'score' && (
                <div className="flex items-center gap-2">
                  <Input type="number" inputMode="decimal" min={0} max={hw.maxScore ?? undefined} value={score} onChange={(e) => setScore(e.target.value)} className="h-12 w-24 text-center text-lg font-semibold" aria-label="Score" />
                  <span className="text-sm text-ink-soft">out of {hw.maxScore}</span>
                </div>
              )}
              {hw.grading === 'level' && (
                <div className="grid grid-cols-4 gap-2">
                  {levels.map((l) => (
                    <button key={l.code} type="button" onClick={() => setLevel(level === l.code ? '' : l.code)} title={l.label} aria-pressed={level === l.code}
                      className={clsx('min-h-[48px] rounded-xl border-2 text-sm font-semibold transition duration-300 ease-out', level === l.code ? 'border-brand bg-brand text-white' : 'border-surface-line bg-white hover:border-brand/40')}>
                      {l.code}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {QUICK_FEEDBACK.map((q) => (
                  <button key={q} type="button" onClick={() => setFeedback(feedback ? `${feedback} ${q}` : q)} className="shrink-0 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-ink-soft shadow-card hover:text-ink">{q}</button>
                ))}
              </div>
              <textarea className="input min-h-[72px]" value={feedback} onChange={(e) => setFeedback(e.target.value)} maxLength={2000} placeholder={`Feedback for ${row.firstName} (families see it once returned)`} />
              <div className="flex flex-wrap justify-end gap-2">
                <Button size="sm" variant="secondary" loading={busy === 'save'} onClick={() => mark(false)}>Save draft</Button>
                <Button size="sm" loading={busy === 'return'} onClick={() => mark(true)}><Check className="h-4 w-4" /> Return to {row.firstName}</Button>
              </div>
            </>
          ) : row.feedback ? <p className="text-sm">“{row.feedback}”</p> : null}
        </div>
      )}
    </li>
  );
}

// ──────────────── Family (parent / learner) detail
function FamilyDetail({ data, reload }: { data: { homework: Hw; learner: { id: string; firstName: string; relation: 'guardian' | 'self'; young: boolean }; canSubmit: boolean; submission: any; status: Status; now: string }; reload: () => void }) {
  const toast = useToast();
  const h = data.homework;
  const kid = data.learner.young && data.learner.relation === 'self';
  const self = data.learner.relation === 'self';
  const today = data.now.slice(0, 10);
  const [answer, setAnswer] = useState(data.submission?.answer ?? '');
  const [link, setLink] = useState(data.submission?.link ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [celebrate, setCelebrate] = useState(false);
  const t = useT();
  const s = data.submission;
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ status: Status }>(`/homework/${h.id}/submit`, { studentId: data.learner.id, body: answer || null, link: link || null });
      toast(r.status === 'late' ? t('hw.toastLate') : kid ? t('hw.toastKid') : statusText('submitted'));
      setCelebrate(true);
      reload();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <BackLink to="/app/homework" label={self ? t('hw.myHomework') : t('hw.childHomework', { name: data.learner.firstName })} />
      <div className="card overflow-hidden">
        <div className={clsx('p-5', kid && 'p-6')}>
          <div className="flex items-start gap-3">
            <span className={clsx('flex shrink-0 items-center justify-center rounded-2xl bg-sky-soft', kid ? 'h-16 w-16 text-4xl' : 'h-12 w-12 text-2xl')} aria-hidden>{emojiFor(h.subjectName)}</span>
            <div className="min-w-0 flex-1">
              <p className="eyebrow text-brand">{h.subjectName}</p>
              <h1 className={clsx('mt-1 [text-wrap:balance]', kid ? 'heading-5' : 'heading-6')}>{h.title}</h1>
              <p className="caption-5 mt-1 text-ink-soft">{kindLabel(h.kind)}{h.teacherName ? t('hw.from', { name: h.teacherName }) : ''}{t('hw.setOn', { day: shortDay(h.setOn) })}</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <StatusBadge status={data.status} kid={kid} />
            <Badge tone={data.status === 'missing' ? 'bad' : dayDiff(today, h.dueOn) <= 1 ? 'brand' : 'neutral'}><Clock className="h-3 w-3" /> {dueText(h.dueOn, h.dueTime, today, kid)}</Badge>
          </div>
        </div>
        {(h.instructions || h.resources.length > 0) && (
          <div className="border-t border-surface-line px-5 py-4">
            <p className="caption-3 text-ink-soft">{kid ? t('hw.whatToDo') : t('hw.instructions')}</p>
            <RichText text={h.instructions} className={kid ? 'text-base' : undefined} />
            <ResourceList items={h.resources} />
          </div>
        )}
      </div>

      {data.status === 'returned' && (
        <div className="card animate-rise border-growth/30 bg-growth-soft p-5">
          <p className="caption-3 text-growth">{kid ? t('hw.teacherSays') : t('hw.feedback')}</p>
          {gradeText(s, kid) && <p className={clsx('mt-1 font-semibold', kid ? 'text-2xl' : 'text-xl')}>{gradeText({ ...s, maxScore: h.maxScore }, kid)}</p>}
          {s.feedback && <p className="mt-1 text-base">“{s.feedback}”</p>}
        </div>
      )}

      {celebrate && kid && (
        <div className="card flex animate-rise items-center gap-3 p-5">
          <Confetti className="h-8 w-8 text-brand" weight="duotone" />
          <p className="text-lg font-semibold">{t('hw.wellDone', { name: data.learner.firstName })}</p>
        </div>
      )}

      {h.submissionType === 'paper' ? (
        <Alert tone="brand" title={kid ? t('hw.paperKid') : t('hw.paper')}>
          {s?.submittedAt ? t('hw.paperTicked') : t('hw.bring', { with: self ? '' : t('hw.with', { name: data.learner.firstName }), when: dueText(h.dueOn, h.dueTime, today).replace(/^(Due|Inatakiwa) /, '') })}
        </Alert>
      ) : data.canSubmit ? (
        <Card title={s?.submittedAt ? (kid ? t('hw.changeAnswer') : t('hw.updateHandIn')) : kid ? t('hw.handInWork') : self ? t('hw.handIn') : t('hw.handInFor', { name: data.learner.firstName })}>
          <div className="space-y-3 p-5">
            {err instanceof ApiError && !err.fields && <Alert tone="bad">{err.message}</Alert>}
            {!self && <p className="caption-5 text-ink-soft">{t('hw.onBehalf', { name: data.learner.firstName })}</p>}
            <Field label={kid ? t('hw.myAnswer') : t('hw.answer')} error={fieldError(err, 'body')}>
              <textarea className={clsx('input', kid ? 'min-h-[160px] text-base' : 'min-h-[120px]')} value={answer} onChange={(e) => setAnswer(e.target.value)} maxLength={10000} placeholder={kid ? t('hw.answerPhKid') : t('hw.answerPh')} />
            </Field>
            <Field label={t('hw.link')} hint={t('hw.linkHint')} error={fieldError(err, 'link')}>
              <Input value={link} onChange={(e) => setLink(e.target.value)} inputMode="url" placeholder="https://" />
            </Field>
            {s?.submittedAt && <p className="caption-5 text-ink-soft">{t('hw.handedInAt', { when: fmtDate(s.submittedAt, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), late: s.isLate ? t('hw.lateSuffix') : '' })}</p>}
            <Button size={kid ? 'lg' : 'md'} className="w-full sm:w-auto" onClick={submit} loading={busy} disabled={!answer.trim() && !link.trim()}>
              <PaperPlaneTilt className="h-4 w-4" /> {kid ? (s?.submittedAt ? t('hw.sendAgain') : t('hw.doneHandIn')) : s?.submittedAt ? t('hw.updateBtn') : t('hw.handIn')}
            </Button>
          </div>
        </Card>
      ) : s?.submittedAt ? (
        <Card title={statusText('submitted')}>
          <div className="p-5 text-sm">
            <RichText text={s.answer} />
            {s.link && <a className="break-all font-medium text-brand" href={s.link} target="_blank" rel="noreferrer noopener">{s.link}</a>}
          </div>
        </Card>
      ) : (
        <p className="text-center text-sm text-ink-soft">{h.status === 'closed' ? t('hw.closed') : t('hw.ownAccount', { name: data.learner.firstName })}</p>
      )}
    </div>
  );
}

// ──────────────── Family list
function FamilyHomework() {
  const { data, error, loading, reload } = useApi<Mine>('/homework/mine');
  const [idx, setIdx] = useState(0);
  const t = useT();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!data!.learners.length) return <div className="card mx-auto max-w-2xl"><EmptyState icon={<Notebook />} title={t('par.noLinked')} description={t('hw.noLinkedBody')} /></div>;
  const l = data!.learners[Math.min(idx, data!.learners.length - 1)];
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      {data!.learners.length > 1 && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="tablist">
          {data!.learners.map((k, i) => (
            <button key={k.id} role="tab" aria-selected={i === idx} onClick={() => setIdx(i)} className={clsx('flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition', i === idx ? 'bg-brand text-white' : 'bg-white text-ink-soft shadow-card')}>
              {k.firstName}
              {k.counts.overdue > 0 && <span className={clsx('rounded-full px-1.5 text-xs', i === idx ? 'bg-white/25' : 'bg-red-50 text-red-700')}>{k.counts.overdue}</span>}
            </button>
          ))}
        </div>
      )}
      <LearnerWork key={l.id} l={l} today={data!.today} />
    </div>
  );
}

function LearnerWork({ l, today }: { l: PortalLearner; today: string }) {
  const kid = l.young && l.relation === 'self';
  const self = l.relation === 'self';
  const overdue = l.items.filter((i) => i.status === 'missing' && i.hwStatus !== 'closed').sort((a, b) => b.dueOn.localeCompare(a.dueOn));
  const dueSoon = l.items.filter((i) => i.status === 'not_started');
  const done = l.items.filter((i) => ['submitted', 'late', 'returned'].includes(i.status)).sort((a, b) => (b.returnedAt ?? b.submittedAt ?? '').localeCompare(a.returnedAt ?? a.submittedAt ?? ''));
  const feedback = done.filter((i) => i.status === 'returned' && (i.feedback || i.score != null || i.level));
  const q = l.id && !self ? `?studentId=${l.id}` : '';
  const t = useT();
  return (
    <>
      <div className={clsx('card overflow-hidden', kid && 'bg-navy text-white')}>
        <div className="p-5">
          <p className={clsx('eyebrow', kid ? 'text-sky' : 'text-brand')}>{l.className}</p>
          <h1 className={clsx('mt-1', kid ? 'heading-4' : 'heading-5')}>
            {self ? (kid ? `${t('hw.myHomework')} 📚` : t('hw.myHomework')) : t('hw.childHomework', { name: l.firstName })}
          </h1>
          <p className={clsx('body-6 mt-1', kid ? 'text-white/75' : 'text-ink-soft')}>
            {kid
              ? dueSoon.length ? t('hw.kidTodo', { count: dueSoon.length }) : t('hw.kidAllDone')
              : overdue.length ? t('hw.notIn', { count: overdue.length }) : dueSoon.length ? t('hw.nothingOverdue') : t('hw.allIn')}
          </p>
        </div>
        <div className={clsx('grid grid-cols-3 border-t', kid ? 'border-white/10' : 'border-surface-line')}>
          {[
            [kid ? t('hw.todo') : t('hw.dueSoon'), dueSoon.length, ''],
            [kid ? t('hw.notInYet') : t('hw.missing'), overdue.length, overdue.length ? (kid ? 'text-amber-300' : 'text-bad') : ''],
            [kid ? t('hw.done') : t('hw.handedIn'), done.length, kid ? 'text-growth' : 'text-growth'],
          ].map(([label, v, c]) => (
            <div key={label as string} className="min-w-0 px-2 py-3 text-center">
              <p className={clsx('text-2xl font-semibold tabular-nums', c)}>{v}</p>
              <p className={clsx('caption-5 leading-tight [overflow-wrap:anywhere]', kid ? 'text-white/70' : 'text-ink-soft')}>{label}</p>
            </div>
          ))}
        </div>
      </div>

      {overdue.length > 0 && (
        <Section title={kid ? t('hw.secNotInKid') : self ? t('hw.secOverdue') : t('hw.secMissing')} tone="bad">
          {overdue.map((i) => <WorkItem key={i.id} i={i} today={today} kid={kid} q={q} />)}
        </Section>
      )}
      <Section title={kid ? t('hw.secComing') : t('hw.dueSoon')}>
        {dueSoon.length ? dueSoon.map((i) => <WorkItem key={i.id} i={i} today={today} kid={kid} q={q} />) : <p className="px-5 py-6 text-center text-sm text-ink-soft">{kid ? t('hw.nothingKid') : t('hw.nothingDue')}</p>}
      </Section>
      {!self && feedback.length > 0 && (
        <Section title={t('hw.feedback')}>
          {feedback.slice(0, 6).map((i) => (
            <Link key={i.id} to={`/app/homework/${i.id}${q}`} className="block px-5 py-3 transition hover:bg-surface-sunken">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-medium">{emojiFor(i.subjectName)} {i.title}</span>
                {gradeText(i) && <Badge tone={i.level ? (LEVEL_TONE[i.level.slice(0, 2)] ?? 'neutral') : 'ok'}>{gradeText(i)}</Badge>}
              </div>
              {i.feedback && <p className="mt-1 text-sm text-ink-soft">“{i.feedback}” <span className="text-ink-faint">· {i.teacherName}</span></p>}
            </Link>
          ))}
        </Section>
      )}
      {done.length > 0 && (
        <Section title={kid ? t('hw.secDoneKid') : t('hw.handedIn')}>
          {done.slice(0, 12).map((i) => <WorkItem key={i.id} i={i} today={today} kid={kid} q={q} />)}
        </Section>
      )}
      <ExamsTeaser studentId={l.id} kid={kid} />
    </>
  );
}

function Section({ title, tone, children }: { title: string; tone?: 'bad'; children: ReactNode }) {
  return (
    <section className="card overflow-hidden">
      <h2 className={clsx('border-b border-surface-line px-5 py-3 text-base font-semibold', tone === 'bad' && 'text-bad')}>{title}</h2>
      <div className="divide-y divide-surface-line">{children}</div>
    </section>
  );
}

function WorkItem({ i, today, kid, q }: { i: PortalItem; today: string; kid: boolean; q: string }) {
  const g = gradeText(i, kid);
  return (
    <Link to={`/app/homework/${i.id}${q}`} className={clsx('flex items-center gap-3 px-5 transition duration-300 ease-out hover:bg-surface-sunken', kid ? 'py-4' : 'py-3')}>
      <span className={clsx('flex shrink-0 items-center justify-center rounded-2xl bg-sky-soft', kid ? 'h-12 w-12 text-2xl' : 'h-10 w-10 text-lg')} aria-hidden>{emojiFor(i.subjectName)}</span>
      <span className="min-w-0 flex-1">
        <span className={clsx('block truncate font-medium', kid ? 'text-base' : 'text-sm')}>{i.title}</span>
        <span className="block truncate text-xs text-ink-soft">{i.subjectName} · {i.status === 'returned' || i.status === 'submitted' || i.status === 'late' ? statusText(i.status, kid) : dueText(i.dueOn, i.dueTime, today, kid)}{i.submissionType === 'paper' && i.status === 'not_started' ? tr('hw.onPaper') : ''}</span>
      </span>
      {g ? <Badge tone={i.level ? (LEVEL_TONE[i.level.slice(0, 2)] ?? 'ok') : 'ok'}>{g}</Badge> : i.status === 'missing' ? <StatusBadge status="missing" kid={kid} /> : dayDiff(today, i.dueOn) <= 1 && i.status === 'not_started' ? <Badge tone="brand">{dayDiff(today, i.dueOn) === 0 ? tr('common.today') : tr('common.tomorrow')}</Badge> : <ChevronRight className="h-4 w-4 text-ink-faint" />}
    </Link>
  );
}

// ════════════════ Dashboard cards
/** Compact due-soon / overdue list for the parent and learner home. Renders nothing when empty or without access. */
export function MyHomeworkCard({ studentId }: { studentId: string }) {
  const { can } = useAuth();
  const { data } = useApi<Mine>(can('children.view', 'self.view') && studentId ? `/homework/mine?studentId=${studentId}` : null);
  const t = useT();
  const l = data?.learners[0];
  if (!l) return null;
  const kid = l.young && l.relation === 'self';
  const items = [...l.items.filter((i) => i.status === 'missing'), ...l.items.filter((i) => i.status === 'not_started')].slice(0, 4);
  if (!items.length) return null;
  const q = l.relation === 'self' ? '' : `?studentId=${l.id}`;
  return (
    <Card title={kid ? `${t('hw.myHomework')} 📚` : l.relation === 'self' ? t('hwk.homework') : t('hw.childHomework', { name: l.firstName })}
      subtitle={[l.counts.dueSoon && t('hw.nDueSoon', { n: l.counts.dueSoon }), l.counts.overdue && t('hw.nMissing', { n: l.counts.overdue })].filter(Boolean).join(' · ')}
      action={<Link to="/app/homework" className="shrink-0 whitespace-nowrap text-sm font-medium text-brand">{t('common.seeAll')}</Link>}>
      <div className="divide-y divide-surface-line">
        {items.map((i) => <WorkItem key={i.id} i={i} today={data!.today} kid={kid} q={q} />)}
      </div>
    </Card>
  );
}

/** "To mark" and "Due this week" for teachers. Renders nothing for others, or when there is nothing to show. */
export function TeacherHomeworkCard() {
  const { can } = useAuth();
  const { data } = useApi<{ today: string; toMark: HwCounts[]; dueThisWeek: HwCounts[]; totals: { toMark: number; missing: number; open: number } }>(can('homework.manage') ? '/homework/overview' : null);
  const t = useT();
  if (!data || (!data.toMark.length && !data.dueThisWeek.length)) return null;
  return (
    <Card title={t('hwk.homework')} subtitle={t('hw.toMarkSummary', { a: data.totals.toMark, b: data.dueThisWeek.length })} action={<Link to="/app/homework" className="shrink-0 whitespace-nowrap text-sm font-medium text-brand">{t('common.open')}</Link>}>
      <div className="divide-y divide-surface-line">
        {data.toMark.slice(0, 3).map((h) => (
          <Link key={h.id} to={`/app/homework/${h.id}`} className="flex items-center gap-3 px-5 py-3 transition hover:bg-surface-sunken">
            <span className="text-lg" aria-hidden>{emojiFor(h.subjectName)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{h.title}</span>
              <span className="block truncate text-xs text-ink-soft">{h.className} · {h.subjectName}</span>
            </span>
            <Badge tone="brand">{t('hw.nToMark', { n: h.toMark })}</Badge>
          </Link>
        ))}
        {data.dueThisWeek.filter((h) => !data.toMark.slice(0, 3).some((x) => x.id === h.id)).slice(0, 3).map((h) => (
          <Link key={h.id} to={`/app/homework/${h.id}`} className="flex items-center gap-3 px-5 py-3 transition hover:bg-surface-sunken">
            <span className="text-lg" aria-hidden>{emojiFor(h.subjectName)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{h.title}</span>
              <span className="block truncate text-xs text-ink-soft">{h.className} · {dueText(h.dueOn, h.dueTime, data.today)}</span>
            </span>
            <span className="shrink-0 text-xs tabular-nums text-ink-soft">{h.handedIn}/{h.learners}</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}

// ════════════════ Exams
interface Paper { id: string; sessionId: string; classId: string; className: string; levelName: string; subjectId: string; subjectName: string; subjectCode: string | null; label: string | null; date: string; startsAt: string; endsAt: string; room: string | null; notes: string | null; invigilators: { staffId: string; name: string }[]; mine?: boolean }
interface Session { id: string; name: string; startsOn: string; endsOn: string; notes: string | null; status: 'draft' | 'published'; publishedAt: string | null; periodName: string | null; papers?: number; classes?: number; withoutInvigilator?: number }
interface ExamMeta { classes: { id: string; name: string; room: string | null; levelId: string; levelName: string; stage: string; subjects: { id: string; name: string; teacherId: string | null }[] }[]; staff: { id: string; name: string; isTeaching: boolean }[]; rooms: string[]; today: string }

const PRINT_CSS = `
@media print {
  @page { size: A4; margin: 12mm; }
  body * { visibility: hidden !important; }
  #exam-print, #exam-print * { visibility: visible !important; }
  #exam-print { position: absolute; left: 0; top: 0; width: 100%; }
  #exam-print .no-print { display: none !important; }
  #exam-print .card { box-shadow: none !important; break-inside: avoid; }
  #exam-print * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

const fmtLong = (d: string) => fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' });
const byDay = <T extends { date: string }>(list: T[]) => [...list.reduce((m, p) => m.set(p.date, [...(m.get(p.date) ?? []), p]), new Map<string, T[]>()).entries()];

export function ExamsPage() {
  const { can } = useAuth();
  const { portal } = usePortalMode();
  if (portal) return <FamilyExams />;
  return can('exams.manage') ? <ManageExams /> : <StaffExams />;
}

/** Papers grouped by day, printable. */
function PaperTimetable({ papers, showClass = true, onEdit, highlightMine }: { papers: Paper[]; showClass?: boolean; onEdit?: (p: Paper) => void; highlightMine?: boolean }) {
  const t = useTerms();
  if (!papers.length) return <p className="px-5 py-8 text-center text-sm text-ink-soft">No papers yet.</p>;
  return (
    <div className="divide-y divide-surface-line">
      {byDay(papers).map(([date, list]) => (
        <div key={date} className="break-inside-avoid">
          <p className="sticky top-0 z-[1] bg-surface-sunken px-5 py-2 text-xs font-semibold uppercase tracking-wider text-ink-soft">{fmtLong(date)}</p>
          <ul className="divide-y divide-surface-line">
            {list.map((p) => (
              <li key={p.id} className={clsx('flex gap-3 px-5 py-3', highlightMine && p.mine && 'bg-brand-soft')}>
                <span className="w-[72px] shrink-0 text-sm font-semibold tabular-nums">{p.startsAt}<span className="block text-xs font-normal text-ink-soft">to {p.endsAt}</span></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{emojiFor(p.subjectName)} {p.subjectName}{p.label ? ` · ${p.label}` : ''}</span>
                  <span className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-soft">
                    {showClass && <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" /> {p.className}</span>}
                    {p.room && <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" /> {p.room}</span>}
                    {p.invigilators.length > 0 ? <span className="inline-flex items-center gap-1"><Student className="h-3.5 w-3.5" /> {p.invigilators.map((i) => i.name).join(', ')}</span> : onEdit && <span className="text-warn">No invigilator yet</span>}
                  </span>
                </span>
                {highlightMine && p.mine && <Badge tone="brand">You invigilate</Badge>}
                {onEdit && <Link to={`/app/papers?exam=${p.id}&class=${p.classId}&subject=${p.subjectId}`} className="no-print inline-flex min-h-[36px] shrink-0 items-center px-2 text-sm font-medium text-brand hover:underline">Set the paper</Link>}
                {onEdit && <Button size="sm" variant="ghost" className="no-print shrink-0" onClick={() => onEdit(p)} aria-label={`Edit ${p.subjectName} for ${p.className}`}><PencilSimple className="h-4 w-4" /></Button>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <span className="sr-only">{t.Classes}</span>
    </div>
  );
}

// ──────────────── Managers
function ManageExams() {
  const list = useApi<{ sessions: Session[]; today: string }>('/exams/sessions');
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (list.data && !selected) setSelected(list.data.sessions.find((s) => s.endsOn >= list.data!.today)?.id ?? list.data.sessions[0]?.id ?? null);
  }, [list.data, selected]);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (!list.data) return <Spinner />;
  const sessions = list.data.sessions;
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Exams" title="Exam timetable" description="Papers, rooms and invigilators. Clashes are blocked."
        actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New exam session</Button>} />
      {sessions.length ? (
        <>
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
            {sessions.map((s) => (
              <button key={s.id} onClick={() => setSelected(s.id)} className={clsx('shrink-0 rounded-2xl px-4 py-2.5 text-left transition duration-300 ease-out', selected === s.id ? 'bg-navy text-white shadow-pop' : 'bg-white shadow-card hover:-translate-y-0.5')}>
                <span className="block max-w-[220px] truncate text-sm font-semibold">{s.name}</span>
                <span className={clsx('block text-xs', selected === s.id ? 'text-white/70' : 'text-ink-soft')}>{shortDay(s.startsOn)} – {shortDay(s.endsOn)} · {s.status === 'published' ? 'Published' : 'Draft'}</span>
              </button>
            ))}
          </div>
          {selected && <SessionView key={selected} id={selected} onChanged={list.reload} onDeleted={() => { setSelected(null); list.reload(); }} />}
        </>
      ) : (
        <div className="card"><EmptyState icon={<Exam />} title="No exam sessions yet" description="Create a session such as “End of Term 3 Exams”, then add papers or let Owlbrain suggest a draft." action={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New exam session</Button>} /></div>
      )}
      {creating && <SessionModal today={list.data.today} onClose={() => setCreating(false)} onSaved={(s) => { setCreating(false); setSelected(s.id); list.reload(); }} />}
    </div>
  );
}

function SessionModal({ today, edit, onClose, onSaved }: { today: string; edit?: Session; onClose: () => void; onSaved: (s: Session) => void }) {
  const [f, setF] = useState({ name: edit?.name ?? '', startsOn: edit?.startsOn ?? today, endsOn: edit?.endsOn ?? today, notes: edit?.notes ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body = { ...f, notes: f.notes || null };
      onSaved(edit ? await api.patch<Session>(`/exams/sessions/${edit.id}`, body) : await api.post<Session>('/exams/sessions', body));
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={edit ? 'Edit exam session' : 'New exam session'}>
      <div className="space-y-4">
        {err instanceof ApiError && !err.fields && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Name" error={fieldError(err, 'name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. End of Term 3 Exams" autoFocus /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts" error={fieldError(err, 'startsOn')}><Input type="date" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value, endsOn: f.endsOn < e.target.value ? e.target.value : f.endsOn })} /></Field>
          <Field label="Ends" error={fieldError(err, 'endsOn')}><Input type="date" value={f.endsOn} min={f.startsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></Field>
        </div>
        <Field label="Notes for candidates (optional)"><textarea className="input min-h-[80px]" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={2000} placeholder="What to bring, reporting time, rules…" /></Field>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={save} loading={busy} disabled={f.name.trim().length < 2}>{edit ? 'Save' : 'Create'}</Button></div>
      </div>
    </Modal>
  );
}

function SessionView({ id, onChanged, onDeleted }: { id: string; onChanged: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const t = useTerms();
  const { data, error, loading, reload } = useApi<{ session: Session; papers: Paper[]; canManage: boolean }>(`/exams/sessions/${id}`);
  const meta = useApi<ExamMeta>('/exams/meta');
  const [paper, setPaper] = useState<Paper | 'new' | null>(null);
  const [suggest, setSuggest] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [classFilter, setClassFilter] = useState('');
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Skeleton className="h-64" />;
  const s = data!.session;
  const papers = data!.papers.filter((p) => !classFilter || p.classId === classFilter);
  const noInv = data!.papers.filter((p) => !p.invigilators.length).length;
  const classes = [...new Map(data!.papers.map((p) => [p.classId, p.className])).entries()];
  const refresh = () => { reload(); onChanged(); };
  const publish = async (on: boolean) => {
    setBusy('publish');
    try {
      await api.post(`/exams/sessions/${id}/publish`, { publish: on });
      toast(on ? `Published: ${t.learners}, families and invigilators can see it` : 'Back to draft');
      refresh();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div id="exam-print" className="space-y-4">
      <style>{PRINT_CSS}</style>
      <div className="card p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="heading-6">{s.name}</h2>
              <Badge tone={s.status === 'published' ? 'ok' : 'warn'}>{s.status === 'published' ? 'Published' : 'Draft'}</Badge>
            </div>
            <p className="caption-5 mt-1 text-ink-soft">{fmtLong(s.startsOn)} to {fmtLong(s.endsOn)}{s.periodName ? ` · ${s.periodName}` : ''} · {data!.papers.length} papers · {classes.length} {t.classes}</p>
            {s.notes && <p className="body-6 mt-2 text-ink-soft">{s.notes}</p>}
          </div>
          <div className="no-print flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setPaper('new')}><Plus className="h-4 w-4" /> Add paper</Button>
            <Button size="sm" variant="secondary" onClick={() => setSuggest(true)}><MagicWand className="h-4 w-4" /> Suggest</Button>
            <Button size="sm" variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label="Edit session"><PencilSimple className="h-4 w-4" /></Button>
            {s.status === 'published'
              ? <Button size="sm" variant="secondary" loading={busy === 'publish'} onClick={() => publish(false)}>Unpublish</Button>
              : <Button size="sm" loading={busy === 'publish'} onClick={() => publish(true)} disabled={!data!.papers.length}>Publish</Button>}
          </div>
        </div>
        {noInv > 0 && <div className="no-print mt-3"><Alert tone="warn">{noInv} paper{noInv === 1 ? ' has' : 's have'} no invigilator yet.</Alert></div>}
      </div>
      {classes.length > 1 && (
        <div className="no-print flex gap-2 overflow-x-auto pb-1">
          <Chip active={!classFilter} onClick={() => setClassFilter('')}>All {t.classes}</Chip>
          {classes.sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true })).map(([cid, name]) => <Chip key={cid} active={classFilter === cid} onClick={() => setClassFilter(cid)}>{name}</Chip>)}
        </div>
      )}
      <div className="card overflow-hidden">
        <PaperTimetable papers={papers} onEdit={(p) => setPaper(p)} />
      </div>
      <div className="no-print flex justify-end">
        <Button size="sm" variant="ghost" className="text-bad hover:bg-red-50 hover:text-bad" onClick={async () => {
          if (!confirm(`Delete “${s.name}” and all its papers? This cannot be undone.`)) return;
          await api.post(`/exams/sessions/${id}/delete`);
          toast('Exam session deleted');
          onDeleted();
        }}><Trash className="h-4 w-4" /> Delete session</Button>
      </div>
      {paper && meta.data && <PaperModal session={s} meta={meta.data} edit={paper === 'new' ? undefined : paper} onClose={() => setPaper(null)} onSaved={() => { setPaper(null); refresh(); }} />}
      {suggest && <SuggestModal session={s} meta={meta.data} onClose={() => setSuggest(false)} onApplied={() => { setSuggest(false); refresh(); }} />}
      {editing && <SessionModal today={s.startsOn} edit={s} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); refresh(); }} />}
    </div>
  );
}

function sessionDays(s: Session) {
  const out: string[] = [];
  for (let d = s.startsOn; d <= s.endsOn; ) {
    const day = new Date(d + 'T00:00:00Z').getUTCDay();
    if (day !== 0 && day !== 6) out.push(d);
    const n = new Date(d + 'T00:00:00Z');
    n.setUTCDate(n.getUTCDate() + 1);
    d = n.toISOString().slice(0, 10);
    if (out.length > 60) break;
  }
  return out;
}

function PaperModal({ session, meta, edit, onClose, onSaved }: { session: Session; meta: ExamMeta; edit?: Paper; onClose: () => void; onSaved: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const days = sessionDays(session);
  const [f, setF] = useState({
    classIds: edit ? [edit.classId] : [] as string[],
    subjectId: edit?.subjectId ?? '',
    label: edit?.label ?? '',
    date: edit?.date ?? days[0] ?? session.startsOn,
    startsAt: edit?.startsAt ?? '08:30',
    endsAt: edit?.endsAt ?? '10:30',
    room: edit?.room ?? '',
    invigilatorIds: edit?.invigilators.map((i) => i.staffId) ?? [] as string[],
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [level, setLevel] = useState(edit ? (meta.classes.find((c) => c.id === edit.classId)?.levelId ?? '') : (meta.classes[0]?.levelId ?? ''));
  const levels = [...new Map(meta.classes.map((c) => [c.levelId, c.levelName])).entries()];
  const levelClasses = meta.classes.filter((c) => c.levelId === level);
  const chosen = meta.classes.filter((c) => f.classIds.includes(c.id));
  const subjects = [...new Map((chosen.length ? chosen : levelClasses).flatMap((c) => c.subjects).map((s) => [s.id, s.name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const save = async () => {
    setBusy(true);
    setErr(null);
    const body = { subjectId: f.subjectId, label: f.label || null, date: f.date, startsAt: f.startsAt, endsAt: f.endsAt, room: f.room || null, invigilatorIds: f.invigilatorIds };
    try {
      if (edit) await api.patch(`/exams/papers/${edit.id}`, { ...body, classId: f.classIds[0] });
      else await api.post(`/exams/sessions/${session.id}/papers`, { ...body, classIds: f.classIds });
      toast(edit ? 'Paper updated' : f.classIds.length > 1 ? `Added for ${f.classIds.length} ${t.classes}` : 'Paper added');
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!edit || !confirm('Remove this paper?')) return;
    await api.post(`/exams/papers/${edit.id}/delete`);
    toast('Paper removed');
    onSaved();
  };
  const toggleInv = (sid: string) => setF((x) => ({ ...x, invigilatorIds: x.invigilatorIds.includes(sid) ? x.invigilatorIds.filter((i) => i !== sid) : [...x.invigilatorIds, sid] }));
  return (
    <Modal open onClose={onClose} title={edit ? `${edit.subjectName} · ${edit.className}` : 'Add a paper'} wide>
      <div className="space-y-4">
        {err instanceof ApiError && err.status === 409 && <Alert tone="bad" title="That clashes">{err.message}</Alert>}
        {err instanceof ApiError && err.status !== 409 && !err.fields && <Alert tone="bad">{err.message}</Alert>}
        {!edit && (
          <>
            <Field label={t.Level}>
              <Select value={level} onChange={(e) => { setLevel(e.target.value); setF({ ...f, classIds: meta.classes.filter((c) => c.levelId === e.target.value).map((c) => c.id), subjectId: '' }); }}>
                {levels.map(([lid, name]) => <option key={lid} value={lid}>{name}</option>)}
              </Select>
            </Field>
            <Field label={`${t.Classes} sitting this paper`} error={fieldError(err, 'classIds')}>
              <div className="flex flex-wrap gap-2">
                {levelClasses.map((c) => (
                  <Chip key={c.id} active={f.classIds.includes(c.id)} onClick={() => setF({ ...f, classIds: f.classIds.includes(c.id) ? f.classIds.filter((x) => x !== c.id) : [...f.classIds, c.id] })}>
                    {f.classIds.includes(c.id) && <Check className="h-3.5 w-3.5" />}{c.name}
                  </Chip>
                ))}
              </div>
            </Field>
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
          <Field label={t.Subject} error={fieldError(err, 'subjectId')}>
            <Select value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: e.target.value })}>
              <option value="">Choose…</option>
              {subjects.map(([sid, name]) => <option key={sid} value={sid}>{name}</option>)}
            </Select>
          </Field>
          <Field label="Paper (optional)"><Input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="e.g. Paper 1" maxLength={60} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="Day" className="col-span-2 sm:col-span-1" error={fieldError(err, 'date')}>
            <Select value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })}>
              {days.map((d) => <option key={d} value={d}>{shortDay(d)}</option>)}
            </Select>
          </Field>
          <Field label="Starts"><Input type="time" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
          <Field label="Ends" error={fieldError(err, 'endsAt')}><Input type="time" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></Field>
        </div>
        <Field label="Room" hint={!edit && f.classIds.length > 1 ? say('Leave empty to sit each class in its own room. A shared hall is fine for the same paper.') : undefined}>
          <Input value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} list="exam-rooms" placeholder="e.g. Main hall" maxLength={80} />
          <datalist id="exam-rooms">{meta.rooms.map((r) => <option key={r} value={r} />)}</datalist>
        </Field>
        <Field label={`Invigilators${f.invigilatorIds.length ? ` (${f.invigilatorIds.length})` : ''}`}>
          <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto rounded-xl bg-surface-sunken p-2">
            {meta.staff.filter((s) => s.isTeaching || f.invigilatorIds.includes(s.id)).map((s) => (
              <Chip key={s.id} active={f.invigilatorIds.includes(s.id)} onClick={() => toggleInv(s.id)}>{f.invigilatorIds.includes(s.id) && <Check className="h-3.5 w-3.5" />}{s.name}</Chip>
            ))}
          </div>
        </Field>
        <div className="flex flex-wrap justify-between gap-2">
          {edit ? <Button variant="ghost" className="text-bad hover:bg-red-50 hover:text-bad" onClick={remove}><Trash className="h-4 w-4" /> Remove</Button> : <span />}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={save} loading={busy} disabled={!f.subjectId || !f.classIds.length}>{edit ? 'Save' : 'Add paper'}</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function SuggestModal({ session, meta, onClose, onApplied }: { session: Session; meta: ExamMeta | null; onClose: () => void; onApplied: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const [classIds, setClassIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<{ papers: (Omit<Paper, 'id' | 'sessionId' | 'invigilators' | 'levelName' | 'subjectCode' | 'label' | 'notes'> & { invigilatorNames: string[] })[]; unplaced: { className: string; subjectName: string; reason: string }[]; days: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (apply: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>(`/exams/sessions/${session.id}/suggest`, { classIds: classIds.length ? classIds : undefined, apply });
      if (apply) {
        toast(`${r.papers.length} papers added`);
        onApplied();
      } else setPreview(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const levels = meta ? [...new Map(meta.classes.map((c) => [c.levelId, { name: c.levelName, ids: meta.classes.filter((x) => x.levelId === c.levelId).map((x) => x.id) }])).values()] : [];
  return (
    <Modal open onClose={onClose} title="Suggest a draft timetable" wide>
      <div className="space-y-4">
        <p className="body-6 text-ink-soft">Owlbrain places every {t.subject} each {t.klass} takes on the free school days of this session: one sitting per {t.level}, at most two papers a day, and one invigilator per paper who is free and isn’t the {t.subject} {t.teacher}. Papers you already added stay as they are.</p>
        {err && <Alert tone="bad">{err}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Chip active={!classIds.length} onClick={() => { setClassIds([]); setPreview(null); }}>All {t.classes}</Chip>
          {levels.map((l) => {
            const on = l.ids.every((i) => classIds.includes(i));
            return <Chip key={l.name} active={on} onClick={() => { setClassIds(on ? classIds.filter((i) => !l.ids.includes(i)) : [...new Set([...classIds, ...l.ids])]); setPreview(null); }}>{l.name}</Chip>;
          })}
        </div>
        {preview ? (
          <>
            <p className="text-sm font-medium">{preview.papers.length} papers over {preview.days.length} days{preview.unplaced.length ? `, ${preview.unplaced.length} could not be placed` : ''}.</p>
            {preview.unplaced.length > 0 && <Alert tone="warn" title="Not placed">{preview.unplaced.slice(0, 6).map((u) => `${u.className} ${u.subjectName}`).join(', ')}{preview.unplaced.length > 6 ? '…' : ''}. Lengthen the session or add these by hand.</Alert>}
            <div className="max-h-[40vh] overflow-y-auto rounded-2xl border border-surface-line">
              <PaperTimetable papers={preview.papers.map((p, i) => ({ ...p, id: String(i), sessionId: session.id, levelName: '', subjectCode: null, label: null, notes: null, invigilators: p.invigilatorNames.map((n) => ({ staffId: n, name: n })) }))} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setPreview(null)}>Back</Button>
              <Button onClick={() => run(true)} loading={busy} disabled={!preview.papers.length}>Add {preview.papers.length} papers</Button>
            </div>
          </>
        ) : (
          <div className="flex justify-end"><Button onClick={() => run(false)} loading={busy}><MagicWand className="h-4 w-4" /> Preview</Button></div>
        )}
      </div>
    </Modal>
  );
}

// ──────────────── Teachers and other staff (read-only, duties)
function StaffExams() {
  const sessions = useApi<{ sessions: Session[]; today: string }>('/exams/sessions');
  const mine = useApi<{ today: string; duties: Paper[] }>('/exams/mine');
  const [open, setOpen] = useState<string | null>(null);
  if (sessions.error) return <ErrorState error={sessions.error} onRetry={sessions.reload} />;
  if (!sessions.data || !mine.data) return <Spinner />;
  const upcoming = mine.data.duties.filter((d) => d.date >= mine.data!.today);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Exams" title="Exam timetable" description="Published exam sessions and your invigilation duties." />
      <Card title="My invigilation duties" subtitle={upcoming.length ? `${upcoming.length} paper${upcoming.length === 1 ? '' : 's'} coming up` : undefined}>
        {upcoming.length ? <PaperTimetable papers={upcoming} /> : <EmptyState icon={<CalendarClock />} title="No duties right now" description="When an exam timetable with your name is published, your papers appear here." />}
      </Card>
      {sessions.data.sessions.length > 0 && (
        <Card title="Published exam timetables">
          <ul className="divide-y divide-surface-line">
            {sessions.data.sessions.map((s) => (
              <li key={s.id}>
                <button className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-surface-sunken" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id}>
                  <span className="min-w-0"><span className="block truncate text-sm font-medium">{s.name}</span><span className="block text-xs text-ink-soft">{shortDay(s.startsOn)} – {shortDay(s.endsOn)} · {s.papers} papers</span></span>
                  <ChevronRight className={clsx('h-4 w-4 shrink-0 text-ink-faint transition', open === s.id && 'rotate-90')} />
                </button>
                {open === s.id && <ReadOnlySession id={s.id} />}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function ReadOnlySession({ id }: { id: string }) {
  const { data } = useApi<{ session: Session; papers: Paper[] }>(`/exams/sessions/${id}`);
  if (!data) return <div className="px-5 pb-4"><Skeleton className="h-24" /></div>;
  return (
    <div id="exam-print" className="border-t border-surface-line">
      <style>{PRINT_CSS}</style>
      <div className="no-print flex justify-end px-5 py-2"><Button size="sm" variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button></div>
      <p className="hidden px-5 py-2 text-lg font-semibold print:block">{data.session.name}</p>
      <PaperTimetable papers={data.papers} highlightMine />
    </div>
  );
}

// ──────────────── Parents and learners
interface MineExams { today: string; learners: (PortalLearner & { sessions: (Session & { papers: Paper[] })[] })[]; duties: Paper[] }

function FamilyExams() {
  const { data, error, loading, reload } = useApi<MineExams>('/exams/mine');
  const [idx, setIdx] = useState(0);
  const t = useTerms();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!data!.learners.length) return <EmptyState title={`No ${t.learners} linked yet`} />;
  const l = data!.learners[Math.min(idx, data!.learners.length - 1)];
  const self = l.relation === 'self';
  const kid = self && ['lower_primary', 'upper_primary', 'pre_primary'].includes(l.stage ?? '');
  const next = l.sessions.flatMap((s) => s.papers).find((p) => p.date >= data!.today);
  const daysTo = next ? dayDiff(data!.today, next.date) : null;
  return (
    <div id="exam-print" className="mx-auto max-w-2xl space-y-4">
      <style>{PRINT_CSS}</style>
      {data!.learners.length > 1 && (
        <div className="no-print -mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="tablist">
          {data!.learners.map((k, i) => (
            <button key={k.id} role="tab" aria-selected={i === idx} onClick={() => setIdx(i)} className={clsx('shrink-0 rounded-full px-4 py-2 text-sm font-medium transition', i === idx ? 'bg-brand text-white' : 'bg-white text-ink-soft shadow-card')}>{k.firstName}</button>
          ))}
        </div>
      )}
      <div className="card p-5">
        <p className="eyebrow text-brand">{l.className}</p>
        <h1 className="heading-5 mt-1">{self ? 'My exams' : `${l.firstName}’s exams`}</h1>
        <p className="body-6 mt-1 text-ink-soft">
          {next
            ? daysTo === 0 ? `First paper today: ${next.subjectName} at ${next.startsAt}.${kid ? ' Good luck! 🍀' : ''}`
              : `${daysTo === 1 ? 'Exams start tomorrow' : `Next paper in ${daysTo} days`}: ${next.subjectName}, ${fmtLong(next.date)} at ${next.startsAt}.${kid ? ' You’ve got this! 💪' : ''}`
            : 'No exams published right now.'}
        </p>
        {l.sessions.length > 0 && <Button size="sm" variant="secondary" className="no-print mt-3" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print timetable</Button>}
      </div>
      {l.sessions.map((s) => (
        <Card key={s.id} title={s.name} subtitle={`${fmtLong(s.startsOn)} to ${fmtLong(s.endsOn)}`}>
          {s.notes && <p className="border-b border-surface-line bg-sky-soft px-5 py-3 text-sm">{s.notes}</p>}
          <PaperTimetable papers={s.papers} showClass={false} />
        </Card>
      ))}
      {!l.sessions.length && <div className="card"><EmptyState icon={<Exam />} title="No exam timetable yet" description="When the school publishes one, every paper, time and room appears here." /></div>}
      <Link to="/app/homework" className="no-print block text-center text-sm font-medium text-brand">Back to homework</Link>
    </div>
  );
}

/** Small link card under the family homework list when an exam timetable is published. */
function ExamsTeaser({ studentId, kid }: { studentId: string; kid: boolean }) {
  const { data } = useApi<MineExams>(`/exams/mine?studentId=${studentId}`);
  const today = data?.today ?? '';
  const next = data?.learners[0]?.sessions.flatMap((s) => s.papers).find((p) => p.date >= today);
  if (!next) return null;
  const days = dayDiff(today, next.date);
  return (
    <Link to="/app/exams" className="card flex items-center gap-3 p-4 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-navy text-white"><Exam className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{kid ? 'Exams are coming! 📅' : 'Exam timetable'}</span>
        <span className="block truncate text-xs text-ink-soft">{days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`}: {next.subjectName} at {next.startsAt}{next.room ? ` · ${next.room}` : ''}</span>
      </span>
      <ChevronRight className="h-4 w-4 text-ink-faint" />
    </Link>
  );
}

