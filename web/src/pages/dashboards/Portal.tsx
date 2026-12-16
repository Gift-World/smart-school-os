import { useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Phone, Mail, Check, Star, Sun, UserRound, ShieldCheck } from '../../components/icons';
import { ForkKnife, ChatCircleText, PaperPlaneRight, Bell } from '@phosphor-icons/react';
import { useApi } from '../../lib/hooks';
import { MyHomeworkCard } from '../homework';
import { api, fieldError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useT, type Key } from '../../lib/i18n';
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
  return useApi<ChildDay>(studentId ? `/portal/child/${studentId}` : null, { live: true });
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
  const t = useT();
  if (!day.lessons.length)
    return (
      <Card title={kid ? t('portal.myDay') : t('portal.childDay', { name: day.child.firstName })}>
        <p className="px-5 py-5 text-sm text-ink-soft">{[0, 6].includes(new Date(day.today + 'T00:00:00Z').getUTCDay()) ? t('portal.weekend') : t('portal.noLessons')}</p>
      </Card>
    );
  const now = day.nowMinutes;
  const current = day.lessons.findIndex((l) => now >= mins(l.startsAt) && now < mins(l.endsAt));
  const next = day.lessons.findIndex((l) => mins(l.startsAt) > now);
  return (
    <Card title={kid ? t('portal.myLessons') : t('portal.childLessons', { name: day.child.firstName })} subtitle={t('portal.lessonsCount', { n: day.lessons.length, class: day.child.className ?? '' })}>
      <ul className="divide-y divide-surface-line">
        {day.lessons.map((l, i) => {
          const done = mins(l.endsAt) <= now;
          return (
            <li key={l.period + l.startsAt} className={clsx('flex items-center gap-3 px-5 py-2.5', i === current && 'bg-brand-soft', done && 'opacity-55')}>
              <span className="w-12 shrink-0 text-xs tabular-nums text-ink-soft">{l.startsAt}</span>
              {kid && <span className="text-xl" aria-hidden>{emojiFor(l.subject)}</span>}
              <span className="min-w-0 flex-1">
                <span className={clsx('block truncate font-medium', kid ? 'text-base' : 'text-sm')}>{l.subject}</span>
                <span className="block truncate text-xs text-ink-soft">{l.teacher ?? t('portal.teacherTbc')}{l.isCover && t('portal.covering')}{l.room && ` · ${l.room}`}</span>
              </span>
              {i === current ? <Badge tone="brand">{t('portal.now')}</Badge> : i === next ? <Badge>{t('portal.next')}</Badge> : done ? <Check className="h-4 w-4 text-growth" /> : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

// ───── Lunch menu
const MEAL_KEY: Record<string, Key> = { breakfast: 'meal.breakfast', tea: 'meal.tea', lunch: 'meal.lunch', supper: 'meal.supper' };

export function TodayMenu({ day, kid }: { day: ChildDay; kid?: boolean }) {
  const t = useT();
  if (!day.menu.length) return null;
  return (
    <Card title={kid ? t('portal.lunchKid') : t('portal.meals')}>
      <ul className="divide-y divide-surface-line">
        {day.menu.map((m) => (
          <li key={m.meal} className="flex items-center gap-3 px-5 py-2.5 text-sm">
            <ForkKnife className="h-4 w-4 shrink-0 text-brand" />
            <span className="w-24 shrink-0 leading-tight text-ink-soft first-letter:uppercase">{MEAL_KEY[m.meal] ? t(MEAL_KEY[m.meal]) : m.meal}</span>
            <span className="min-w-0 font-medium">{m.dish}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───── Recent results
export function RecentResults({ day, kid }: { day: ChildDay; kid?: boolean }) {
  const t = useT();
  if (!day.results.length) return null;
  const kidWord: Record<string, string> = { EE: t('kid.EE'), ME: t('kid.ME'), AE: t('kid.AE'), BE: t('kid.BE') };
  return (
    <Card title={kid ? t('portal.myWork') : t('portal.recentResults')} subtitle={kid ? undefined : t('portal.recentResultsSub')}>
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
const KINDS: { key: 'absence' | 'late' | 'early_pickup' | 'message'; label: Key; hint: Key }[] = [
  { key: 'absence', label: 'note.absence', hint: 'note.absenceHint' },
  { key: 'late', label: 'note.late', hint: 'note.lateHint' },
  { key: 'early_pickup', label: 'note.early', hint: 'note.earlyHint' },
  { key: 'message', label: 'note.message', hint: 'note.messageHint' },
];

export function TellTheSchool({ day, onSent }: { day: ChildDay; onSent: () => void }) {
  const toast = useToast();
  const t = useT();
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
      toast(r.teacher ? t('tell.sentTo', { name: r.teacher }) : t('tell.sent'));
      onSent();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const k = KINDS.find((x) => x.key === kind)!;
  return (
    <Card title={t('tell.title')} subtitle={t('tell.sub', { who: day.child.classTeacher ?? t('tell.classTeacher') })}>
      <div className="space-y-3 p-5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {KINDS.map((x) => (
            <button key={x.key} onClick={() => setKind(x.key)} aria-pressed={kind === x.key} className={clsx('min-h-[40px] rounded-xl border px-2 py-2 text-sm font-medium leading-tight transition', kind === x.key ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line hover:bg-surface-sunken')}>
              {t(x.label)}
            </button>
          ))}
        </div>
        {kind !== 'message' && (
          <Field label={t('tell.date')}><Input type="date" value={date} min={day.today} onChange={(e) => setDate(e.target.value)} /></Field>
        )}
        <Field label={t('tell.note')} error={fieldError(err, 'body')} hint={t(k.hint)}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className="input min-h-[84px] py-2" placeholder={t(k.hint)} />
        </Field>
        {err instanceof Error && !fieldError(err, 'body') && <p className="text-sm text-bad">{err.message}</p>}
        <Button className="w-full sm:w-auto" disabled={text.trim().length < 2} loading={busy} onClick={send}><PaperPlaneRight className="h-4 w-4" /> {t('tell.send')}</Button>
      </div>
      {day.notes.length > 0 && (
        <ul className="divide-y divide-surface-line border-t border-surface-line">
          {day.notes.map((n) => (
            <li key={n.id} className="px-5 py-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 font-medium">{(() => { const k = KINDS.find((x) => x.key === n.kind); return k ? t(k.label) : n.kind; })()}{n.forDate && ` · ${fmtDate(n.forDate)}`}</span>
                <Badge tone={n.status === 'replied' ? 'ok' : n.status === 'seen' ? 'brand' : 'neutral'}>{n.status === 'replied' ? t('tell.replied') : n.status === 'seen' ? t('tell.seen') : t('tell.sentBadge')}</Badge>
              </div>
              <p className="mt-0.5 text-ink-soft">{n.body}</p>
              {n.reply && (
                <p className="mt-2 rounded-xl bg-growth-soft px-3 py-2 text-ink"><span className="font-semibold">{n.repliedBy ?? t('tell.school')}:</span> {n.reply}</p>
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
  const t = useT();
  const c = day.child;
  const rows = [
    c.classTeacher && { who: c.classTeacher, role: t('contacts.classTeacher'), phone: c.classTeacherPhone, email: c.classTeacherEmail },
    { who: c.school, role: t('contacts.office'), phone: c.schoolPhone, email: c.schoolEmail },
  ].filter(Boolean) as { who: string; role: string; phone: string | null; email: string | null }[];
  return (
    <Card title={t('contacts.title')}>
      <ul className="divide-y divide-surface-line">
        {rows.map((r) => (
          <li key={r.role} className="flex items-center justify-between gap-3 px-5 py-3">
            <span className="min-w-0"><span className="block truncate text-sm font-medium">{r.who}</span><span className="block text-xs text-ink-soft">{r.role}</span></span>
            <span className="flex shrink-0 gap-1">
              {r.phone && <a href={`tel:${r.phone}`} className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label={t('contacts.call', { who: r.who })}><Phone className="h-4 w-4" /></a>}
              {r.phone && <a href={`https://wa.me/${r.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer" className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label={t('contacts.whatsapp', { who: r.who })}><ChatCircleText className="h-4 w-4" /></a>}
              {r.email && <a href={`mailto:${r.email}`} className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label={t('contacts.email', { who: r.who })}><Mail className="h-4 w-4" /></a>}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───── Safety & consent (guardian only)
const PURPOSES: { key: string; label: Key; help: Key }[] = [
  { key: 'sms_notifications', label: 'consent.sms', help: 'consent.smsHelp' },
  { key: 'photos', label: 'consent.photos', help: 'consent.photosHelp' },
  { key: 'ai_assistance', label: 'consent.ai', help: 'consent.aiHelp' },
  { key: 'location_attendance', label: 'consent.location', help: 'consent.locationHelp' },
];

export function SafetyAndConsent({ day, onChanged }: { day: ChildDay; onChanged: () => void }) {
  const toast = useToast();
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  if (day.relation !== 'guardian') return null;
  const state = Object.fromEntries(day.consents.map((c) => [c.purpose, c.granted]));
  const change = async (purpose: string, granted: boolean) => {
    setBusy(purpose);
    try {
      await api.post(`/portal/child/${day.child.id}/consents`, { purpose, granted });
      toast(granted ? t('consent.given') : t('consent.withdrawn'));
      onChanged();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card title={t('consent.title')} subtitle={t('consent.sub')}>
      <div className="border-b border-surface-line px-5 py-3">
        <p className="mb-2 flex items-center gap-1.5 text-sm font-medium"><ShieldCheck className="h-4 w-4 shrink-0 text-brand" /> {t('consent.pickup', { name: day.child.firstName })}</p>
        <ul className="space-y-1">
          {day.pickup.map((p) => (
            <li key={p.name} className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0">{p.name} <span className="text-xs capitalize text-ink-soft">({p.relationship})</span></span>
              <Badge tone={p.canPickup ? 'ok' : 'bad'}>{p.canPickup ? t('consent.allowed') : t('consent.notAllowed')}</Badge>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink-soft">{t('consent.changeList')}</p>
      </div>
      <div className="space-y-4 p-5">
        {PURPOSES.map((p) => (
          <Toggle key={p.key} label={t(p.label)} description={t(p.help)} checked={state[p.key] === true} disabled={busy === p.key} onChange={(v) => change(p.key, v)} />
        ))}
      </div>
    </Card>
  );
}

// ───── Recent SMS alerts the parent received
export function RecentAlerts({ day }: { day: ChildDay }) {
  const t = useT();
  if (day.relation !== 'guardian' || !day.alerts.length) return null;
  return (
    <Card title={t('alerts.title')} subtitle={t('alerts.sub')}>
      <ul className="divide-y divide-surface-line">
        {day.alerts.map((a, i) => (
          <li key={i} className="flex gap-3 px-5 py-2.5 text-sm">
            <Bell className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
            <span className="min-w-0 flex-1"><span className="block">{a.body}</span><span className="block text-xs text-ink-faint">{timeAgo(a.createdAt)}{a.status === 'simulated' && t('alerts.demo')}</span></span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───── Young learner home (kid-friendly)
export function KidHome({ studentId, firstName, className, attendance, todayStatus, classTeacher }: { studentId: string; firstName: string; className: string | null; attendance: { present: number; late: number; absent: number }; todayStatus?: string; classTeacher: string | null }) {
  const day = useChildDay(studentId);
  const t = useT();
  const daysAtSchool = attendance.present + attendance.late;
  const stars = Math.min(5, Math.floor(daysAtSchool / 10));
  return (
    <div className="space-y-4">
      <div className="rounded-3xl bg-brand p-6 text-white">
        <Sun className="h-8 w-8 text-amber-200" />
        <h1 className="mt-3 text-3xl font-bold [overflow-wrap:anywhere]">{t('kid.hi', { name: firstName })}</h1>
        <p className="mt-1 text-lg text-white/85">{className}{classTeacher ? ` · ${classTeacher}` : ''}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="card p-4 text-center">
          <p className="text-sm font-medium text-ink-soft">{t('common.today')}</p>
          <p className="mt-1 text-xl font-bold leading-snug">{todayStatus === 'present' ? t('kid.atSchool') : todayStatus === 'late' ? t('kid.here') : todayStatus ? t('kid.atHome') : t('kid.notYet')}</p>
        </div>
        <div className="card p-4 text-center">
          <p className="text-sm font-medium text-ink-soft">{t('kid.mySchoolDays')}</p>
          <p className="mt-1 text-3xl font-bold text-brand">{daysAtSchool}</p>
          <p className="text-lg" aria-label={t('kid.stars', { n: stars })}>{'⭐'.repeat(stars) || '🌱'}</p>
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
              <span><span className="block text-sm text-ink-soft">{t('kid.comingSoon')}</span><span className="block font-semibold">{day.data.nextEvent.title} · {fmtDate(day.data.nextEvent.startsOn, { weekday: 'short', day: 'numeric', month: 'short' })}</span></span>
            </div>
          )}
        </>
      )}
      <Link to="/app/profile" className="card flex items-center gap-3 p-4 hover:bg-surface-sunken"><UserRound className="h-5 w-5 text-brand" /><span className="font-medium">{t('kid.aboutMe')}</span></Link>
    </div>
  );
}

// ───── Teacher: notes from parents
export function ParentNotesCard() {
  const { can } = useAuth();
  const toast = useToast();
  const t = useT();
  const { data, reload } = useApi<any[]>(can('attendance.record', 'attendance.record.any', 'students.view.assigned') ? '/portal/notes' : null);
  const [replying, setReplying] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const KIND: Record<string, string> = Object.fromEntries(KINDS.map((k) => [k.key, t(k.label)]));
  const send = async (id: string) => {
    setBusy(true);
    try {
      const r = await api.post<any>(`/portal/notes/${id}/reply`, { reply: text });
      toast(r.sms?.queued ? t('tnotes.sentSms') : t('tnotes.saved'));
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
    <Card title={t('tnotes.title')} subtitle={fresh ? t('tnotes.new', { n: fresh }) : t('tnotes.sub')}>
      {data.length === 0 ? <p className="px-5 py-5 text-sm text-ink-soft">{t('tnotes.none')}</p> : (
        <ul className="divide-y divide-surface-line">
          {data.slice(0, 6).map((n) => (
            <li key={n.id} className="px-5 py-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <Link to={`/app/students/${n.studentId}`} className="min-w-0 font-medium hover:text-brand">{n.learner} <span className="text-xs font-normal text-ink-soft">· {n.className}</span></Link>
                <Badge tone={n.status === 'new' ? 'warn' : n.status === 'replied' ? 'ok' : 'neutral'}>{KIND[n.kind]}{n.forDate ? ` · ${fmtDate(n.forDate)}` : ''}</Badge>
              </div>
              <p className="mt-0.5 text-ink-soft">“{n.body}” <span className="text-xs">— {n.guardian}</span></p>
              {n.reply ? <p className="mt-1 text-xs text-growth">{t('tnotes.youReplied', { reply: n.reply })}</p> : replying === n.id ? (
                <div className="mt-2 flex gap-2">
                  <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('tnotes.placeholder')} autoFocus />
                  <Button size="sm" loading={busy} disabled={text.trim().length < 2} onClick={() => send(n.id)}>{t('common.send')}</Button>
                </div>
              ) : (
                <div className="mt-1 flex gap-3 text-xs">
                  <button className="font-medium text-brand" onClick={() => { setReplying(n.id); setText(''); }}>{t('tnotes.reply')}</button>
                  {n.guardianPhone && <a className="font-medium text-ink-soft hover:text-ink" href={`tel:${n.guardianPhone}`}>{t('tnotes.call')}</a>}
                  {n.status === 'new' && <button className="font-medium text-ink-soft hover:text-ink" onClick={() => api.post(`/portal/notes/${n.id}/reply`, { seenOnly: true }).then(reload)}>{t('tnotes.markSeen')}</button>}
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
  const t = useT();
  const { data } = useApi<any>(can('assessments.record', 'assessments.manage') ? '/assessments/insights' : null);
  if (!data) return null;
  const pending = (data.pendingRecording ?? []) as any[];
  const stale = (data.staleAreas ?? []) as any[];
  if (!pending.length && !stale.length) return null;
  return (
    <Card title={t('afin.title')} subtitle={t('afin.sub')}>
      <ul className="divide-y divide-surface-line">
        {pending.slice(0, 4).map((p) => (
          <li key={p.assessmentId}>
            <Link to={`/app/assessments/${p.assessmentId}`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-surface-sunken">
              <span className="min-w-0"><span className="block truncate font-medium">{p.title}</span><span className="block text-xs text-ink-soft">{p.className} · {p.subjectName}</span></span>
              <Badge tone="warn">{t('afin.recorded', { a: p.recorded, b: p.learners })}</Badge>
            </Link>
          </li>
        ))}
        {stale.slice(0, 3).map((s) => (
          <li key={s.classId + s.subjectId} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
            <span className="min-w-0"><span className="block truncate font-medium">{s.subjectName}</span><span className="block text-xs text-ink-soft">{s.className}</span></span>
            <Badge>{s.daysSince == null ? t('afin.never') : t('afin.daysAgo', { n: s.daysSince })}</Badge>
          </li>
        ))}
      </ul>
    </Card>
  );
}

