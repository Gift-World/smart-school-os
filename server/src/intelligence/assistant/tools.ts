import { can, SESSION_COOKIE, type TenantAuth } from '../../core/identity/context.js';
import type { Permission } from '../../core/authz/permissions.js';
import type { Source } from './types.js';

/**
 * Data tools. Each one is a whitelisted, read-only Owlbrain endpoint called through the app
 * itself with the signed-in user's own session cookie, so the endpoint's permission
 * checks, plan modules and Postgres row-level security apply exactly as they do on the page.
 * The assistant never reads data in system context.
 */
type Args = Record<string, unknown>;
interface ToolDef {
  description: string;
  /** JSON Schema properties for the Claude engine. */
  params?: Record<string, { type: string; description: string; enum?: string[] }>;
  required?: string[];
  /** The user needs at least one of these; checked before any call is made. */
  perms: Permission[];
  method?: 'GET' | 'POST';
  path: (a: Args) => string;
  body?: (a: Args) => unknown;
  source: (a: Args) => string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const uuid = (v: unknown) => {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new ToolArgError('Expected an id from an earlier result');
  return v;
};
const optDate = (v: unknown) => (typeof v === 'string' && DATE_RE.test(v) ? v : undefined);
const str = (v: unknown, max = 60) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const qs = (o: Record<string, unknown>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '' && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};
const day = (a: Args) => (optDate(a.date) ? String(a.date) : 'today');

export class ToolArgError extends Error {}

const FIN_VIEW: Permission[] = ['finance.view', 'finance.collect', 'finance.manage'];

export const TOOLS = {
  principal_dashboard: {
    description: "School command center for today: learner and staff counts, today's attendance totals, absent learners (first 12), registers taken per class, 15-day attendance trend, open insights (what needs attention, with evidence and owner) and latest announcements.",
    perms: ['insights.view', 'attendance.view'],
    path: () => '/api/dashboard/principal',
    source: () => 'Command center · today',
  },
  teacher_dashboard: {
    description: "The signed-in teacher's classes (register taken today or not, 10-day attendance rate), learners in their own class with 2+ recent absences, and their clock-in today.",
    perms: ['attendance.record', 'classes.view'],
    path: () => '/api/dashboard/teacher',
    source: () => 'My classes · today',
  },
  parent_dashboard: {
    description: "The signed-in parent's own children: class, class teacher, today's attendance status, term attendance and subjects.",
    perms: ['children.view'],
    path: () => '/api/dashboard/parent',
    source: () => 'My children · this term',
  },
  student_dashboard: {
    description: "The signed-in learner's own record: class, today's attendance, term attendance and subjects.",
    perms: ['self.view'],
    path: () => '/api/dashboard/student',
    source: () => 'My record · this term',
  },
  attendance_overview: {
    description: 'Per-class register totals (present, late, absent, excused) and staff clock-in times for a date (default today).',
    params: { date: { type: 'string', description: 'YYYY-MM-DD, default today' } },
    perms: ['attendance.view'],
    path: (a) => `/api/attendance/overview${qs({ date: optDate(a.date) })}`,
    source: (a) => `Attendance · ${day(a)}`,
  },
  class_register: {
    description: "One class's register for a date: each learner's status and recent absences.",
    params: { classId: { type: 'string', description: 'Class id' }, date: { type: 'string', description: 'YYYY-MM-DD, default today' } },
    required: ['classId'],
    perms: ['attendance.record', 'attendance.record.any', 'attendance.view'],
    path: (a) => `/api/attendance/register${qs({ classId: uuid(a.classId), date: optDate(a.date) })}`,
    source: (a) => `Register · ${day(a)}`,
  },
  classes: {
    description: 'All classes with class teacher, number of learners and whether the register was taken today.',
    perms: ['classes.view', 'classes.manage'],
    path: () => '/api/classes',
    source: () => 'Classes',
  },
  find_learners: {
    description: 'Search learners the user may see by name or admission number. Returns id, class, guardian and 4-week attendance rate.',
    params: { q: { type: 'string', description: 'Name or admission number' }, classId: { type: 'string', description: 'Optional class id' } },
    perms: ['students.view', 'students.view.assigned', 'students.manage'],
    path: (a) => `/api/students${qs({ q: str(a.q), classId: a.classId ? uuid(a.classId) : undefined })}`,
    source: () => 'Learners',
  },
  learner_profile: {
    description: "A learner's profile: class, guardians, consents and attendance history.",
    params: { studentId: { type: 'string', description: 'Learner id' } },
    required: ['studentId'],
    perms: ['students.view', 'students.view.assigned', 'students.manage'],
    path: (a) => `/api/students/${uuid(a.studentId)}`,
    source: () => 'Learner profile',
  },
  report_card: {
    description: "A learner's CBE report card for the current term: overall level, each learning area, attendance and remarks.",
    params: { studentId: { type: 'string', description: 'Learner id' } },
    required: ['studentId'],
    perms: ['assessments.record', 'assessments.manage', 'reports.view', 'children.view', 'self.view'],
    path: (a) => `/api/report-cards/${uuid(a.studentId)}`,
    source: () => 'Assessments · report card',
  },
  fee_balances: {
    description: 'Learner fee balances (billed, paid, balance, last payment). Filter by name, class or owing.',
    params: {
      q: { type: 'string', description: 'Learner name or admission number' },
      classId: { type: 'string', description: 'Optional class id' },
      filter: { type: 'string', description: 'all | owing | cleared | credit | unbilled', enum: ['all', 'owing', 'cleared', 'credit', 'unbilled'] },
      sort: { type: 'string', description: 'name | balance', enum: ['name', 'balance'] },
    },
    perms: FIN_VIEW,
    path: (a) => `/api/finance/learners${qs({ q: str(a.q), classId: a.classId ? uuid(a.classId) : undefined, filter: ['all', 'owing', 'cleared', 'credit', 'unbilled'].includes(String(a.filter)) ? a.filter : undefined, sort: a.sort === 'balance' ? 'balance' : undefined })}`,
    source: () => 'Fees · learner balances',
  },
  fee_statement: {
    description: "One learner's fee statement: invoices, payments and balance.",
    params: { studentId: { type: 'string', description: 'Learner id' } },
    required: ['studentId'],
    perms: FIN_VIEW,
    path: (a) => `/api/finance/learners/${uuid(a.studentId)}`,
    source: () => 'Fees · statement',
  },
  finance_summary: {
    description: 'Fee totals this term: billed, collected, outstanding, collection rate, collected today and this week, by class, arrears top 10, expenses.',
    perms: ['finance.view'],
    path: () => '/api/finance/summary',
    source: () => 'Fees & payments · this term',
  },
  my_children_fees: {
    description: "The signed-in parent's own children's fee balances and recent payments.",
    perms: ['children.view'],
    path: () => '/api/finance/my/children',
    source: () => 'Fees · my children',
  },
  my_homework: {
    description: "Homework for the signed-in parent's own children (or the signed-in learner): items set in the last 4 weeks with due date, status (not_started, missing = overdue, submitted, returned) and counts.",
    perms: ['children.view', 'self.view'],
    path: () => '/api/homework/mine',
    source: () => 'Homework · my children',
  },
  leave_requests: {
    description: 'Staff leave requests (default pending), with the balance each would leave.',
    params: { status: { type: 'string', description: 'pending | approved | declined | all', enum: ['pending', 'approved', 'declined', 'all'] } },
    perms: ['leave.manage'],
    path: (a) => `/api/leave/requests${qs({ status: ['pending', 'approved', 'declined', 'all'].includes(String(a.status)) ? a.status : undefined })}`,
    source: () => 'Leave · requests',
  },
  cover_day: {
    description: 'Lessons on a date (default today) whose teacher is away (leave or not clocked in), current cover and ranked cover suggestions.',
    params: { date: { type: 'string', description: 'YYYY-MM-DD, default today' } },
    perms: ['timetable.manage'],
    path: (a) => `/api/timetable/cover${qs({ date: optDate(a.date) })}`,
    source: (a) => `Lesson cover · ${day(a)}`,
  },
  my_lessons_today: {
    description: "The signed-in teacher's lessons today, including cover duties.",
    perms: ['timetable.view', 'timetable.manage'],
    path: () => '/api/timetable/today',
    source: () => 'Timetable · today',
  },
  announcements: {
    description: 'Latest announcements visible to the user.',
    perms: ['announcements.view', 'announcements.publish'],
    path: () => '/api/announcements',
    source: () => 'Announcements',
  },
  calendar: {
    description: 'Upcoming school calendar events for the user.',
    perms: ['calendar.view', 'calendar.manage'],
    path: () => '/api/calendar/upcoming?limit=8',
    source: () => 'Calendar · upcoming',
  },
  fee_reminders_preview: {
    description: 'Preview (does not send) fee reminder SMS: how many guardians would get one, how many are skipped and a sample message.',
    params: { classId: { type: 'string', description: 'Optional class id' }, minBalance: { type: 'number', description: 'Minimum balance, default 1' } },
    perms: ['finance.manage', 'finance.collect'],
    method: 'POST',
    path: () => '/api/finance/reminders/preview',
    body: (a) => ({ classId: a.classId ? uuid(a.classId) : undefined, minBalance: typeof a.minBalance === 'number' && a.minBalance >= 0 ? a.minBalance : 1 }),
    source: () => 'Fees · reminder preview',
  },
  sms_preview: {
    description: 'Preview (does not send) an SMS: recipients, skipped and cost.',
    perms: ['messages.send'],
    method: 'POST',
    path: () => '/api/messages/preview',
    body: (a) => ({ audience: a.audience, body: str(a.body, 918), template: 'general_notice' }),
    source: () => 'Messages · preview',
  },
} satisfies Record<string, ToolDef>;

export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];
/** Tools the Claude engine may call on its own (previews are used by proposals only). */
export const MODEL_TOOLS: ToolName[] = TOOL_NAMES.filter((n) => n !== 'sms_preview' && n !== 'fee_reminders_preview');

export type ToolResult<T = any> = { ok: true; data: T } | { ok: false; status: number; error: string };

let appPromise: Promise<{ request: (path: string, init: RequestInit) => Response | Promise<Response> }> | null = null;
/** The Owlbrain app, created lazily (importing it at module load would be circular). */
function internalApp() {
  appPromise ??= import('../../app.js').then((m) => m.createApp());
  return appPromise;
}

export class ToolRunner {
  readonly used: string[] = [];
  readonly sources: Source[] = [];
  private cache = new Map<string, ToolResult>();

  constructor(
    readonly auth: TenantAuth,
    private sessionToken: string,
  ) {}

  allowed(name: ToolName) {
    return can(this.auth, ...(TOOLS[name] as ToolDef).perms);
  }

  async call<T = any>(name: ToolName, args: Args = {}, opts: { source?: string } = {}): Promise<ToolResult<T>> {
    const def = TOOLS[name] as ToolDef;
    if (!def) return { ok: false, status: 400, error: 'Unknown tool' };
    if (!this.allowed(name)) return { ok: false, status: 403, error: 'Your role does not have access to this information.' };
    let path: string;
    let body: unknown;
    try {
      path = def.path(args);
      body = def.body?.(args);
    } catch (e) {
      return { ok: false, status: 400, error: e instanceof ToolArgError ? e.message : 'Invalid input' };
    }
    const method = def.method ?? 'GET';
    const key = `${method} ${path} ${JSON.stringify(body ?? null)}`;
    const cached = this.cache.get(key);
    if (cached) return cached as ToolResult<T>;
    if (!this.used.includes(name)) this.used.push(name);
    const app = await internalApp();
    const res = await app.request(path, {
      method,
      headers: { cookie: `${SESSION_COOKIE}=${this.sessionToken}`, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    });
    let data: any = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const out: ToolResult<T> = res.ok ? { ok: true, data } : { ok: false, status: res.status, error: data?.error ?? `Request failed (${res.status})` };
    this.cache.set(key, out);
    if (out.ok) {
      const label = opts.source ?? def.source(args);
      if (!this.sources.some((s) => s.label === label)) this.sources.push({ label });
    }
    return out;
  }
}
