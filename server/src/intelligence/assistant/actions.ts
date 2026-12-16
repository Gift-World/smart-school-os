import { randomUUID } from 'node:crypto';
import { can } from '../../core/identity/context.js';
import type { AssistantContext, Proposal } from './types.js';
import { longDate } from './nlp.js';
import { money } from './format.js';
import { tenant } from '../../core/identity/context.js';
import { clock } from '../../core/lib/time.js';
import { planningYear, sectionLabel } from '../../operations/academics/sections.js';
import { knownNames } from '../../operations/academics/setup.js';
import { understand, type Change } from '../../operations/academics/understand.js';

/**
 * Proposal builders shared by both engines. Each one checks the user's permissions,
 * looks up what it needs through the user's own tools, and describes exactly what will
 * happen. None of them writes anything: the client calls `request` only after Confirm.
 */
export type Built = Proposal | { error: string };

const AUDIENCE_LABEL: Record<string, string> = { all: 'Everyone', staff: 'Staff', parents: 'Parents', students: 'Learners' };

export function announcementProposal(ctx: AssistantContext, input: { title: string; body: string; audience: string[] }): Built {
  if (!can(ctx.auth, 'announcements.publish')) return { error: 'Your role cannot publish announcements.' };
  const audience = [...new Set(input.audience.filter((a) => a in AUDIENCE_LABEL))];
  const title = input.title.trim().slice(0, 120);
  const body = input.body.trim().slice(0, 4000);
  if (title.length < 3 || body.length < 3) return { error: 'The announcement needs a title and a message.' };
  return {
    id: randomUUID(),
    kind: 'announcement',
    title: 'Publish announcement',
    summary: `Publishes "${title}" on the Announcements page${audience.includes('parents') || audience.includes('all') ? ' and the parent portal' : ''}. No SMS is sent.`,
    details: [
      { label: 'Title', value: title },
      { label: 'Audience', value: (audience.length ? audience : ['all']).map((a) => AUDIENCE_LABEL[a]).join(', ') },
    ],
    preview: body,
    editable: [
      { field: 'title', label: 'Title', max: 120 },
      { field: 'body', label: 'Message', multiline: true, max: 4000 },
    ],
    request: { method: 'POST', path: '/announcements', body: { title, body, audience: audience.length ? audience : ['all'] } },
    confirmLabel: 'Publish',
    successText: 'Announcement published.',
  };
}

export async function feeRemindersProposal(ctx: AssistantContext, input: { classId?: string; className?: string; minBalance?: number }): Promise<Built> {
  if (!can(ctx.auth, 'finance.manage', 'finance.collect') || !can(ctx.auth, 'messages.send'))
    return { error: 'Sending fee reminders needs finance and messaging permissions, which your role does not have.' };
  const minBalance = input.minBalance && input.minBalance > 0 ? input.minBalance : 1;
  const pv = await ctx.tools.call('fee_reminders_preview', { classId: input.classId, minBalance });
  if (!pv.ok) return { error: pv.error };
  const p = pv.data;
  const who = input.className ?? 'the whole school';
  if (!p.willSend) return { error: `No guardians in ${who} can receive a fee reminder right now (${p.learners} learner${p.learners === 1 ? '' : 's'} owing; ${p.noConsent} without SMS consent, ${p.noPhone} without a phone number).` };
  return {
    id: randomUUID(),
    kind: 'fee_reminders',
    title: `Send fee reminders · ${input.className ?? 'whole school'}`,
    summary: `Queues ${p.willSend} SMS fee reminder${p.willSend === 1 ? '' : 's'} to guardians in ${who} with a balance of at least ${money(ctx, minBalance)}.`,
    details: [
      { label: 'Learners owing', value: String(p.learners) },
      { label: 'Total balance', value: money(ctx, p.totalBalance) },
      { label: 'SMS to send', value: String(p.willSend) },
      { label: 'Skipped', value: `${p.noConsent} no SMS consent · ${p.noPhone} no phone` },
    ],
    preview: p.sample ? `Sample: ${p.sample}` : undefined,
    request: { method: 'POST', path: '/finance/reminders', body: { ...(input.classId ? { classId: input.classId } : {}), minBalance } },
    confirmLabel: `Send ${p.willSend} SMS`,
    successText: 'Fee reminders queued.',
  };
}

export async function coverProposal(ctx: AssistantContext, input: { slotId: string; date?: string; teacherId: string }): Promise<Built> {
  if (!can(ctx.auth, 'timetable.manage')) return { error: 'Only timetable managers can assign lesson cover.' };
  const date = input.date ?? ctx.today;
  const r = await ctx.tools.call('cover_day', { date: date === ctx.today ? undefined : date });
  if (!r.ok) return { error: r.error };
  const lesson = (r.data.lessons as any[]).find((l) => l.slotId === input.slotId);
  if (!lesson) return { error: 'That lesson does not need cover on that day.' };
  const sug = (lesson.suggestions as any[]).find((s) => s.teacherId === input.teacherId);
  if (!sug) return { error: 'That teacher is not free for this lesson. Pick one of the suggested teachers.' };
  return {
    id: randomUUID(),
    kind: 'cover',
    title: `Assign cover · ${lesson.className} ${lesson.periodName}`,
    summary: `${sug.name} covers ${lesson.subjectName} for ${lesson.className} (${lesson.periodName}, ${lesson.startsAt}) on ${longDate(date)}, while ${lesson.teacherName} is away (${lesson.reasonLabel}). ${sug.name.split(' ')[0]} is notified.`,
    details: [
      { label: 'Lesson', value: `${lesson.subjectName} · ${lesson.className}` },
      { label: 'When', value: `${longDate(date)}, ${lesson.periodName} (${lesson.startsAt}–${lesson.endsAt})` },
      { label: 'Cover teacher', value: `${sug.name}${sug.sameSubject ? ' · teaches this subject' : ''} · ${sug.lessonsToday} lesson${sug.lessonsToday === 1 ? '' : 's'} that day` },
    ],
    request: { method: 'POST', path: '/timetable/cover', body: { slotId: input.slotId, date, teacherId: input.teacherId } },
    confirmLabel: 'Assign cover',
    successText: `Cover assigned to ${sug.name}.`,
  };
}

export async function leaveProposal(ctx: AssistantContext, input: { leaveId: string; decision: 'approve' | 'decline'; note?: string }): Promise<Built> {
  if (!can(ctx.auth, 'leave.manage')) return { error: 'Only leave managers can approve or decline leave.' };
  const r = await ctx.tools.call('leave_requests', { status: 'pending' });
  if (!r.ok) return { error: r.error };
  const l = (r.data as any[]).find((x) => x.id === input.leaveId);
  if (!l) return { error: 'That leave request is no longer pending.' };
  const approve = input.decision === 'approve';
  const kind = String(l.kind).replace(/^\w/, (c: string) => c.toUpperCase());
  return {
    id: randomUUID(),
    kind: 'leave_decision',
    title: `${approve ? 'Approve' : 'Decline'} leave · ${l.staffName}`,
    summary: `${approve ? 'Approves' : 'Declines'} ${l.staffName}'s ${kind.toLowerCase()} leave (${longDate(l.startsOn)} to ${longDate(l.endsOn)}, ${l.workingDays} working day${l.workingDays === 1 ? '' : 's'}). ${l.staffName.split(' ')[0]} gets an SMS.`,
    details: [
      { label: 'Type', value: `${kind} leave` },
      { label: 'Dates', value: `${longDate(l.startsOn)} – ${longDate(l.endsOn)}` },
      ...(l.reason ? [{ label: 'Reason', value: String(l.reason) }] : []),
      ...(l.balance?.remaining != null ? [{ label: 'Days left this year', value: `${l.balance.remaining} (before this request)` }] : []),
    ],
    editable: [{ field: 'note', label: 'Note to staff member (optional)', max: 300 }],
    request: { method: 'POST', path: `/leave/${l.id}/decide`, body: { decision: input.decision, note: input.note ?? '' } },
    confirmLabel: approve ? 'Approve leave' : 'Decline leave',
    successText: `Leave ${approve ? 'approved' : 'declined'}.`,
    tone: approve ? 'brand' : 'danger',
  };
}

export function insightAckProposal(ctx: AssistantContext, input: { key: string; title: string }): Built {
  if (!can(ctx.auth, 'insights.manage')) return { error: 'Your role cannot acknowledge insights.' };
  if (!/^[a-z_]{3,40}$/.test(input.key)) return { error: 'Unknown insight.' };
  return {
    id: randomUUID(),
    kind: 'insight_ack',
    title: 'Acknowledge insight',
    summary: `Marks "${input.title}" as acknowledged for today, so your team knows it is being handled.`,
    details: [{ label: 'Insight', value: input.title }],
    editable: [{ field: 'note', label: 'Note (optional)', max: 300 }],
    request: { method: 'POST', path: `/insights/${input.key}/status`, body: { status: 'acknowledged', note: '' } },
    confirmLabel: 'Acknowledge',
    successText: 'Insight acknowledged.',
  };
}

const LEADERS = ['sections', 'dayBoarding', 'ownership', 'learnerMix'];
const KIND_WORD: Record<string, string> = { both: 'day and boarding', faith: 'faith-based', mixed: 'boys and girls' };

/** "Add French under Languages": the same reader the setup page uses, shown as a card to confirm. */
export async function setupProposal(ctx: AssistantContext, text: string): Promise<Built | null> {
  if (!can(ctx.auth, 'academics.manage')) return { error: 'Only people who manage the school structure can add subjects, departments or classes.' };
  const known = await tenant(ctx.auth, (tx) => knownNames(tx, ctx.auth));
  const all = understand(text, known, planningYear(clock.now()));
  const changes = all.filter((x) => x.op !== 'name' && x.op !== 'county' && !x.op.endsWith('.remove') && (!LEADERS.includes(x.op) || can(ctx.auth, 'institution.manage')));
  if (!changes.length) return all.some((x) => x.op.endsWith('.remove')) ? { error: 'Removing is done on the [School structure](/app/setup/academics) page, where you can see what uses it first.' } : null;
  const line = (x: Change): { label: string; value: string } => {
    switch (x.op) {
      case 'subject.add': return { label: 'Add', value: `${x.name}${x.department ? ` under ${x.department}` : ''}${x.levels?.length ? ` for ${x.levels.join(', ')}` : ''}` };
      case 'department.add': return { label: 'New department', value: `${x.name}${x.subjects?.length ? `: ${x.subjects.join(', ')}` : ''}` };
      case 'streams': return { label: 'Streams', value: `${x.value.join(', ')} in ${x.levels === 'all' ? 'every class' : x.levels.join(', ')}` };
      case 'sections': return { label: 'The school has', value: x.value.map(sectionLabel).join(', ') };
      case 'levels': return { label: 'Classes', value: x.value.join(', ') };
      default: return { label: 'The school is', value: KIND_WORD[(x as { value: string }).value] ?? (x as { value: string }).value };
    }
  };
  return {
    id: randomUUID(),
    kind: 'setup',
    title: 'Change the school structure',
    summary: 'This is what I understood. Nothing you already have is removed.',
    details: changes.slice(0, 20).map(line),
    request: { method: 'POST', path: '/academics/changes', body: { changes } },
    confirmLabel: 'Yes, do it',
    successText: 'Done. It is in School structure now.',
  };
}

export type SmsAudience = { type: 'parents_all' } | { type: 'parents_classes'; classIds: string[] } | { type: 'staff_all' };

export async function smsProposal(ctx: AssistantContext, input: { audience: SmsAudience; audienceLabel: string; body: string }): Promise<Built> {
  if (!can(ctx.auth, 'messages.send')) return { error: 'Your role cannot send SMS.' };
  const body = input.body.trim().slice(0, 918);
  if (body.length < 5) return { error: 'Tell me what the message should say.' };
  const pv = await ctx.tools.call('sms_preview', { audience: input.audience, body });
  if (!pv.ok) return { error: pv.error };
  const p = pv.data;
  if (!p.recipients) return { error: `Nobody in ${input.audienceLabel} can receive SMS (check consent and phone numbers).` };
  return {
    id: randomUUID(),
    kind: 'sms',
    title: `Send SMS · ${input.audienceLabel}`,
    summary: `Queues an SMS to ${p.recipients} recipient${p.recipients === 1 ? '' : 's'} (${input.audienceLabel}).`,
    details: [
      { label: 'Recipients', value: String(p.recipients) },
      { label: 'Skipped', value: String(p.skipped ?? 0) },
      ...(p.estimatedCost != null ? [{ label: 'Estimated cost', value: money(ctx, p.estimatedCost) }] : []),
    ],
    preview: body,
    editable: [{ field: 'body', label: 'Message', multiline: true, max: 918 }],
    request: { method: 'POST', path: '/messages/send', body: { audience: input.audience, body, template: 'general_notice' } },
    confirmLabel: `Send ${p.recipients} SMS`,
    successText: 'Messages queued.',
  };
}

const EVENT_KINDS = ['term', 'holiday', 'exam', 'meeting', 'sports', 'parents_day', 'trip', 'other'] as const;
const EVENT_AUDIENCES = ['everyone', 'staff', 'parents', 'learners'] as const;

export function guessEventKind(text: string): (typeof EVENT_KINDS)[number] {
  const t = text.toLowerCase();
  if (/sport|games|athletic|tournament|race|football/.test(t)) return 'sports';
  if (/parents?'? day|open day|academic day/.test(t)) return 'parents_day';
  if (/meeting|agm|briefing|conference/.test(t)) return 'meeting';
  if (/exam|test|assessment|kpsea|kjsea|kcse/.test(t)) return 'exam';
  if (/trip|excursion|tour/.test(t)) return 'trip';
  if (/holiday|half term|half-term|midterm|closing|break/.test(t)) return 'holiday';
  return 'other';
}

export function calendarEventProposal(ctx: AssistantContext, input: { title: string; startsOn: string; kind?: string; audience?: string; description?: string; location?: string }): Built {
  if (!can(ctx.auth, 'calendar.manage')) return { error: 'Your role cannot add school calendar events.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startsOn)) return { error: 'The event needs a date.' };
  const title = input.title.trim().slice(0, 160);
  if (title.length < 2) return { error: 'The event needs a title.' };
  const kind = (EVENT_KINDS as readonly string[]).includes(input.kind ?? '') ? input.kind! : guessEventKind(title);
  const audience = (EVENT_AUDIENCES as readonly string[]).includes(input.audience ?? '') ? input.audience! : 'everyone';
  return {
    id: randomUUID(),
    kind: 'calendar_event',
    title: 'Add to school calendar',
    summary: `Adds "${title}" to the school calendar on ${longDate(input.startsOn)} (all day), visible to ${audience}.`,
    details: [
      { label: 'Event', value: title },
      { label: 'Date', value: longDate(input.startsOn) },
      { label: 'Type', value: kind.replace('_', ' ') },
      { label: 'Visible to', value: audience },
    ],
    editable: [{ field: 'title', label: 'Title', max: 160 }],
    request: { method: 'POST', path: '/calendar/events', body: { title, kind, startsOn: input.startsOn, allDay: true, audience, ...(input.description ? { description: input.description.slice(0, 2000) } : {}), ...(input.location ? { location: input.location.slice(0, 160) } : {}) } },
    confirmLabel: 'Add event',
    successText: 'Event added to the calendar.',
  };
}
