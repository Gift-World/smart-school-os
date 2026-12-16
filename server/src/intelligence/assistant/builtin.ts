import { can } from '../../core/identity/context.js';
import type { Permission } from '../../core/authz/permissions.js';
import type { AssistantContext, Engine, Proposal, Reply } from './types.js';
import { after, cap, classRef, has, levenshtein, longDate, matchClasses, nameCandidates, parse, resolveDay, type Parsed } from './nlp.js';
import { canOpen, findPage, PAGES, pageLabel } from './pages.js';
import { link, list, money, plural } from './format.js';
import { announcementProposal, calendarEventProposal, coverProposal, feeRemindersProposal, insightAckProposal, leaveProposal, smsProposal, setupProposal, type Built, type SmsAudience } from './actions.js';
import { pct, rateTone, sanitizeBlocks, table, type Block, type Tone } from './blocks.js';

/**
 * The built-in assistant: a deterministic intent engine for everyday school operations.
 * It needs no external service, so it is always available and no data leaves Owlbrain.
 * Every answer is assembled from the user's own permission-scoped API calls (tools.ts).
 */
type Ctx = AssistantContext;
type Out = Omit<Reply, 'sources'>;

const FIN_VIEW: Permission[] = ['finance.view', 'finance.collect', 'finance.manage'];
const REPORT_PERMS: Permission[] = ['assessments.record', 'assessments.manage', 'reports.view', 'children.view', 'self.view'];
const STUDENT_PERMS: Permission[] = ['students.view', 'students.view.assigned', 'students.manage'];

const out = (intent: string, text: string, extra: Partial<Out> = {}): Out => ({ intent, text, proposals: [], suggestions: [], ...extra });

function refuse(intent: string, what: string, who: string, ctx: Ctx): Out {
  return out(intent, `I can't share ${what} with your role. ${who} can see this. If you need it for your work, ask your administrator to review your role.`, {
    refused: true,
    suggestions: roleSuggestions(ctx).slice(0, 3),
  });
}

/** Links only to pages the user can open. */
function safeLink(ctx: Ctx, label: string, path: string) {
  return canOpen(ctx.auth, path) ? link(label, path) : label;
}

function pushProposal(target: Proposal[], notes: string[], b: Built) {
  if ('error' in b) notes.push(b.error);
  else target.push(b);
}

// ───── Roles and suggestions
type RoleKind = 'leader' | 'teacher' | 'bursar' | 'parent' | 'learner' | 'driver' | 'staff';
export function roleKind(ctx: Pick<Ctx, 'auth'>): RoleKind {
  const a = ctx.auth;
  if (can(a, 'children.view') && a.activeRole?.dashboard === 'parent') return 'parent';
  if (can(a, 'self.view') && a.activeRole?.dashboard === 'student') return 'learner';
  if (can(a, 'insights.view')) return 'leader';
  if (can(a, 'finance.view', 'finance.collect')) return 'bursar';
  if (can(a, 'attendance.record')) return 'teacher';
  if (can(a, 'transport.operate')) return 'driver';
  return 'staff';
}

export function roleSuggestions(ctx: Pick<Ctx, 'auth'>): string[] {
  switch (roleKind(ctx)) {
    case 'leader':
      return ['What needs my attention today?', 'Who is absent today?', 'Which lessons need cover?', 'How much did we collect this week?', 'Draft an announcement about sports day on Friday', 'Show pending leave requests'];
    case 'teacher':
      return ['Take my register', 'Who is absent in my class today?', "What's on my timetable today?", 'Which of my learners need follow up?'];
    case 'bursar':
      return ['How much did we collect this week?', 'Who owes the most?', 'Send fee reminders to Grade 6', 'Open fees & payments'];
    case 'parent':
      return ['How are my children doing?', 'What is the fee balance?', 'Show the report card', 'Latest announcements'];
    case 'learner':
      return ['How is my attendance?', 'Show my report card', 'Latest announcements'];
    case 'driver':
      return ['Open transport', 'Latest announcements', "What's on my calendar?"];
    default:
      return ['Latest announcements', "What's on my calendar?", 'Open leave'];
  }
}

// ───── Learner resolution (always within what the user may see)
interface Hit { id: string; name: string; className: string | null; extra?: any }
async function resolveLearners(ctx: Ctx, p: Parsed, stop: string[]): Promise<{ hits: Hit[]; scope: 'children' | 'self' | 'staff' | 'none'; names: string[]; all?: Hit[] }> {
  const names = nameCandidates(p, stop);
  const nameMatch = (full: string) => names.some((n) => full.toLowerCase().split(/\s+/).some((part) => part === n || (n.length >= 5 && levenshtein(part, n, 1) <= 1)));
  if (can(ctx.auth, 'children.view') && !can(ctx.auth, ...STUDENT_PERMS)) {
    const r = await ctx.tools.call('parent_dashboard');
    const all: Hit[] = r.ok ? r.data.children.map((k: any) => ({ id: k.id, name: `${k.firstName} ${k.lastName}`, className: k.className, extra: k })) : [];
    return { hits: names.length ? all.filter((k) => nameMatch(k.name)) : all, scope: 'children', names, all };
  }
  if (can(ctx.auth, 'self.view') && !can(ctx.auth, ...STUDENT_PERMS)) {
    const r = await ctx.tools.call('student_dashboard');
    if (!r.ok) return { hits: [], scope: 'self', names };
    const s = r.data.student;
    const me: Hit = { id: s.id, name: `${s.firstName} ${s.lastName}`, className: s.className, extra: r.data };
    return { hits: !names.length || nameMatch(me.name) ? [me] : [], scope: 'self', names, all: [me] };
  }
  if (can(ctx.auth, ...STUDENT_PERMS)) {
    for (const n of names.slice(0, 3)) {
      const r = await ctx.tools.call('find_learners', { q: n }, { source: 'Learners' });
      if (!r.ok || !r.data.length) continue;
      let rows: any[] = r.data;
      const others = names.filter((x) => x !== n);
      const narrowed = rows.filter((s) => others.some((o) => `${s.firstName} ${s.lastName}`.toLowerCase().includes(o)));
      if (narrowed.length) rows = narrowed;
      return { hits: rows.slice(0, 8).map((s) => ({ id: s.id, name: `${s.firstName} ${s.lastName}`, className: s.className, extra: s })), scope: 'staff', names };
    }
    return { hits: [], scope: 'staff', names };
  }
  return { hits: [], scope: 'none', names };
}

const LEARNER_STOP = ['report', 'card', 'fee', 'fees', 'balance', 'results', 'show', 'about', 'doing', 'performance', 'progress', 'statement', 'owe', 'owes', 'term', 'tell', 'find', 'open', 'profile', 'details'];

function noLearnerText(ctx: Ctx, r: Awaited<ReturnType<typeof resolveLearners>>, what: string) {
  const asked = r.names[0] ? cap(r.names[0]) : null;
  if (r.scope === 'children') {
    const kids = (r.all ?? []).map((k) => k.name.split(' ')[0]);
    return asked ? `I can only show ${what} for your own children${kids.length ? ` (${kids.join(' and ')})` : ''}. ${asked} is not linked to your account.` : `I couldn't find a child linked to your account.`;
  }
  if (r.scope === 'self') return `I can only show your own ${what}.`;
  if (r.scope === 'none') return `Your role doesn't include ${what} for learners.`;
  return asked ? `I couldn't find a learner called ${asked} among the learners you can see. Check the spelling, or search by admission number.` : `Which learner? Try "${what} for Baraka" or use an admission number.`;
}

function pickList(ctx: Ctx, hits: Hit[], path: (h: Hit) => string) {
  return list(hits.map((h) => `${safeLink(ctx, h.name, path(h))}${h.className ? ` · ${h.className}` : ''}`));
}

// ───── Intents
async function absent(ctx: Ctx, p: Parsed): Promise<Out> {
  const a = ctx.auth;
  if (has(p, 'teacher', 'teachers', 'staff') && !has(p, 'class', 'learner', 'learners', 'students')) return staffAbsent(ctx);
  if (can(a, 'attendance.view') && can(a, 'insights.view', 'attendance.view')) {
    const r = await ctx.tools.call('principal_dashboard', {}, { source: 'Attendance · today' });
    if (!r.ok) return out('absent_today', r.error);
    const d = r.data;
    const s = d.students;
    const taken = s.registers ?? 0;
    const missing = (d.byClass as any[]).filter((c) => c.learners > 0 && c.marked === 0).map((c) => c.name);
    const rows = (d.absentToday as any[]).map((x) => [x.name, x.class ?? 'No class', x.note ?? '']);
    let text = s.absent
      ? `**${plural(s.absent, 'learner')} absent today** across ${plural(taken, 'register')} taken so far (${s.late ?? 0} late, ${s.excused ?? 0} excused).`
      : `No learners are marked absent yet today (${plural(taken, 'register')} taken).`;
    if (missing.length) text += `\n\n${plural(missing.length, 'register')} not taken yet: ${missing.join(', ')}. Absences there are not counted.`;
    const blocks: Block[] = [
      {
        type: 'stats',
        items: [
          { label: 'Absent', value: String(s.absent ?? 0), tone: s.absent ? 'warn' : 'good' },
          { label: 'Late', value: String(s.late ?? 0), tone: s.late ? 'warn' : 'neutral' },
          { label: 'Excused', value: String(s.excused ?? 0) },
          { label: 'Registers taken', value: `${taken}/${s.registersExpected ?? taken}`, tone: missing.length ? 'warn' : 'good' },
        ],
      },
    ];
    if (rows.length) blocks.push(table('Absent today', ['Learner', 'Class', 'Note'], rows, s.absent));
    return out('absent_today', text, {
      blocks,
      navigate: canOpen(ctx.auth, '/app/attendance') ? { path: '/app/attendance', label: 'Attendance' } : undefined,
      suggestions: ['Attendance by class today', 'Which teachers are absent?', 'Which lessons need cover?'],
    });
  }
  if (can(a, 'attendance.record')) {
    const t = await ctx.tools.call('teacher_dashboard');
    if (!t.ok || !t.data.staff) return out('absent_today', "Your account isn't linked to a staff record, so I can't find your classes.");
    const mine = (t.data.classes as any[]).filter((c) => c.isClassTeacher);
    const classes = mine.length ? mine : (t.data.classes as any[]).slice(0, 2);
    const parts: string[] = [];
    const blocks: Block[] = [];
    for (const c of classes) {
      if (!c.registerTaken) {
        parts.push(`**${c.name}**: register not taken yet. ${safeLink(ctx, 'Take it now', `/app/attendance/register/${c.id}`)}`);
        continue;
      }
      const reg = await ctx.tools.call('class_register', { classId: c.id }, { source: 'Register · today' });
      if (!reg.ok) continue;
      const abs = (reg.data.entries as any[]).filter((e) => e.status === 'absent');
      parts.push(abs.length ? `**${c.name}**: ${plural(abs.length, 'learner')} absent.` : `**${c.name}**: everyone is in.`);
      if (abs.length)
        blocks.push({
          type: 'list',
          title: `${c.name} · absent`,
          items: abs.map((e) => ({ primary: `${e.firstName} ${e.lastName}`, secondary: e.recentAbsences >= 2 ? `${e.recentAbsences} absences in 10 days` : undefined, tone: (e.recentAbsences >= 2 ? 'bad' : 'warn') as Tone })),
        });
    }
    return out('absent_today', parts.join('\n\n') || 'You have no classes assigned.', { blocks, suggestions: ['Take my register', 'Which of my learners need follow up?'] });
  }
  if (can(a, 'children.view') || can(a, 'self.view')) return childrenSummary(ctx, 'absent_today');
  return refuse('absent_today', 'school-wide attendance', 'School leaders and class teachers', ctx);
}

async function staffAbsent(ctx: Ctx): Promise<Out> {
  if (!can(ctx.auth, 'attendance.view')) return refuse('staff_absent', 'staff attendance', 'School leaders', ctx);
  const r = await ctx.tools.call('attendance_overview', {}, { source: 'Staff attendance · today' });
  if (!r.ok) return out('staff_absent', r.error);
  const staff = r.data.staff as any[];
  const onLeave = staff.filter((s) => s.status === 'leave');
  const notIn = staff.filter((s) => !s.clockInAt && s.status !== 'leave');
  const late = staff.filter((s) => s.status === 'late');
  let text = `**${staff.length - notIn.length - onLeave.length} of ${staff.length} staff clocked in today.**`;
  if (onLeave.length) text += `\n\nOn leave:\n${list(onLeave.map((s) => `${s.fullName} · ${s.jobTitle ?? 'Staff'}`))}`;
  if (notIn.length) text += `\n\nNot clocked in yet:\n${list(notIn.map((s) => `${s.fullName} · ${s.jobTitle ?? 'Staff'}`))}`;
  if (late.length) text += `\n\n${plural(late.length, 'person was', 'people were')} late.`;
  return out('staff_absent', text, { suggestions: can(ctx.auth, 'timetable.manage') ? ['Which lessons need cover?'] : [] });
}

/** Today's registers by class (attendance.view only): stats plus a by-class table. */
async function attendanceByClass(ctx: Ctx, intent = 'attendance_today'): Promise<Out> {
  if (!can(ctx.auth, 'attendance.view')) return absent(ctx, parse('who is absent today'));
  const r = await ctx.tools.call('attendance_overview');
  if (!r.ok) return out(intent, r.error);
  const cls = r.data.classes as any[];
  const withLearners = cls.filter((c) => c.learners > 0);
  const missing = withLearners.filter((c) => !c.recordedAt);
  const marked = withLearners.reduce((s, c) => s + c.present + c.late + c.absent + c.excused, 0);
  const present = withLearners.reduce((s, c) => s + c.present + c.late, 0);
  const absentN = withLearners.reduce((s, c) => s + c.absent, 0);
  const rate = marked ? Math.round((100 * present) / marked) : null;
  const low = withLearners.filter((c) => c.recordedAt && c.learners && (c.present + c.late) / c.learners < 0.85).map((c) => c.name);
  const text = `**Attendance today:** ${withLearners.length - missing.length} of ${plural(withLearners.length, 'register')} taken; ${rate ?? '—'}% of marked learners are in.${missing.length ? `\n\nStill to take: ${missing.map((c) => `${c.name} (${c.classTeacher ?? 'no class teacher'})`).join(', ')}. Remind those teachers first.` : ''}${low.length ? `\n\nBelow 85% today: ${low.join(', ')}. Check for an illness cluster or a reason.` : ''}`;
  // Registers not taken first, then lowest attendance, so the rows that need action are visible.
  const rowsSorted = [...withLearners].sort((a, b) => (a.recordedAt ? 1 : 0) - (b.recordedAt ? 1 : 0) || classRate(a) - classRate(b));
  const blocks: Block[] = [
    {
      type: 'stats',
      items: [
        { label: 'Attendance', value: pct(rate), tone: rateTone(rate) },
        { label: 'Absent', value: String(absentN), tone: absentN ? 'warn' : 'good' },
        { label: 'Registers taken', value: `${withLearners.length - missing.length}/${withLearners.length}`, tone: missing.length ? 'warn' : 'good' },
      ],
    },
    table(
      'By class',
      ['Class', 'In', 'Absent', 'Rate'],
      rowsSorted.map((c) => (c.recordedAt ? [c.name, `${c.present + c.late}/${c.learners}`, c.absent, pct(classRate(c))] : [c.name, 'Not taken', '—', '—'])),
    ),
  ];
  return out(intent, text, { blocks, navigate: canOpen(ctx.auth, '/app/attendance') ? { path: '/app/attendance', label: 'Attendance' } : undefined, suggestions: ['Who is absent today?', 'Which teachers are absent?'] });
}
const classRate = (c: any) => {
  const m = c.present + c.late + c.absent + c.excused;
  return m ? Math.round((100 * (c.present + c.late)) / m) : 0;
};

function teacherClasses(d: any): Block {
  return {
    type: 'list',
    title: 'My classes',
    items: (d.classes as any[]).map((c) => ({
      primary: `${c.name}${c.isClassTeacher ? ' (class teacher)' : ''}`,
      secondary: [c.registerTaken ? 'Register taken' : c.isClassTeacher ? 'Register not taken' : null, c.rate10d != null ? `${c.rate10d}% attendance (10 days)` : null, c.mySubjects].filter(Boolean).join(' · ') || undefined,
      tone: (c.isClassTeacher && !c.registerTaken ? 'warn' : c.registerTaken ? 'good' : 'neutral') as Tone,
    })),
  };
}

/**
 * "How is the school today?" Everything on one screen, inside the chat. What is included
 * depends on the role: fees only with finance.view, school-wide figures only for leaders.
 */
async function overview(ctx: Ctx, p: Parsed): Promise<Out> {
  const a = ctx.auth;
  const kind = roleKind(ctx);
  if (kind === 'leader' && can(a, 'attendance.view')) {
    const r = await ctx.tools.call('principal_dashboard', {}, { source: 'Command center · today' });
    if (!r.ok) return out('overview', r.error);
    const d = r.data;
    const s = d.students;
    const marked = (s.present ?? 0) + (s.late ?? 0) + (s.absent ?? 0) + (s.excused ?? 0);
    const rate = marked ? Math.round((100 * ((s.present ?? 0) + (s.late ?? 0))) / marked) : null;
    const st = d.staff;
    const blocks: Block[] = [
      {
        type: 'stats',
        title: 'Today',
        items: [
          { label: 'Attendance', value: pct(rate), hint: `${marked} of ${d.counts.learners} marked`, tone: rateTone(rate) },
          { label: 'Absent learners', value: String(s.absent ?? 0), hint: s.late ? `${s.late} late` : undefined, tone: s.absent ? 'warn' : 'good' },
          { label: 'Registers taken', value: `${s.registers ?? 0}/${s.registersExpected ?? 0}`, tone: (s.registers ?? 0) < (s.registersExpected ?? 0) ? 'warn' : 'good' },
          { label: 'Staff in', value: `${st.clocked_in ?? 0}/${st.total ?? 0}`, hint: st.on_leave ? `${st.on_leave} on leave` : undefined, tone: (st.clocked_in ?? 0) + (st.on_leave ?? 0) < (st.total ?? 0) && st.pastClockInDeadline ? 'warn' : 'neutral' },
        ],
      },
    ];
    let text = `**${d.period?.name ? `${d.period.name}, ` : ''}${longDate(d.today ?? ctx.today)}.** ${rate != null ? `${rate}% of marked learners are in` : 'No registers taken yet'}, ${plural(s.absent ?? 0, 'learner')} absent, ${st.clocked_in ?? 0} of ${st.total ?? 0} staff clocked in.`;
    if (can(a, 'finance.view')) {
      const f = await ctx.tools.call('finance_summary');
      if (f.ok) {
        const fd = f.data;
        blocks.push({
          type: 'stats',
          title: `Fees${fd.term ? ` · ${fd.term}` : ''}`,
          items: [
            { label: 'Collected today', value: money(ctx, fd.collectedToday), hint: plural(fd.paymentsToday ?? 0, 'payment') },
            { label: 'Collected this term', value: money(ctx, fd.collected), hint: `${pct(fd.collectionRate)} of billed`, tone: rateTone(fd.collectionRate, 80, 60) },
            { label: 'Outstanding', value: money(ctx, fd.outstanding), hint: `${plural(fd.learnersOwing ?? 0, 'learner')} owing`, tone: fd.outstanding > 0 ? 'warn' : 'good' },
          ],
        });
        text += ` ${money(ctx, fd.collectedToday)} in fees collected today.`;
      }
    }
    const ins = ((d.insights as any[]) ?? []).filter((i) => i.status !== 'resolved').sort((x, y) => y.severity - x.severity).slice(0, 4);
    if (ins.length)
      blocks.push({ type: 'list', title: 'Needs attention', items: ins.map((i) => ({ primary: i.title, secondary: i.responsible ? `Owner: ${i.responsible}` : undefined, tone: (i.severity >= 3 ? 'bad' : i.severity >= 2 ? 'warn' : 'neutral') as Tone })) });
    return out('overview', text, {
      blocks,
      navigate: explicitOpen(p) && canOpen(a, '/app') ? { path: '/app', label: 'Dashboard', auto: true } : undefined,
      suggestions: ['Who is absent today?', 'Attendance by class today', ...(can(a, 'finance.view') ? ['Who owes the most?'] : ['What needs my attention today?'])],
    });
  }
  if (kind === 'bursar') return collections(ctx, parse('collected today'));
  if (kind === 'teacher') {
    const t = await ctx.tools.call('teacher_dashboard');
    if (!t.ok || !t.data.staff) return out('overview', "Your account isn't linked to a staff record yet.");
    const d = t.data;
    const blocks: Block[] = [teacherClasses(d)];
    let text = d.clockToday?.clockInAt ? 'You are clocked in.' : "You haven't clocked in today.";
    const pending = (d.classes as any[]).filter((c) => c.isClassTeacher && !c.registerTaken);
    if (pending.length) text += ` Register still to take: ${pending.map((c) => c.name).join(', ')}.`;
    if (can(a, 'timetable.view', 'timetable.manage')) {
      const l = await ctx.tools.call('my_lessons_today');
      if (l.ok && l.data.lessons?.length) {
        text += ` You have ${plural(l.data.lessons.length, 'lesson')} today.`;
        blocks.unshift({ type: 'list', title: 'Your lessons today', items: (l.data.lessons as any[]).map((x) => ({ primary: `${x.startsAt} · ${x.subjectName}`, secondary: [x.className, x.room, x.isCover ? `cover for ${x.coveringFor}` : null].filter(Boolean).join(' · '), tone: (x.isCover ? 'warn' : 'neutral') as Tone })) });
      }
    }
    if (d.attention?.length) blocks.push({ type: 'list', title: 'Follow up', items: (d.attention as any[]).map((x) => ({ primary: x.name, secondary: `${x.class} · ${plural(x.absences, 'absence')} in 10 days`, tone: 'warn' as Tone })) });
    return out('overview', text, { blocks, suggestions: ['Take my register', 'Who is absent in my class today?'] });
  }
  if (kind === 'parent' || kind === 'learner') return childrenSummary(ctx, 'overview');
  return calendar(ctx);
}

async function childrenSummary(ctx: Ctx, intent = 'children'): Promise<Out> {
  if (can(ctx.auth, 'self.view') && !can(ctx.auth, 'children.view')) {
    const r = await ctx.tools.call('student_dashboard');
    if (!r.ok) return out(intent, r.error);
    const d = r.data;
    const today = d.todayStatus ? `Today you are marked **${d.todayStatus.status}**.` : 'Your register for today has not been taken yet.';
    const hw = await homeworkFor(ctx);
    const mine = hw?.[d.student.id];
    const items: StatItem[] = [
      { label: 'Today', value: d.todayStatus ? cap(d.todayStatus.status) : 'Not marked', tone: statusTone(d.todayStatus?.status) },
      { label: 'Term attendance', value: pct(d.attendance.rate), hint: `${plural(d.attendance.absent, 'absence')}`, tone: rateTone(d.attendance.rate) },
    ];
    if (mine) items.push({ label: 'Homework due', value: String(mine.counts.dueSoon), hint: mine.counts.overdue ? `${mine.counts.overdue} overdue` : undefined, tone: mine.counts.overdue ? 'bad' : mine.counts.dueSoon ? 'warn' : 'good' });
    const blocks: Block[] = [{ type: 'stats', title: 'My day', items }];
    if (mine?.due.length) blocks.push({ type: 'list', title: 'Homework due', items: mine.due });
    return out(intent, `${today}\n\nThis term: ${d.attendance.rate ?? '—'}% attendance (${d.attendance.present} present, ${d.attendance.late} late, ${d.attendance.absent} absent). Keep it up!`, {
      blocks,
      suggestions: ['Show my report card', 'Latest announcements'],
    });
  }
  if (!can(ctx.auth, 'children.view')) return refuse(intent, 'this', 'Parents and guardians', ctx);
  const r = await ctx.tools.call('parent_dashboard');
  if (!r.ok) return out(intent, r.error);
  const kids = r.data.children as any[];
  if (!kids.length) return out(intent, 'No children are linked to your account yet. Please contact the school office.');
  // Homework and fees are the parent's own children's only (both endpoints are guardian-scoped).
  const [hw, fees] = await Promise.all([homeworkFor(ctx), ctx.tools.call('my_children_fees')]);
  const feeOf = new Map<string, any>(fees.ok ? (fees.data.children as any[]).map((k) => [k.id, k]) : []);
  const blocks: Block[] = [];
  const parts = kids.map((k) => {
    const st = k.todayStatus ? k.todayStatus.status : 'not marked yet';
    const items: StatItem[] = [
      { label: 'Today', value: k.todayStatus ? cap(k.todayStatus.status) : 'Not marked', tone: statusTone(k.todayStatus?.status) },
      { label: 'Term attendance', value: pct(k.attendance.rate), hint: plural(k.attendance.absent, 'absence'), tone: rateTone(k.attendance.rate) },
    ];
    const h = hw?.[k.id];
    if (h) items.push({ label: 'Homework due', value: String(h.counts.dueSoon), hint: h.counts.overdue ? `${h.counts.overdue} overdue` : undefined, tone: h.counts.overdue ? 'bad' : h.counts.dueSoon ? 'warn' : 'good' });
    const f = feeOf.get(k.id);
    if (f) items.push({ label: 'Fee balance', value: f.balance < 0 ? `${money(ctx, -f.balance)} credit` : money(ctx, f.balance), hint: f.balance > 0 ? 'to pay' : 'fully paid', tone: f.balance > 0 ? 'warn' : 'good' });
    blocks.push({ type: 'stats', title: `${k.firstName} · ${k.className ?? 'no class'}`, items });
    if (h?.due.length) blocks.push({ type: 'list', title: `${k.firstName}'s homework due`, items: h.due });
    return `**${k.firstName}** (${k.className ?? 'no class'}): today **${st}**. This term ${k.attendance.rate ?? '—'}% attendance, ${plural(k.attendance.absent, 'absence')}. Class teacher: ${k.classTeacher ?? '—'}.`;
  });
  return out(intent, parts.join('\n\n'), { blocks, suggestions: ['What is the fee balance?', 'Show the report card', 'Latest announcements'] });
}

type StatItem = { label: string; value: string; hint?: string; tone?: Tone };
const statusTone = (s?: string): Tone => (s === 'present' ? 'good' : s === 'late' || s === 'excused' ? 'warn' : s === 'absent' ? 'bad' : 'neutral');

/** Homework for the user's own children (or own record): counts and the next few items due, by learner id. */
async function homeworkFor(ctx: Ctx): Promise<Record<string, { counts: { dueSoon: number; overdue: number }; due: { primary: string; secondary?: string; tone?: Tone }[] }> | null> {
  if (!ctx.tools.allowed('my_homework')) return null;
  const r = await ctx.tools.call('my_homework');
  if (!r.ok || !Array.isArray(r.data?.learners)) return null;
  const outMap: Record<string, any> = {};
  for (const l of r.data.learners as any[]) {
    const due = (l.items as any[])
      .filter((i) => i.status === 'not_started' || i.status === 'missing')
      .slice(0, 5)
      .map((i) => ({ primary: `${i.subjectName}: ${i.title}`, secondary: i.status === 'missing' ? `Overdue · was due ${longDate(String(i.dueOn).slice(0, 10))}` : `Due ${longDate(String(i.dueOn).slice(0, 10))}${i.dueTime ? `, ${i.dueTime}` : ''}`, tone: (i.status === 'missing' ? 'bad' : 'neutral') as Tone }));
    outMap[l.id] = { counts: { dueSoon: l.counts?.dueSoon ?? 0, overdue: l.counts?.overdue ?? 0 }, due };
  }
  return outMap;
}

async function takeRegister(ctx: Ctx, p: Parsed): Promise<Out> {
  const a = ctx.auth;
  if (!can(a, 'attendance.record', 'attendance.record.any')) {
    if (can(a, 'attendance.view')) return out('take_register', `Your role can view registers but not take them. ${safeLink(ctx, 'Open attendance', '/app/attendance')}`);
    return refuse('take_register', 'class registers', 'Class teachers', ctx);
  }
  let classes: any[];
  if (can(a, 'attendance.record.any') && can(a, 'classes.view', 'classes.manage')) {
    const r = await ctx.tools.call('classes');
    if (!r.ok) return out('take_register', r.error);
    classes = r.data.map((c: any) => ({ ...c, isClassTeacher: false }));
  } else {
    const r = await ctx.tools.call('teacher_dashboard');
    if (!r.ok || !r.data.staff) return out('take_register', "Your account isn't linked to a staff record, so I can't find your classes.");
    classes = r.data.classes;
  }
  const ref = classRef(p.raw);
  const matched = ref ? matchClasses(classes, ref) : classes.filter((c) => c.isClassTeacher);
  if (!matched.length) {
    const names = classes.map((c) => c.name);
    return out('take_register', ref ? `I couldn't find ${cap(ref.level)}${ref.stream ? ` ${cap(ref.stream)}` : ''} among the classes you can take registers for${names.length ? `: ${names.join(', ')}` : ''}.` : `Which class? You can take registers for: ${names.join(', ') || 'no classes yet'}.`, {
      suggestions: names.slice(0, 3).map((n) => `Take register for ${n}`),
    });
  }
  if (matched.length > 1)
    return out('take_register', `Which class?\n${list(matched.map((c) => `${safeLink(ctx, c.name, `/app/attendance/register/${c.id}`)}${c.registerTaken ? ' · taken today' : ' · not taken yet'}`))}`);
  const c = matched[0];
  const path = `/app/attendance/register/${c.id}`;
  if (!canOpen(a, path)) return refuse('take_register', 'that register', 'Class teachers', ctx);
  return out('take_register', `The **${c.name}** register${c.learners != null ? ` (${plural(c.learners, ctx.institutionType === 'university' ? 'student' : 'learner')})` : ''} ${c.registerTaken ? 'was already taken today; open it to review or correct it.' : 'has not been taken yet today. Open it, tap "Mark rest present", then change the exceptions.'}`, {
    navigate: { path, label: `${c.name} register`, auto: explicitOpen(p) },
  });
}

async function reportCard(ctx: Ctx, p: Parsed): Promise<Out> {
  if (!can(ctx.auth, ...REPORT_PERMS)) return refuse('report_card', 'report cards', 'Teachers, school leaders and parents', ctx);
  const r = await resolveLearners(ctx, p, LEARNER_STOP);
  if (!r.hits.length) return out('report_card', noLearnerText(ctx, r, 'report cards'), { refused: r.scope === 'children' && r.names.length > 0 });
  if (r.hits.length > 1) return out('report_card', `Which learner?\n${pickList(ctx, r.hits, (h) => `/app/report-cards/${h.id}`)}`);
  const h = r.hits[0];
  const rc = await ctx.tools.call('report_card', { studentId: h.id }, { source: 'Assessments · report card' });
  const path = `/app/report-cards/${h.id}`;
  const nav = canOpen(ctx.auth, path) ? { path, label: `${h.name.split(' ')[0]}'s ${termWord(ctx, 'report card')}` } : undefined;
  if (!rc.ok) return out('report_card', rc.status === 402 ? rc.error : `I couldn't open ${h.name}'s report card: ${rc.error}`, { navigate: rc.status === 402 ? undefined : nav });
  const d = rc.data;
  const assessed = (d.areas as any[]).filter((x) => x.overall);
  const sorted = [...assessed].sort((x, y) => y.overall.avgPoints - x.overall.avgPoints);
  let text = `**${d.learner.firstName} ${d.learner.lastName}** · ${d.learner.className ?? ''} · ${d.period?.name ?? 'this term'}\n\n`;
  text += d.overall ? `Overall: **${d.overall.level}** (${d.overall.levelLabel}) across ${plural(assessed.length, 'learning area')}.` : 'No assessments have been recorded yet this term.';
  if (sorted.length >= 2) text += `\nStrongest: ${sorted.slice(0, 2).map((x) => `${x.name} (${x.overall.level})`).join(', ')}.\nNeeds support: ${sorted.slice(-2).reverse().map((x) => `${x.name} (${x.overall.level})`).join(', ')}.`;
  if (d.attendance?.rate != null) text += `\nAttendance this term: ${d.attendance.rate}%.`;
  const blocks: Block[] = [
    {
      type: 'stats',
      title: `${d.learner.firstName} · ${d.period?.name ?? 'this term'}`,
      items: [
        { label: 'Overall', value: d.overall ? String(d.overall.level) : '—', hint: d.overall?.levelLabel, tone: bandTone(d.overall?.band) },
        { label: 'Learning areas', value: `${assessed.length}/${(d.areas as any[]).length}`, hint: 'assessed' },
        { label: 'Attendance', value: pct(d.attendance?.rate), tone: rateTone(d.attendance?.rate) },
      ],
    },
  ];
  if (assessed.length) blocks.push(table('Results this term', ['Learning area', 'Level'], sorted.map((x) => [x.name, `${x.overall.level}${x.overall.levelLabel ? ` · ${x.overall.levelLabel}` : ''}`])));
  return out('report_card', text, { navigate: nav, blocks });
}

const termWord = (_ctx: Ctx, w: string) => w;
const bandTone = (b?: string): Tone => (b === 'EE' || b === 'ME' ? 'good' : b === 'AE' ? 'warn' : b === 'BE' ? 'bad' : 'neutral');

async function feeBalance(ctx: Ctx, p: Parsed): Promise<Out> {
  const a = ctx.auth;
  if (can(a, ...FIN_VIEW)) {
    const names = nameCandidates(p, LEARNER_STOP.concat(['who', 'owes', 'most', 'highest', 'top', 'biggest', 'arrears']));
    for (const n of names.slice(0, 3)) {
      const r = await ctx.tools.call('fee_balances', { q: n }, { source: 'Fees · learner balances' });
      if (!r.ok) return out('fee_balance', r.error);
      if (!r.data.length) continue;
      const rows = (r.data as any[]).slice(0, 6);
      const lines = rows.map((s) => `${safeLink(ctx, s.name, `/app/finance/learners/${s.id}`)} · ${s.className ?? '—'}: **${money(ctx, s.balance)}** ${s.balance > 0 ? 'owing' : s.balance < 0 ? 'in credit' : 'cleared'} (billed ${money(ctx, s.billed)}, paid ${money(ctx, s.paid)})`);
      const blocks: Block[] =
        rows.length === 1
          ? [{ type: 'stats', title: `${rows[0].name} · ${rows[0].className ?? '—'}`, items: [
              { label: 'Balance', value: money(ctx, rows[0].balance), hint: rows[0].balance > 0 ? 'owing' : rows[0].balance < 0 ? 'in credit' : 'cleared', tone: rows[0].balance > 0 ? 'warn' : 'good' },
              { label: 'Billed', value: money(ctx, rows[0].billed) },
              { label: 'Paid', value: money(ctx, rows[0].paid) },
              { label: 'Last payment', value: rows[0].lastPaymentAt ? longDate(String(rows[0].lastPaymentAt).slice(0, 10)) : 'None yet' },
            ] }]
          : [table('Fee balances', ['Learner', 'Class', 'Balance'], rows.map((x) => [x.name, x.className ?? '—', money(ctx, x.balance)]), r.data.length)];
      return out('fee_balance', rows.length === 1 ? lines[0] + (rows[0].lastPaymentAt ? `\nLast payment: ${longDate(String(rows[0].lastPaymentAt).slice(0, 10))}.` : '\nNo payments recorded yet.') : `${plural(rows.length, 'match', 'matches')}:\n${list(lines)}`, {
        blocks,
        navigate: rows.length === 1 && canOpen(a, `/app/finance/learners/${rows[0].id}`) ? { path: `/app/finance/learners/${rows[0].id}`, label: `${rows[0].name}'s statement` } : undefined,
        suggestions: can(a, 'messages.send') && rows.length === 1 && rows[0].balance > 0 ? [`Send fee reminders to ${rows[0].className}`] : [],
      });
    }
    if (names.length) return out('fee_balance', `I couldn't find a learner called ${cap(names[0])} in the fee records.`);
    if (can(a, 'finance.view')) {
      const s = await ctx.tools.call('finance_summary');
      if (!s.ok) return out('fee_balance', s.error);
      const d = s.data;
      const arrears = d.arrears as any[];
      return out('fee_balance', `**${money(ctx, d.outstanding)} outstanding** from ${plural(d.learnersOwing, 'learner')}${d.term ? ` (${d.term})` : ''}. Collection rate ${d.collectionRate ?? '—'}%.`, {
        blocks: [
          feeStats(ctx, d),
          ...(arrears.length ? [table('Highest balances', ['Learner', 'Class', 'Balance'], arrears.map((x) => [x.name, x.className ?? '—', money(ctx, x.balance)]), Math.max(arrears.length, d.learnersOwing ?? 0))] : []),
        ],
        navigate: canOpen(a, '/app/finance') ? { path: '/app/finance', label: 'Fees & payments' } : undefined,
        suggestions: can(a, 'messages.send') ? ['Send fee reminders to Grade 6', 'How much did we collect this week?'] : ['How much did we collect this week?'],
      });
    }
    const r = await ctx.tools.call('fee_balances', { filter: 'owing', sort: 'balance' });
    if (!r.ok) return out('fee_balance', r.error);
    const owing = r.data as any[];
    return out('fee_balance', owing.length ? `**${plural(owing.length, 'learner')} owing.** Highest balances first.` : 'Nobody owes fees right now.', {
      blocks: owing.length ? [table('Highest balances', ['Learner', 'Class', 'Balance'], owing.map((x) => [x.name, x.className ?? '—', money(ctx, x.balance)]))] : [],
    });
  }
  if (can(a, 'children.view')) {
    const r = await ctx.tools.call('my_children_fees');
    if (!r.ok) return out('fee_balance', r.error);
    const kids = r.data.children as any[];
    const names = nameCandidates(p, LEARNER_STOP.concat(['my', 'child', 'children', 'kids']));
    const match = names.length ? kids.filter((k) => names.some((n) => String(k.name).toLowerCase().split(' ').some((x) => x === n || (n.length >= 5 && levenshtein(x, n, 1) <= 1)))) : kids;
    if (!match.length)
      return out('fee_balance', `I can only show fee balances for your own children (${kids.map((k) => k.firstName).join(' and ') || 'none linked'}). ${cap(names[0] ?? 'That learner')} is not linked to your account.`, { refused: true });
    const lines = match.map((k) => `**${k.firstName}** (${k.className ?? '—'}): ${k.balance > 0 ? `${money(ctx, k.balance)} to pay` : k.balance < 0 ? `${money(ctx, -k.balance)} in credit` : 'fully paid'} · billed ${money(ctx, k.billed)}, paid ${money(ctx, k.paid)}`);
    return out('fee_balance', `${lines.join('\n')}\n\nYou can pay by M-Pesa from the fees card on your dashboard, using the admission number as the account.`, {
      blocks: match.map((k) => ({ type: 'stats' as const, title: `${k.firstName} · ${k.className ?? '—'}`, items: [
        { label: 'Balance', value: k.balance < 0 ? `${money(ctx, -k.balance)} credit` : money(ctx, k.balance), hint: k.balance > 0 ? 'to pay' : 'fully paid', tone: (k.balance > 0 ? 'warn' : 'good') as Tone },
        { label: 'Billed', value: money(ctx, k.billed) },
        { label: 'Paid', value: money(ctx, k.paid) },
        { label: 'Last payment', value: k.recentPayments?.[0] ? money(ctx, k.recentPayments[0].amount) : 'None yet', hint: k.recentPayments?.[0] ? longDate(String(k.recentPayments[0].paidAt).slice(0, 10)) : undefined },
      ] })),
      navigate: { path: '/app', label: 'Dashboard' },
    });
  }
  if (can(a, 'self.view')) return out('fee_balance', 'Fee balances are shared with your parent or guardian. Please ask them, or the school bursar.', { refused: true });
  return refuse('fee_balance', 'fee balances', 'The finance office and school leaders', ctx);
}

/** Term fee totals from finance_summary (finance.view only). */
function feeStats(ctx: Ctx, d: any): Block {
  return {
    type: 'stats',
    title: `Fees${d.term ? ` · ${d.term}` : ' this term'}`,
    items: [
      { label: 'Collected', value: money(ctx, d.collected), hint: `of ${money(ctx, d.billed)} billed` },
      { label: 'Collection rate', value: pct(d.collectionRate), tone: rateTone(d.collectionRate, 80, 60) },
      { label: 'Outstanding', value: money(ctx, d.outstanding), hint: plural(d.learnersOwing ?? 0, 'learner') + ' owing', tone: d.outstanding > 0 ? 'warn' : 'good' },
    ],
  };
}

async function collections(ctx: Ctx, p: Parsed): Promise<Out> {
  if (!can(ctx.auth, 'finance.view')) {
    if (can(ctx.auth, 'children.view')) return feeBalance(ctx, p);
    return refuse('collections', 'fee collection totals', 'The bursar and school leaders', ctx);
  }
  const r = await ctx.tools.call('finance_summary');
  if (!r.ok) return out('collections', r.error);
  const d = r.data;
  const today = has(p, 'today');
  const head = today
    ? `**${money(ctx, d.collectedToday)} collected today** from ${plural(d.paymentsToday, 'payment')}. This week so far: ${money(ctx, d.collectedThisWeek)}.`
    : `**${money(ctx, d.collectedThisWeek)} collected this week** (since Monday), including ${money(ctx, d.collectedToday)} today from ${plural(d.paymentsToday, 'payment')}.`;
  const method = (d.byMethod as any[])[0];
  let text = `${head}\n\nTerm to date${d.term ? ` (${d.term})` : ''}: ${money(ctx, d.collected)} of ${money(ctx, d.billed)} billed, a ${d.collectionRate ?? '—'}% collection rate. ${money(ctx, d.outstanding)} is outstanding from ${plural(d.learnersOwing, 'learner')}.`;
  if (method) text += `\nMost money comes in by ${method.method === 'mpesa' ? 'M-Pesa' : method.method}.`;
  if (d.unmatched) text += `\n\n${plural(d.unmatched, 'payment')} (${money(ctx, d.unmatchedAmount)}) could not be matched to a learner. ${safeLink(ctx, 'Review them', '/app/finance')}.`;
  return out('collections', text, {
    blocks: [
      { type: 'stats', title: 'Collections', items: [
        { label: 'Today', value: money(ctx, d.collectedToday), hint: plural(d.paymentsToday ?? 0, 'payment') },
        { label: 'This week', value: money(ctx, d.collectedThisWeek), hint: 'since Monday' },
      ] },
      feeStats(ctx, d),
    ],
    navigate: canOpen(ctx.auth, '/app/finance') ? { path: '/app/finance', label: 'Fees & payments' } : undefined,
    suggestions: ['Who owes the most?', ...(can(ctx.auth, 'messages.send') ? ['Send fee reminders to Grade 6'] : [])] });
}

async function calendar(ctx: Ctx): Promise<Out> {
  const parts: string[] = [];
  const blocks: Block[] = [];
  if (can(ctx.auth, 'calendar.view', 'calendar.manage')) {
    const r = await ctx.tools.call('calendar');
    if (r.ok) {
      const raw: any[] = Array.isArray(r.data) ? r.data : (r.data?.events ?? r.data?.items ?? r.data?.upcoming ?? []);
      const items = raw.slice(0, 6).map((e) => {
        const when = e.start ?? e.startsOn ?? e.date ?? '';
        const whenText = when ? (String(when).length >= 10 ? longDate(String(when).slice(0, 10)) : String(when)) : '';
        return { primary: String(e.title ?? e.name ?? 'Event'), secondary: [whenText + (e.startTime ? `, ${e.startTime}` : ''), e.location].filter(Boolean).join(' · ') || undefined };
      });
      if (items.length) {
        parts.push(`**${plural(items.length, 'event')} coming up.**`);
        blocks.push({ type: 'list', title: 'Coming up', items });
      }
    }
  }
  if (can(ctx.auth, 'timetable.view', 'timetable.manage')) {
    const r = await ctx.tools.call('my_lessons_today');
    if (r.ok && r.data.lessons?.length) {
      const lessons = r.data.lessons as any[];
      parts.unshift(`**You have ${plural(lessons.length, 'lesson')} today.**${lessons.some((l) => l.isCover) ? ' Some are cover duties.' : ''}`);
      blocks.unshift({
        type: 'list',
        title: 'Your lessons today',
        items: lessons.map((l) => ({
          primary: `${l.startsAt} · ${l.subjectName}`,
          secondary: [l.className, l.periodName, l.room, l.isCover ? `cover for ${l.coveringFor}` : null, l.coveredBy ? `covered by ${l.coveredBy}` : null].filter(Boolean).join(' · '),
          tone: (l.isCover ? 'warn' : l.coveredBy ? 'neutral' : 'good') as Tone,
        })),
      });
    } else if (r.ok && r.data.weekday > 5) parts.unshift('No lessons today, it is the weekend.');
  }
  if (!parts.length && can(ctx.auth, 'announcements.view')) {
    const r = await ctx.tools.call('announcements');
    if (r.ok && r.data.length) parts.push(`Nothing on your calendar that I can see. Latest from school:\n${list((r.data as any[]).slice(0, 3).map((x) => `**${x.title}**`))}`);
  }
  if (!parts.length) parts.push('Nothing on your calendar that I can see.');
  return out('calendar', parts.join('\n\n'), { blocks, navigate: canOpen(ctx.auth, '/app/calendar') ? { path: '/app/calendar', label: 'Calendar' } : undefined });
}

async function cover(ctx: Ctx, p: Parsed): Promise<Out> {
  if (!can(ctx.auth, 'timetable.manage')) {
    if (can(ctx.auth, 'timetable.view')) return calendar(ctx);
    return refuse('cover', 'lesson cover', 'The deputy principal and timetable managers', ctx);
  }
  const day = resolveDay(p, ctx.today);
  const date = day?.date ?? ctx.today;
  const r = await ctx.tools.call('cover_day', { date: date === ctx.today ? undefined : date });
  if (!r.ok) return out('cover', r.error);
  const lessons = r.data.lessons as any[];
  const need = lessons.filter((l) => !l.cover);
  const when = date === ctx.today ? 'today' : `on ${longDate(date)}`;
  if (!lessons.length) return out('cover', `No lessons need cover ${when}. ${r.data.away?.length ? `${plural(r.data.away.length, 'teacher')} away, but none of their lessons fall ${when}.` : 'Everyone is in.'}`);
  if (!need.length) return out('cover', `All ${plural(lessons.length, 'lesson')} with an absent teacher ${when} already have cover.`, { navigate: undefined, suggestions: ['Which teachers are absent?'] });
  const lines = need.map((l) => `${l.periodName} (${l.startsAt}) · ${l.className} ${l.subjectName}: ${l.teacherName} is away (${l.reasonLabel}). ${l.suggestions[0] ? `Best fit: ${l.suggestions[0].name}${l.suggestions[0].sameSubject ? ', teaches this subject' : ''}.` : 'No free teacher found.'}`);
  const proposals: Proposal[] = [];
  const notes: string[] = [];
  // One teacher can only cover one lesson per period.
  const taken = new Set<string>();
  for (const l of need) {
    if (proposals.length >= 3) break;
    const pick = (l.suggestions as any[]).find((s) => !taken.has(`${s.teacherId}:${l.periodId}`));
    if (!pick) continue;
    taken.add(`${pick.teacherId}:${l.periodId}`);
    pushProposal(proposals, notes, await coverProposal(ctx, { slotId: l.slotId, date, teacherId: pick.teacherId }));
  }
  return out('cover', `**${plural(need.length, 'lesson')} need${need.length === 1 ? 's' : ''} cover ${when}:**\n${list(lines)}\n\n${proposals.length ? 'I have prepared the best-fit cover below. Nothing changes until you confirm.' : ''} ${safeLink(ctx, 'Open lesson cover', '/app/timetable/cover')} to choose someone else.`, { proposals });
}

async function leave(ctx: Ctx, p: Parsed): Promise<Out> {
  if (!can(ctx.auth, 'leave.manage')) {
    if (can(ctx.auth, 'leave.request')) return out('leave', `You can request leave and see your balance on the ${safeLink(ctx, 'Leave page', '/app/leave')}.`, { navigate: { path: '/app/leave', label: 'Leave' } });
    return refuse('leave', 'leave requests', 'HR and school leaders', ctx);
  }
  const r = await ctx.tools.call('leave_requests', { status: 'pending' });
  if (!r.ok) return out('leave', r.error);
  const pending = r.data as any[];
  const decision = has(p, 'approve', 'approved', 'accept', 'grant') ? 'approve' : has(p, 'decline', 'reject', 'refuse', 'deny') ? 'decline' : null;
  const names = nameCandidates(p, ['leave', 'request', 'requests', 'pending', 'approve', 'decline', 'reject', 'grant', 'accept', 'deny', 'refuse', 'annual', 'sick']);
  const matches = names.length ? pending.filter((l) => names.some((n) => String(l.staffName).toLowerCase().split(' ').some((x) => x === n || (n.length >= 5 && levenshtein(x, n, 1) <= 1)))) : [];
  const describe = (l: any) => `${l.staffName} · ${l.kind} leave, ${longDate(l.startsOn)} – ${longDate(l.endsOn)} (${plural(l.workingDays, 'day')})${l.reason ? `: "${l.reason}"` : ''}`;
  if (names.length && !matches.length) {
    return out('leave', `There is no pending leave request from ${cap(names[0])}.${pending.length ? `\n\nPending requests:\n${list(pending.map(describe))}` : ' No requests are waiting for a decision.'}`, {
      suggestions: pending.slice(0, 2).map((l) => `Approve ${l.staffName.split(' ')[0]}'s leave`),
    });
  }
  if (!pending.length) return out('leave', 'No leave requests are waiting for a decision.');
  const targets = matches.length ? matches : decision && pending.length === 1 ? pending : [];
  const proposals: Proposal[] = [];
  const notes: string[] = [];
  for (const l of targets.slice(0, 3)) {
    if (decision) pushProposal(proposals, notes, await leaveProposal(ctx, { leaveId: l.id, decision }));
    else {
      pushProposal(proposals, notes, await leaveProposal(ctx, { leaveId: l.id, decision: 'approve' }));
      pushProposal(proposals, notes, await leaveProposal(ctx, { leaveId: l.id, decision: 'decline' }));
    }
  }
  const text = targets.length
    ? `${list(targets.map(describe))}\n\n${proposals.length ? 'Check the details and confirm below.' : notes.join(' ')}`
    : `**${plural(pending.length, 'leave request')} waiting for a decision:**\n${list(pending.map(describe))}\n\nSay "approve ${pending[0].staffName.split(' ')[0]}'s leave" and I'll prepare it for you.`;
  return out('leave', text, { proposals });
}

const ANN_PREFIX = /^\s*(please\s+)?(can you\s+|could you\s+)?(help me\s+)?(draft|write|create|make|post|publish|prepare|put up|send)?\s*(me\s+)?(an?|the|new)?\s*(short\s+)?(school\s+)?(announcement|notice|announce)\s*(to\s+(all\s+)?(the\s+)?(parents|staff|everyone|learners|students|teachers)\s*)?(about|regarding|on|for|that)?\s*/i;

function addEvent(ctx: Ctx, p: Parsed): Out {
  if (!can(ctx.auth, 'calendar.manage')) return refuse('calendar_event', 'editing rights for the school calendar', 'School leaders', ctx);
  const day = resolveDay(p, ctx.today);
  const dm = p.raw.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  const date = dm?.[1] ?? day?.date;
  let title = p.raw
    .replace(/^\s*(please\s+)?(can you\s+)?(add|put|create|schedule|make|new)\s+(an?\s+)?(event\s+)?(for\s+|called\s+)?/i, '')
    .replace(/\b(to|on|in|into)\s+(the\s+)?(school\s+)?calendar\b/i, '')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/, '')
    .trim();
  if (day) title = title.replace(new RegExp(`\\s*\\b(on\\s+|this\\s+|next\\s+)?${day.word}\\b`, 'i'), '').trim();
  title = cap(title.replace(/[.?!]+$/, '').replace(/^(an?|the)\s+event\s+/i, ''));
  if (!date) return out('calendar_event', `Which day is "${title || 'the event'}"? For example: "Add sports day on Friday to the calendar".`);
  const b = calendarEventProposal(ctx, { title, startsOn: date });
  if ('error' in b) return out('calendar_event', b.error);
  return out('calendar_event', 'Check the event and confirm to add it to the school calendar.', { proposals: [b], suggestions: ['Draft an announcement about it'] });
}

function draftAnnouncement(ctx: Ctx, p: Parsed): Out {
  if (!can(ctx.auth, 'announcements.publish')) return refuse('draft_announcement', 'publishing rights for announcements', 'School leaders', ctx);
  let topic = p.raw.replace(ANN_PREFIX, '').trim().replace(/[.?!]+$/, '');
  if (topic.length < 3) return out('draft_announcement', 'What is the announcement about? For example: "Draft an announcement about sports day on Friday".');
  const day = resolveDay(p, ctx.today);
  const when = day ? longDate(day.date) : null;
  const dayRe = day ? new RegExp(`\\s*\\b(on\\s+|this\\s+|next\\s+)?${day.word}\\b`, 'i') : null;
  const topicNoDay = dayRe ? topic.replace(dayRe, '').trim() : topic;
  const title = cap(`${topicNoDay}${when ? ` on ${when}` : ''}`).slice(0, 120);
  const t = topic.toLowerCase();
  const audience = /\bparents?\b|guardians?/.test(t) ? ['parents'] : /\bstaff\b|teachers|colleagues/.test(t) ? ['staff'] : /\blearners|students|pupils\b/.test(t) ? ['students'] : ['all'];
  const greeting = audience[0] === 'parents' ? 'Dear parents and guardians,' : audience[0] === 'staff' ? 'Dear colleagues,' : audience[0] === 'students' ? 'Dear learners,' : 'Dear school community,';
  const extra = /sport|games|athletic|tournament|race|football|ball/.test(t)
    ? 'Learners should come in their sports kit with a water bottle. Parents and guardians are welcome to come and cheer.'
    : /meeting|agm|open day|academic day|clinic|conference/.test(t)
      ? 'We will share the programme and start time shortly. We look forward to seeing you.'
      : /exam|test|assessment|kpsea|kjsea|kcse/.test(t)
        ? 'Please help your child revise, rest well and arrive on time.'
        : /trip|excursion|tour|visit/.test(t)
          ? 'Class teachers will share consent forms and any cost.'
          : /closing|holiday|half term|half-term|midterm|break|opening|reopen/.test(t)
            ? 'Please note the dates and plan travel early.'
            : /fee|payment/.test(t)
              ? "Kindly clear any balance through M-Pesa, using your child's admission number as the account."
              : 'Class teachers will share more details.';
  const body = `${greeting}\n\nThis is to let you know about ${topicNoDay.replace(/^the\s+/i, 'the ')}${when ? ` on ${when}` : ''}. ${extra}\n\nIf you have any questions, please contact the school office.\n\nThank you,\n${ctx.auth.user.fullName}`;
  const b = announcementProposal(ctx, { title, body, audience });
  if ('error' in b) return out('draft_announcement', b.error);
  const proposals: Proposal[] = [b];
  if (day && can(ctx.auth, 'calendar.manage')) {
    const ev = calendarEventProposal(ctx, { title: cap(topicNoDay).slice(0, 160), startsOn: day.date, audience: audience[0] === 'all' ? 'everyone' : audience[0] === 'students' ? 'learners' : audience[0] });
    if (!('error' in ev)) proposals.push(ev);
  }
  return out('draft_announcement', `Here is a draft${when ? ` for ${when}` : ''}. Edit anything you like, then publish. It goes to ${audience[0] === 'all' ? 'everyone' : audience[0]} on the Announcements page; no SMS is sent.`, {
    proposals,
    suggestions: can(ctx.auth, 'messages.send') ? ['Also send it by SMS to all parents'] : [],
  });
}

async function feeReminders(ctx: Ctx, p: Parsed): Promise<Out> {
  if (!can(ctx.auth, 'finance.manage', 'finance.collect') || !can(ctx.auth, 'messages.send'))
    return refuse('fee_reminders', 'fee reminders', 'The bursar', ctx);
  const ref = classRef(p.raw);
  const proposals: Proposal[] = [];
  const notes: string[] = [];
  const minM = p.raw.match(/(?:over|above|more than|at least|>=?)\s*(?:kes|ksh|sh)?\s*([\d,]+)/i);
  const minBalance = minM ? Number(minM[1].replace(/,/g, '')) : 1;
  if (ref) {
    const cl = await ctx.tools.call('classes');
    if (!cl.ok) return out('fee_reminders', cl.error);
    const matched = matchClasses(cl.data as any[], ref);
    if (!matched.length) return out('fee_reminders', `I couldn't find ${cap(ref.level)}${ref.stream ? ` ${cap(ref.stream)}` : ''}. Classes: ${(cl.data as any[]).map((c) => c.name).join(', ')}.`);
    for (const c of matched.slice(0, 4)) pushProposal(proposals, notes, await feeRemindersProposal(ctx, { classId: c.id, className: c.name, minBalance }));
  } else pushProposal(proposals, notes, await feeRemindersProposal(ctx, { minBalance }));
  if (!proposals.length) return out('fee_reminders', notes.join('\n') || 'Nobody to remind.');
  return out('fee_reminders', `Ready to send. Only guardians who consented to SMS get a message.${notes.length ? `\n\n${notes.join('\n')}` : ''}`, { proposals });
}

async function sendSms(ctx: Ctx, p: Parsed): Promise<Out> {
  if (!can(ctx.auth, 'messages.send')) return refuse('send_sms', 'SMS sending', 'School leaders and the office', ctx);
  const body = after(p.raw, ['saying', 'says', 'telling them', 'to say', 'that', 'message:', 'text:']) ?? (after(p.raw, ['about']) ? `Reminder: ${after(p.raw, ['about'])}.` : null);
  if (!body) return out('send_sms', 'What should the message say? For example: "Send an SMS to Grade 6 parents saying school closes at noon tomorrow".');
  let audience: SmsAudience = { type: 'parents_all' };
  let label = 'all parents';
  const ref = classRef(p.raw.replace(/\b(saying|that|about)\b.*$/i, ''));
  if (ref && can(ctx.auth, 'classes.view', 'classes.manage')) {
    const cl = await ctx.tools.call('classes');
    const matched = cl.ok ? matchClasses(cl.data as any[], ref) : [];
    if (!matched.length) return out('send_sms', `I couldn't find ${cap(ref.level)}${ref.stream ? ` ${cap(ref.stream)}` : ''}.`);
    audience = { type: 'parents_classes', classIds: matched.map((c) => c.id) };
    label = `parents of ${matched.map((c) => c.name).join(', ')}`;
  } else if (has(p, 'staff', 'teachers', 'teacher') && !has(p, 'parent', 'parents', 'guardians')) {
    audience = { type: 'staff_all' };
    label = 'all staff';
  }
  const b = await smsProposal(ctx, { audience, audienceLabel: label, body: cap(body.replace(/[.!]*$/, '.')) });
  if ('error' in b) return out('send_sms', b.error);
  return out('send_sms', 'Check the message and recipients, then send.', { proposals: [b] });
}

async function attention(ctx: Ctx): Promise<Out> {
  const kind = roleKind(ctx);
  if (kind === 'leader') {
    const r = await ctx.tools.call('principal_dashboard', {}, { source: 'Insights · today' });
    if (!r.ok) return out('attention', r.error);
    const ins = (r.data.insights as any[]).filter((i) => i.status !== 'resolved').sort((a, b) => b.severity - a.severity);
    if (!ins.length) return out('attention', 'Nothing urgent today. Registers, staffing and fees look on track.');
    const top = ins.slice(0, 3);
    const lines = top.map((i, n) => {
      const href = i.data?.find((d: any) => d.href)?.href;
      return `${n + 1}. **${i.title}**${i.status === 'acknowledged' ? ' (acknowledged)' : ''}\n   ${i.action} Owner: ${i.responsible}.${href && canOpen(ctx.auth, href) ? ` ${link('See details', href)}` : ''}`;
    });
    const proposals: Proposal[] = [];
    const notes: string[] = [];
    for (const i of top.filter((x) => x.status === 'open').slice(0, 2)) if (can(ctx.auth, 'insights.manage')) pushProposal(proposals, notes, insightAckProposal(ctx, { key: i.key, title: i.title }));
    return out('attention', `**${plural(Math.min(3, ins.length), 'thing')} to act on today**${ins.length > 3 ? ` (of ${ins.length})` : ''}:\n${lines.join('\n')}`, {
      proposals,
      suggestions: ['Who is absent today?', 'Which lessons need cover?', 'Show pending leave requests'],
    });
  }
  if (kind === 'teacher') {
    const r = await ctx.tools.call('teacher_dashboard');
    if (!r.ok || !r.data.staff) return out('attention', "Your account isn't linked to a staff record yet.");
    const d = r.data;
    const pending = (d.classes as any[]).filter((c) => c.isClassTeacher && !c.registerTaken);
    const parts: string[] = [];
    if (!d.clockToday?.clockInAt) parts.push("You haven't clocked in today.");
    for (const c of pending) parts.push(`Take the **${c.name}** register. ${safeLink(ctx, 'Open register', `/app/attendance/register/${c.id}`)}`);
    if (d.attention.length) parts.push(`Follow up on repeated absences:\n${list((d.attention as any[]).map((x) => `${safeLink(ctx, x.name, `/app/students/${x.id}`)} · ${x.class}: ${plural(x.absences, 'absence')} in 10 days`))}`);
    return out('attention', parts.length ? parts.join('\n\n') : 'You are all caught up: registers are in and no learners need follow up.', { blocks: [teacherClasses(d)], suggestions: ["What's on my timetable today?"] });
  }
  if (kind === 'bursar') return collections(ctx, parse('collected this week'));
  if (kind === 'parent' || kind === 'learner') return childrenSummary(ctx, 'attention');
  return calendar(ctx);
}

async function counts(ctx: Ctx): Promise<Out> {
  if (can(ctx.auth, 'insights.view', 'attendance.view') && can(ctx.auth, 'attendance.view', 'insights.view') && roleKind(ctx) === 'leader') {
    const r = await ctx.tools.call('principal_dashboard', {}, { source: 'School overview' });
    if (!r.ok) return out('counts', r.error);
    const c = r.data.counts;
    return out('counts', `**${c.learners} learners** (${c.girls} girls, ${c.learners - c.girls} boys) in ${plural(c.classes, 'class', 'classes')}, and **${c.staff} staff** (${c.teachers} teaching).`, {
      blocks: [{ type: 'stats', items: [
        { label: 'Learners', value: String(c.learners), hint: `${c.girls} girls, ${c.learners - c.girls} boys` },
        { label: 'Classes', value: String(c.classes) },
        { label: 'Staff', value: String(c.staff), hint: `${c.teachers} teaching` },
      ] }],
    });
  }
  if (can(ctx.auth, 'classes.view')) {
    const r = await ctx.tools.call('classes');
    if (!r.ok) return out('counts', r.error);
    const total = (r.data as any[]).reduce((s, c) => s + c.learners, 0);
    return out('counts', `${total} learners in ${plural(r.data.length, 'class', 'classes')} you can see:\n${list((r.data as any[]).map((c) => `${c.name}: ${c.learners}`), 12)}`);
  }
  return refuse('counts', 'school-wide numbers', 'School leaders', ctx);
}

async function announcements(ctx: Ctx): Promise<Out> {
  if (!can(ctx.auth, 'announcements.view', 'announcements.publish')) return refuse('announcements', 'announcements', 'Staff and parents', ctx);
  const r = await ctx.tools.call('announcements');
  if (!r.ok) return out('announcements', r.error);
  const items = (r.data as any[]).slice(0, 5);
  if (!items.length) return out('announcements', 'There are no announcements yet.');
  return out('announcements', `Latest announcements:\n${list(items.map((a) => `**${a.title}** · ${longDate(String(a.publishedAt).slice(0, 10))}${a.publishedBy ? ` · ${a.publishedBy}` : ''}`))}`, {
    navigate: canOpen(ctx.auth, '/app/announcements') ? { path: '/app/announcements', label: 'Announcements' } : undefined,
  });
}

async function learnerLookup(ctx: Ctx, p: Parsed): Promise<Out | null> {
  if (!can(ctx.auth, ...STUDENT_PERMS)) return null;
  const r = await resolveLearners(ctx, p, LEARNER_STOP);
  if (!r.names.length) return null;
  if (!r.hits.length) return out('learner', noLearnerText(ctx, r, 'records'));
  if (r.hits.length > 1) return out('learner', `I found ${r.hits.length} learners:\n${pickList(ctx, r.hits, (h) => `/app/students/${h.id}`)}`);
  const h = r.hits[0];
  const s = h.extra;
  const links = [safeLink(ctx, 'Profile', `/app/students/${h.id}`)];
  if (can(ctx.auth, ...REPORT_PERMS) && canOpen(ctx.auth, `/app/report-cards/${h.id}`)) links.push(link('Report card', `/app/report-cards/${h.id}`));
  if (can(ctx.auth, ...FIN_VIEW)) links.push(safeLink(ctx, 'Fee statement', `/app/finance/learners/${h.id}`));
  return out('learner', `**${h.name}** · ${s.className ?? 'No class'} · Adm ${s.admissionNo}\nGuardian: ${s.guardianName ?? '—'}${s.guardianPhone ? `, ${s.guardianPhone}` : ''}.\n\n${links.join(' · ')}`, {
    blocks: [{ type: 'stats', title: h.name, items: [
      { label: 'Class', value: s.className ?? 'No class' },
      { label: 'Adm no.', value: String(s.admissionNo ?? '—') },
      { label: 'Attendance', value: pct(s.attendanceRate), hint: 'last 4 weeks', tone: rateTone(s.attendanceRate) },
    ] }],
    navigate: canOpen(ctx.auth, `/app/students/${h.id}`) ? { path: `/app/students/${h.id}`, label: h.name } : undefined,
  });
}

/** True only when the user explicitly asked to open or go to a page; then the panel may change page. */
export const explicitOpen = (p: Pick<Parsed, 'text'>) => /\b(open|go to|goto|take me to|navigate to|bring up|switch to|visit)\b/.test(p.text);

function openPage(ctx: Ctx, p: Parsed): Out | null {
  const page = findPage(ctx.auth, p.raw);
  if (page) {
    const auto = explicitOpen(p);
    return out('open_page', auto ? `Opening **${page.label}**.` : `Tap below to open **${page.label}**.`, { navigate: { path: page.path, label: page.label, auto } });
  }
  const any = PAGES.find((pg) => pg.words.concat(pg.label.toLowerCase()).some((w) => ` ${p.text} `.includes(` ${w} `)));
  if (any) return out('open_page', `${any.label} is not part of your role, so I can't open it for you.`, { refused: true });
  return null;
}

async function pageSummary(ctx: Ctx, p: Parsed): Promise<Out> {
  const path = (ctx.page?.path ?? '/app').split(/[?#]/)[0].replace(/\/+$/, '') || '/app';
  const id = path.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0];
  const title = ctx.page?.title || pageLabel(path);
  if (path === '/app' || path === '/app/profile') return attention(ctx);
  if (path === '/app/attendance') {
    if (!can(ctx.auth, 'attendance.view')) return absent(ctx, p);
    return attendanceByClass(ctx, 'page_summary');
  }
  if (path === '/app/finance') return can(ctx.auth, 'finance.view') ? collections(ctx, p) : feeBalance(ctx, parse('who owes the most'));
  if (path === '/app/timetable/cover') return cover(ctx, p);
  if (path === '/app/leave') return leave(ctx, parse('pending leave requests'));
  if (path === '/app/announcements') return announcements(ctx);
  if (path === '/app/timetable' || path === '/app/calendar') return calendar(ctx);
  if (path === '/app/classes') {
    const r = await ctx.tools.call('classes');
    if (!r.ok) return out('page_summary', r.error);
    const cls = r.data as any[];
    const noTeacher = cls.filter((c) => !c.classTeacherId).map((c) => c.name);
    const gaps = cls.filter((c) => c.unassignedSubjects > 0).map((c) => `${c.name} (${c.unassignedSubjects})`);
    const notTaken = cls.filter((c) => c.learners > 0 && !c.registerTaken).map((c) => c.name);
    return out('page_summary', `**${plural(cls.length, 'class', 'classes')}**, ${cls.reduce((s, c) => s + c.learners, 0)} learners.${noTeacher.length ? `\nNo class teacher: ${noTeacher.join(', ')}.` : ''}${gaps.length ? `\nSubjects without a teacher: ${gaps.join(', ')}.` : ''}${notTaken.length ? `\nRegister not taken today: ${notTaken.join(', ')}.` : ''}`);
  }
  if (id && path.startsWith('/app/students/')) {
    const r = await ctx.tools.call('learner_profile', { studentId: id });
    if (!r.ok) return out('page_summary', r.error);
    const s = r.data;
    const t = s.term;
    const rate = t?.marked ? Math.round((100 * t.present) / t.marked) : null;
    const missingConsent = (s.consents as any[]).filter((c) => !c.granted).map((c) => String(c.purpose).replace(/_/g, ' '));
    return out('page_summary', `**${s.firstName} ${s.lastName}** · ${s.className ?? 'No class'} · class teacher ${s.classTeacher ?? '—'}.\n${t ? `This term: ${rate ?? '—'}% attendance, ${plural(t.absent, 'absence')}, ${t.late} late.` : ''}${rate != null && rate < 85 ? ' Attendance is below 85%: call the guardian and record the reason.' : ''}${missingConsent.length ? `\nConsent not given for: ${missingConsent.join(', ')}.` : ''}\nGuardian: ${s.guardians?.[0]?.fullName ?? '—'}${s.guardians?.[0]?.phone ? `, ${s.guardians[0].phone}` : ''}.`);
  }
  if (id && path.startsWith('/app/report-cards/')) {
    const r = await ctx.tools.call('report_card', { studentId: id });
    if (!r.ok) return out('page_summary', r.error);
    const d = r.data;
    const drafts = (d.areas as any[]).filter((a) => a.commentIsDraft && a.overall).length;
    return out('page_summary', `${d.learner.firstName}'s report card for ${d.period?.name ?? 'this term'}: overall ${d.overall ? `**${d.overall.level}** (${d.overall.levelLabel})` : 'not yet assessed'}.${drafts ? `\n${plural(drafts, 'learning area comment')} and ${d.remarks.classTeacherIsDraft ? 'the class teacher remark are' : 'are'} still drafts written by Owlbrain: review and save them before printing.` : ''}`);
  }
  if (id && path.startsWith('/app/attendance/register/')) {
    const r = await ctx.tools.call('class_register', { classId: id });
    if (!r.ok) return out('page_summary', r.error);
    const e = r.data.entries as any[];
    const unmarked = e.filter((x) => !x.status).length;
    const risk = e.filter((x) => x.recentAbsences >= 3).map((x) => `${x.firstName} ${x.lastName} (${x.recentAbsences})`);
    return out('page_summary', `${r.data.class?.name ?? 'This class'}: ${e.length} learners, ${unmarked ? `${unmarked} not marked yet. Tap "Mark rest present", then change the exceptions and save.` : 'all marked.'}${risk.length ? `\nRepeated absences in 10 days: ${risk.join(', ')}.` : ''}`);
  }
  if (id && path.startsWith('/app/finance/learners/')) {
    const r = await ctx.tools.call('fee_statement', { studentId: id });
    if (!r.ok) return out('page_summary', r.error);
    const d = r.data;
    return out('page_summary', `${d.learner.name}: billed ${money(ctx, d.billed)}, paid ${money(ctx, d.paid)}, balance **${money(ctx, d.balance)}**.${d.balance > 0 && d.guardian?.phone ? ` You can send an M-Pesa request to ${d.guardian.phone} from this page.` : ''}`);
  }
  return out('page_summary', `You're on **${title}**. I can't summarise this page yet, but I can answer questions about attendance, fees, leave, cover, report cards and announcements.`, { suggestions: roleSuggestions(ctx).slice(0, 3) });
}

function help(ctx: Ctx): Out {
  const s = roleSuggestions(ctx);
  return out('help', `Hello ${ctx.auth.user.fullName.split(' ')[0]}! I can answer questions from your school's records, open pages for you and prepare actions for you to confirm. I only use what your role can already see. Try:\n${list(s)}`, { suggestions: s.slice(0, 4) });
}

// ───── Router
const OVERVIEW_RE = /\b(dashboard|overview|snapshot|at a glance|how (is|s) (the )?school|how the school|school today|how are things|how is (it|everything) going|state of the school|daily summary|summary of (today|the day)|(child|children|kids|son|daughter) day)\b/;

// Building the school by talking: "add French under Languages", "create a Music department".
const SETUP_RE = /^\s*(please\s+|can you\s+|could you\s+|tafadhali\s+)*(add|create|make|set ?up|put|remove|delete|we (also )?(have|teach|offer)|we don'?t teach|grade \d+ has|form \d has|ongeza|tunafundisha)\b/i;
const SETUP_THING = /\b(subjects?|learning areas?|units?|departments?|facult(y|ies)|streams?|somo|masomo|idara|under|teach|offer|grade \d+ has|form \d has|add (grade|form|year) \d+|(junior|senior|primary|pre-?primary) (school|section)?)\b/i;
const SETUP_NOT = /\b(learners?|students?|pupils?|teachers?|staff|parents?|guardians?|homework|assignment|book|exam|paper|marks?|fees?|payment|lesson|meeting|reminder)\b/i;

export async function builtinReply(ctx: Ctx, message: string): Promise<Out> {
  const p = parse(message);
  const t = p.text;
  if (!t || /^(hi|hello|hey|habari|jambo|sasa|niaje|good (morning|afternoon|evening)|help|what can you do|who are you)\b/.test(t) && t.split(' ').length <= 5) return help(ctx);

  if ((has(p, 'summarise', 'summarize', 'summary', 'explain') && has(p, 'page', 'this', 'here', 'screen')) || /what should i do (here|on this page)|what (is|am i looking at) (this|here)|what does this page/.test(t))
    return pageSummary(ctx, p);
  if (has(p, 'announcement', 'announce', 'notice') && (has(p, 'draft', 'write', 'create', 'make', 'post', 'publish', 'prepare', 'new', 'announce') || /^announce/.test(t))) return draftAnnouncement(ctx, p);
  if (has(p, 'calendar', 'event') && /^\s*(please\s+)?(can you\s+)?(add|put|create|schedule)\b/i.test(p.raw)) return addEvent(ctx, p);
  if (SETUP_RE.test(p.raw) && SETUP_THING.test(p.raw) && !SETUP_NOT.test(p.raw)) {
    const b = await setupProposal(ctx, p.raw);
    if (b && 'error' in b) return out('setup', b.error);
    if (b) return out('setup', 'Is this right? Nothing changes until you confirm.', { proposals: [b] });
  }
  if (has(p, 'reminder', 'reminders', 'remind') && has(p, 'fee', 'fees', 'balance', 'balances', 'arrears', 'owing', 'pay')) return feeReminders(ctx, p);
  if (has(p, 'sms', 'text', 'message', 'messages') && has(p, 'send', 'tell', 'notify') && !has(p, 'fee', 'fees')) return sendSms(ctx, p);
  if (has(p, 'leave') || (has(p, 'approve', 'decline', 'reject') && has(p, 'request', 'requests'))) return leave(ctx, p);
  if (has(p, 'cover', 'uncovered', 'substitute', 'relief') || (has(p, 'lesson', 'lessons') && has(p, 'need', 'needs', 'without', 'missing'))) return cover(ctx, p);
  if (has(p, 'register', 'registers', 'roll') && has(p, 'take', 'mark', 'open', 'do', 'fill', 'call', 'start', 'my')) return takeRegister(ctx, p);
  if (has(p, 'report card', 'report cards', 'results', 'grades', 'marks', 'performance') || (has(p, 'report') && has(p, 'card'))) return reportCard(ctx, p);
  if (/\b(open|go to|goto|take me to|navigate to|bring up|switch to|visit)\b/.test(t)) {
    const o = openPage(ctx, p);
    if (o) return o;
  }
  if (OVERVIEW_RE.test(t)) return overview(ctx, p);
  if (has(p, 'attendance', 'registers') && can(ctx.auth, 'attendance.view') && !has(p, 'absent', 'absentees', 'absence', 'absences', 'my', 'child', 'children') && (has(p, 'by class', 'per class', 'classes', 'today', 'school') || /\battendance (today|now)\b/.test(t)))
    return attendanceByClass(ctx);
  if (has(p, 'collect','collected', 'collection', 'collections', 'revenue', 'income', 'received') || (has(p, 'how much') && has(p, 'paid', 'payments', 'payment'))) return collections(ctx, p);
  if (has(p, 'balance', 'balances', 'owe', 'owes', 'owing', 'arrears', 'fee', 'fees', 'outstanding', 'statement')) return feeBalance(ctx, p);
  if (has(p, 'absent', 'absentees', 'absence', 'absences', 'away') || /\bnot (in|at) school\b|\bwho (is|s) (missing|out)\b|clocked in|clock in/.test(t)) return absent(ctx, p);
  if (has(p, 'calendar', 'schedule', 'agenda', 'events', 'timetable') || /\bmy (day|lessons)\b|\bwhat (s )?on\b|\bwhats on\b|coming up|upcoming/.test(t)) return calendar(ctx);
  if (has(p, 'attention', 'urgent', 'priorities', 'insight', 'insights', 'issues', 'problems', 'focus') || /what should i (do|focus on)|anything i should know|follow up/.test(t)) return attention(ctx);
  if (has(p, 'how many') && has(p, 'learners', 'learner', 'students', 'pupils', 'staff', 'teachers', 'classes')) return counts(ctx);
  if (has(p, 'announcements', 'notices', 'news')) return announcements(ctx);
  if (has(p, 'child', 'children', 'kids', 'son', 'daughter') || /how (is|are) (my|we)|my attendance/.test(t)) return childrenSummary(ctx);
  if (has(p, 'attendance', 'present')) return absent(ctx, p);
  const learner = await learnerLookup(ctx, p);
  if (learner) return learner;
  const o = openPage(ctx, p);
  if (o) return o;
  return out('unknown', `I'm not sure how to help with that yet. I work best with questions about attendance, fees, report cards, leave, lesson cover, announcements and your calendar.`, {
    suggestions: roleSuggestions(ctx).slice(0, 4),
  });
}

export const builtinEngine: Engine = {
  name: 'builtin',
  async reply(ctx, message) {
    const r = await builtinReply(ctx, message);
    const blocks = sanitizeBlocks(r.blocks);
    return { ...r, blocks: blocks.length ? blocks : undefined, sources: ctx.tools.sources };
  },
};
