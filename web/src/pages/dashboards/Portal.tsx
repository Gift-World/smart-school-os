import { useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Phone, Mail, Check, Star, Sun, UserRound, ShieldCheck } from '../../components/icons';
import { ForkKnife, ChatCircleText, PaperPlaneRight, Bell } from '@phosphor-icons/react';
import { useApi } from '../../lib/hooks';
import { MyHomeworkCard } from '../homework';
import { api, fieldError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useTerms } from '../../lib/terms';
import { fmtDate, timeAgo } from '../../lib/format';
import { Badge, Button, Card, Field, Input, Skeleton, Toggle, useToast } from '../../components/ui';

/** Everything a parent (or the learner) needs about one child's day, from GET /portal/child/:id. */
export interface ChildDay {
  relation: 'guardian' | 'self';
  today: string;
  nowMinutes: number;
  child: { id: string; firstName: string; className: string | null; classTeacher: string | null; classTeacherPhone: string | null; classTeacherEmail: string | null; school: string; schoolPhone: string | null; schoolEmail: string | null };
  lessons: { period: string; startsAt: string; endsAt: string; subject: string; teacher: string | null; isCover: boolean; room: string | null }[];
  menu: { meal: string; dish: string }[];
  results: { title: string; kind: string; date: string; subject: string; level: string; score: number | null; maxScore: number | null; comment: string | null }[];
  notes: { id: string; kind: string; forDate: string | null; body: string; status: string; reply: string | null; createdAt: string; repliedAt: string | null; repliedBy: string | null }[];
  consents: { purpose: string; granted: boolean; recordedAt: string }[];
  pickup: { name: string; relationship: string; canPickup: boolean; isPrimary: boolean }[];
  alerts: { template: string; body: string; status: string; createdAt: string }[];
  nextEvent: { title: string; kind: string; startsOn: string } | null;
}

export function useChildDay(studentId: string | null | undefined) {
  return useApi<ChildDay>(studentId ? `/portal/child/${studentId}` : null);
}

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const LEVEL_TONE: Record<string, 'ok' | 'brand' | 'warn' | 'bad'> = { EE: 'ok', ME: 'brand', AE: 'warn', BE: 'bad' };
const levelTone = (code: string) => LEVEL_TONE[code.slice(0, 2)] ?? 'neutral';
const SUBJECT_EMOJI: [RegExp, string][] = [
  [/math/i, '🔢'], [/english|literature|language/i, '📖'], [/kiswahili/i, '🗣️'], [/science|biology|chemistry|physics/i, '🔬'],
  [/social|history|geography|citizen/i, '🌍'], [/art|music|creative|theatre/i, '🎨'], [/sport|physical|games/i, '⚽'],
  [/religio|cre|ire/i, '🙏'], [/agri|nutrition/i, '🌱'], [/computer|ict|digital|technical/i, '💻'], [/environment/i, '🌳'],
];
const emojiFor = (subject: string) => SUBJECT_EMOJI.find(([re]) => re.test(subject))?.[1] ?? '📚';

// ───── Today's lessons (now / next highlighted)
export function TodayLessons({ day, kid }: { day: ChildDay; kid?: boolean }) {
  const t = useTerms();
  if (!day.lessons.length)
    return (
      <Card title={kid ? 'My day' : `${day.child.firstName}’s day`}>
        <p className="px-5 py-5 text-sm text-ink-soft">{[0, 6].includes(new Date(day.today + 'T00:00:00Z').getUTCDay()) ? 'No lessons today: it’s the weekend 🎉' : 'No lessons on the timetable today.'}</p>
      </Card>
    );
  const now = day.nowMinutes;
  const current = day.lessons.findIndex((l) => now >= mins(l.startsAt) && now < mins(l.endsAt));
  const next = day.lessons.findIndex((l) => mins(l.startsAt) > now);
  return (
    <Card title={kid ? 'My lessons today' : `${day.child.firstName}’s lessons today`} subtitle={`${day.lessons.length} lessons · ${day.child.className ?? ''}`}>
      <ul className="divide-y divide-surface-line">
        {day.lessons.map((l, i) => {
          const done = mins(l.endsAt) <= now;
          return (
            <li key={l.period + l.startsAt} className={clsx('flex items-center gap-3 px-5 py-2.5', i === current && 'bg-brand-soft', done && 'opacity-55')}>
              <span className="w-12 shrink-0 text-xs tabular-nums text-ink-soft">{l.startsAt}</span>
              {kid && <span className="text-xl" aria-hidden>{emojiFor(l.subject)}</span>}
              <span className="min-w-0 flex-1">
                <span className={clsx('block truncate font-medium', kid ? 'text-base' : 'text-sm')}>{l.subject}</span>
                <span className="block truncate text-xs text-ink-soft">{l.teacher ?? `${t.Teacher} to be confirmed`}{l.isCover && ' (covering today)'}{l.room && ` · ${l.room}`}</span>
              </span>
              {i === current ? <Badge tone="brand">Now</Badge> : i === next ? <Badge>Next</Badge> : done ? <Check className="h-4 w-4 text-growth" /> : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

// ───── Lunch menu
export function TodayMenu({ day, kid }: { day: ChildDay; kid?: boolean }) {
  if (!day.menu.length) return null;
  return (
    <Card title={kid ? 'What’s for lunch? 🍲' : 'Meals today'}>
      <ul className="divide-y divide-surface-line">
        {day.menu.map((m) => (
          <li key={m.meal} className="flex items-center gap-3 px-5 py-2.5 text-sm">
            <ForkKnife className="h-4 w-4 shrink-0 text-brand" />
            <span className="w-20 shrink-0 capitalize text-ink-soft">{m.meal}</span>
            <span className="font-medium">{m.dish}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───── Recent results
export function RecentResults({ day, kid }: { day: ChildDay; kid?: boolean }) {
  if (!day.results.length) return null;
  const kidWord: Record<string, string> = { EE: 'Super star! 🌟', ME: 'Well done 👍', AE: 'Getting there 💪', BE: 'Keep trying 🌱' };
  return (
    <Card title={kid ? 'My latest work' : 'Recent results'} subtitle={kid ? undefined : 'Latest assessments recorded by teachers'}>
      <ul className="divide-y divide-surface-line">
        {day.results.map((r, i) => (
          <li key={i} className="flex items-center justify-between gap-3 px-5 py-2.5">
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{kid && <span className="mr-1">{emojiFor(r.subject)}</span>}{r.subject}</span>
              <span className="block truncate text-xs text-ink-soft">{r.title} · {fmtDate(r.date)}{r.comment && !kid ? ` · “${r.comment}”` : ''}</span>
            </span>
            <span className="shrink-0 text-right">
              {kid ? <span className="text-sm font-semibold">{kidWord[r.level.slice(0, 2)] ?? r.level}</span> : (
                <>
                  <Badge tone={levelTone(r.level)}>{r.level}</Badge>
                  {r.score != null && r.maxScore != null && <span className="block text-xs text-ink-soft">{r.score}/{r.maxScore}</span>}
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───── Tell the school
const KINDS: { key: 'absence' | 'late' | 'early_pickup' | 'message'; label: string; hint: string }[] = [
  { key: 'absence', label: 'Absent', hint: 'e.g. unwell, hospital visit' },
  { key: 'late', label: 'Coming late', hint: 'e.g. clinic in the morning' },
  { key: 'early_pickup', label: 'Early pick-up', hint: 'who will collect, and when' },
  { key: 'message', label: 'Message', hint: 'anything for the class teacher' },
];

export function TellTheSchool({ day, onSent }: { day: ChildDay; onSent: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<(typeof KINDS)[number]['key']>('absence');
  const [date, setDate] = useState(day.today);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>(`/portal/child/${day.child.id}/notes`, { kind, forDate: kind === 'message' ? undefined : date, body: text });
      setText('');
      toast(`Sent${r.teacher ? ` to ${r.teacher}` : ''}. You’ll see the reply here.`);
      onSent();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const k = KINDS.find((x) => x.key === kind)!;
  return (
    <Card title="Tell the school" subtitle={`Goes to ${day.child.classTeacher ?? 'the class teacher'} by SMS and in EduOS`}>
      <div className="space-y-3 p-5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {KINDS.map((x) => (
            <button key={x.key} onClick={() => setKind(x.key)} className={clsx('rounded-xl border px-3 py-2 text-sm font-medium transition', kind === x.key ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line hover:bg-surface-sunken')}>
              {x.label}
            </button>
          ))}
        </div>
        {kind !== 'message' && (
          <Field label="Date"><Input type="date" value={date} min={day.today} onChange={(e) => setDate(e.target.value)} /></Field>
        )}
        <Field label="Note" error={fieldError(err, 'body')} hint={k.hint}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className="input min-h-[84px] py-2" placeholder={k.hint} />
        </Field>
        {err instanceof Error && !fieldError(err, 'body') && <p className="text-sm text-bad">{err.message}</p>}
        <Button className="w-full sm:w-auto" disabled={text.trim().length < 2} loading={busy} onClick={send}><PaperPlaneRight className="h-4 w-4" /> Send to school</Button>
      </div>
      {day.notes.length > 0 && (
        <ul className="divide-y divide-surface-line border-t border-surface-line">
          {day.notes.map((n) => (
            <li key={n.id} className="px-5 py-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{KINDS.find((x) => x.key === n.kind)?.label}{n.forDate && ` · ${fmtDate(n.forDate)}`}</span>
                <Badge tone={n.status === 'replied' ? 'ok' : n.status === 'seen' ? 'brand' : 'neutral'}>{n.status === 'replied' ? 'Replied' : n.status === 'seen' ? 'Seen' : 'Sent'}</Badge>
              </div>
              <p className="mt-0.5 text-ink-soft">{n.body}</p>
              {n.reply && (
                <p className="mt-2 rounded-xl bg-growth-soft px-3 py-2 text-ink"><span className="font-semibold">{n.repliedBy ?? 'School'}:</span> {n.reply}</p>
              )}
              <p className="mt-1 text-xs text-ink-faint">{timeAgo(n.createdAt)}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───── Contacts
export function SchoolContacts({ day }: { day: ChildDay }) {
  const t = useTerms();
  const c = day.child;
  const rows = [
    c.classTeacher && { who: c.classTeacher, role: `${t.Class} ${t.teacher}`, phone: c.classTeacherPhone, email: c.classTeacherEmail },
    { who: c.school, role: 'School office', phone: c.schoolPhone, email: c.schoolEmail },
  ].filter(Boolean) as { who: string; role: string; phone: string | null; email: string | null }[];
  return (
    <Card title="Contacts">
      <ul className="divide-y divide-surface-line">
        {rows.map((r) => (
          <li key={r.role} className="flex items-center justify-between gap-3 px-5 py-3">
            <span className="min-w-0"><span className="block truncate text-sm font-medium">{r.who}</span><span className="block text-xs text-ink-soft">{r.role}</span></span>
            <span className="flex shrink-0 gap-1">
              {r.phone && <a href={`tel:${r.phone}`} className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label={`Call ${r.who}`}><Phone className="h-4 w-4" /></a>}
              {r.phone && <a href={`https://wa.me/${r.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer" className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label={`WhatsApp ${r.who}`}><ChatCircleText className="h-4 w-4" /></a>}
              {r.email && <a href={`mailto:${r.email}`} className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label={`Email ${r.who}`}><Mail className="h-4 w-4" /></a>}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───── Safety & consent (guardian only)
const PURPOSES: { key: string; label: string; help: string }[] = [
  { key: 'sms_notifications', label: 'SMS alerts', help: 'Absence, bus, sick bay and fee messages by SMS' },
  { key: 'photos', label: 'Photos', help: 'School may use photos of your child in newsletters and events' },
  { key: 'ai_assistance', label: 'AI assistance', help: 'EduOS AI may use your child’s school records to answer staff questions' },
  { key: 'location_attendance', label: 'Location for attendance', help: 'Phone location may confirm arrival (not used yet by most schools)' },
];

export function SafetyAndConsent({ day, onChanged }: { day: ChildDay; onChanged: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (day.relation !== 'guardian') return null;
  const state = Object.fromEntries(day.consents.map((c) => [c.purpose, c.granted]));
  const change = async (purpose: string, granted: boolean) => {
    setBusy(purpose);
    try {
      await api.post(`/portal/child/${day.child.id}/consents`, { purpose, granted });
      toast(granted ? 'Consent given. Thank you.' : 'Consent withdrawn. The school has been updated.');
      onChanged();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card title="Safety & consent" subtitle="Your choices are recorded with the date (Kenya Data Protection Act 2019)">
      <div className="border-b border-surface-line px-5 py-3">
        <p className="mb-2 flex items-center gap-1.5 text-sm font-medium"><ShieldCheck className="h-4 w-4 text-brand" /> Who may pick up {day.child.firstName}</p>
        <ul className="space-y-1">
          {day.pickup.map((p) => (
            <li key={p.name} className="flex items-center justify-between text-sm">
              <span>{p.name} <span className="text-xs capitalize text-ink-soft">({p.relationship})</span></span>
              <Badge tone={p.canPickup ? 'ok' : 'bad'}>{p.canPickup ? 'Allowed' : 'Not allowed'}</Badge>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink-soft">To change this list, call the school office: the gate checks it at every early pick-up.</p>
      </div>
      <div className="space-y-4 p-5">
        {PURPOSES.map((p) => (
          <Toggle key={p.key} label={p.label} description={p.help} checked={state[p.key] === true} disabled={busy === p.key} onChange={(v) => change(p.key, v)} />
        ))}
      </div>
    </Card>
  );
}

// ───── Recent SMS alerts the parent received
export function RecentAlerts({ day }: { day: ChildDay }) {
  if (day.relation !== 'guardian' || !day.alerts.length) return null;
  return (
    <Card title="Messages from school" subtitle="The latest SMS sent to your phone">
      <ul className="divide-y divide-surface-line">
        {day.alerts.map((a, i) => (
          <li key={i} className="flex gap-3 px-5 py-2.5 text-sm">
            <Bell className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
            <span className="min-w-0 flex-1"><span className="block">{a.body}</span><span className="block text-xs text-ink-faint">{timeAgo(a.createdAt)}{a.status === 'simulated' && ' · demo (not actually sent)'}</span></span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───── Young learner home (kid-friendly)
export function KidHome({ studentId, firstName, className, attendance, todayStatus, classTeacher }: { studentId: string; firstName: string; className: string | null; attendance: { present: number; late: number; absent: number }; todayStatus?: string; classTeacher: string | null }) {
  const day = useChildDay(studentId);
  const daysAtSchool = attendance.present + attendance.late;
  const stars = Math.min(5, Math.floor(daysAtSchool / 10));
  return (
    <div className="space-y-4">
      <div className="rounded-3xl bg-brand p-6 text-white">
        <Sun className="h-8 w-8 text-amber-200" />
        <h1 className="mt-3 text-3xl font-bold">Hi {firstName}! 👋</h1>
        <p className="mt-1 text-lg text-white/85">{className}{classTeacher ? ` · ${classTeacher}` : ''}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="card p-4 text-center">
          <p className="text-sm font-medium text-ink-soft">Today</p>
          <p className="mt-1 text-xl font-bold">{todayStatus === 'present' ? 'At school ✅' : todayStatus === 'late' ? 'Here ⏰' : todayStatus ? 'At home 🏠' : 'Not yet'}</p>
        </div>
        <div className="card p-4 text-center">
          <p className="text-sm font-medium text-ink-soft">My school days</p>
          <p className="mt-1 text-3xl font-bold text-brand">{daysAtSchool}</p>
          <p className="text-lg" aria-label={`${stars} stars`}>{'⭐'.repeat(stars) || '🌱'}</p>
        </div>
      </div>
      {!day.data ? (day.error ? null : <Skeleton className="h-40" />) : (
        <>
          <TodayLessons day={day.data} kid />
          <MyHomeworkCard studentId={studentId} />
          <TodayMenu day={day.data} kid />
          <RecentResults day={day.data} kid />
          {day.data.nextEvent && (
            <div className="card flex items-center gap-3 p-4">
              <Star className="h-6 w-6 shrink-0 text-amber-400" />
              <span><span className="block text-sm text-ink-soft">Coming soon</span><span className="block font-semibold">{day.data.nextEvent.title} · {fmtDate(day.data.nextEvent.startsOn, { weekday: 'short', day: 'numeric', month: 'short' })}</span></span>
            </div>
          )}
        </>
      )}
      <Link to="/app/profile" className="card flex items-center gap-3 p-4 hover:bg-surface-sunken"><UserRound className="h-5 w-5 text-brand" /><span className="font-medium">About me</span></Link>
    </div>
  );
}

// ───── Teacher: notes from parents
export function ParentNotesCard() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, reload } = useApi<any[]>(can('attendance.record', 'attendance.record.any', 'students.view.assigned') ? '/portal/notes' : null);
  const [replying, setReplying] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const KIND: Record<string, string> = { absence: 'Absent', late: 'Coming late', early_pickup: 'Early pick-up', message: 'Message' };
  const send = async (id: string) => {
    setBusy(true);
    try {
      const r = await api.post<any>(`/portal/notes/${id}/reply`, { reply: text });
      toast(r.sms?.queued ? 'Reply sent. The parent also gets it by SMS.' : 'Reply saved. The parent sees it in the portal.');
      setReplying(null);
      setText('');
      reload();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const fresh = data.filter((n) => n.status === 'new').length;
  return (
    <Card title="Notes from parents" subtitle={fresh ? `${fresh} new` : 'Absences, late arrivals, early pick-ups and messages'}>
      {data.length === 0 ? <p className="px-5 py-5 text-sm text-ink-soft">No notes right now.</p> : (
        <ul className="divide-y divide-surface-line">
          {data.slice(0, 6).map((n) => (
            <li key={n.id} className="px-5 py-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <Link to={`/app/students/${n.studentId}`} className="font-medium hover:text-brand">{n.learner} <span className="text-xs font-normal text-ink-soft">· {n.className}</span></Link>
                <Badge tone={n.status === 'new' ? 'warn' : n.status === 'replied' ? 'ok' : 'neutral'}>{KIND[n.kind]}{n.forDate ? ` · ${fmtDate(n.forDate)}` : ''}</Badge>
              </div>
              <p className="mt-0.5 text-ink-soft">“{n.body}” <span className="text-xs">— {n.guardian}</span></p>
              {n.reply ? <p className="mt-1 text-xs text-growth">You replied: {n.reply}</p> : replying === n.id ? (
                <div className="mt-2 flex gap-2">
                  <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Thanks for letting us know…" autoFocus />
                  <Button size="sm" loading={busy} disabled={text.trim().length < 2} onClick={() => send(n.id)}>Send</Button>
                </div>
              ) : (
                <div className="mt-1 flex gap-3 text-xs">
                  <button className="font-medium text-brand" onClick={() => { setReplying(n.id); setText(''); }}>Reply</button>
                  {n.guardianPhone && <a className="font-medium text-ink-soft hover:text-ink" href={`tel:${n.guardianPhone}`}>Call</a>}
                  {n.status === 'new' && <button className="font-medium text-ink-soft hover:text-ink" onClick={() => api.post(`/portal/notes/${n.id}/reply`, { seenOnly: true }).then(reload)}>Mark seen</button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───── Teacher: assessments still to finish
export function AssessmentsToFinishCard() {
  const { can } = useAuth();
  const { data } = useApi<any>(can('assessments.record', 'assessments.manage') ? '/assessments/insights' : null);
  if (!data) return null;
  const pending = (data.pendingRecording ?? []) as any[];
  const stale = (data.staleAreas ?? []) as any[];
  if (!pending.length && !stale.length) return null;
  return (
    <Card title="Assessments to finish" subtitle="Results not yet recorded, and areas with nothing assessed for 14+ days">
      <ul className="divide-y divide-surface-line">
        {pending.slice(0, 4).map((p) => (
          <li key={p.assessmentId}>
            <Link to={`/app/assessments/${p.assessmentId}`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-surface-sunken">
              <span className="min-w-0"><span className="block truncate font-medium">{p.title}</span><span className="block text-xs text-ink-soft">{p.className} · {p.subjectName}</span></span>
              <Badge tone="warn">{p.recorded}/{p.learners} recorded</Badge>
            </Link>
          </li>
        ))}
        {stale.slice(0, 3).map((s) => (
          <li key={s.classId + s.subjectId} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
            <span className="min-w-0"><span className="block truncate font-medium">{s.subjectName}</span><span className="block text-xs text-ink-soft">{s.className}</span></span>
            <Badge>{s.daysSince == null ? 'Never assessed' : `${s.daysSince} days ago`}</Badge>
          </li>
        ))}
      </ul>
    </Card>
  );
}

