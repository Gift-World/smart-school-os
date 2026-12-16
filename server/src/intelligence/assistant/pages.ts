import { can, type TenantAuth } from '../../core/identity/context.js';
import type { Permission } from '../../core/authz/permissions.js';
import { levenshtein, normalize } from './nlp.js';

/**
 * Pages the assistant may open. Mirrors the sidebar in web/src/components/AppShell.tsx
 * (same paths and permissions), plus detail pages. The assistant only ever returns a path
 * the signed-in user could reach from their own navigation.
 */
export interface PageDef {
  path: string;
  label: string;
  perms: Permission[] | null;
  words: string[];
}

export const PAGES: PageDef[] = [
  { path: '/app', label: 'Dashboard', perms: null, words: ['dashboard', 'home', 'command center', 'command centre', 'overview', 'main page'] },
  { path: '/app/calendar', label: 'Calendar', perms: ['calendar.view', 'calendar.manage'], words: ['calendar', 'events', 'school calendar', 'holidays'] },
  { path: '/app/reports', label: 'Reports', perms: ['reports.analytics'], words: ['reports', 'reports centre', 'reports center', 'analytics'] },
  { path: '/app/attendance', label: 'Attendance', perms: ['attendance.view', 'attendance.record', 'attendance.record.any'], words: ['attendance', 'registers', 'absences'] },
  { path: '/app/attendance/corrections', label: 'Register corrections', perms: ['attendance.record', 'attendance.record.any'], words: ['corrections', 'register corrections'] },
  { path: '/app/students', label: 'Learners', perms: ['students.view', 'students.view.assigned', 'students.manage'], words: ['learners', 'students', 'pupils', 'trainees'] },
  { path: '/app/staff', label: 'Staff', perms: ['staff.view', 'staff.manage'], words: ['staff', 'teachers', 'staff list', 'employees'] },
  { path: '/app/leave', label: 'Leave', perms: ['leave.request', 'leave.manage'], words: ['leave', 'leave requests', 'time off'] },
  { path: '/app/classes', label: 'Classes', perms: ['classes.view', 'classes.manage'], words: ['classes', 'streams'] },
  { path: '/app/timetable', label: 'Timetable', perms: ['timetable.view', 'timetable.manage'], words: ['timetable', 'time table', 'schedule'] },
  { path: '/app/timetable/cover', label: 'Lesson cover', perms: ['timetable.manage'], words: ['cover', 'lesson cover', 'relief', 'substitutes'] },
  { path: '/app/assessments', label: 'Assessments', perms: ['assessments.record', 'assessments.manage', 'reports.view'], words: ['assessments', 'marks', 'cbe', 'exams', 'report cards'] },
  { path: '/app/setup/academics', label: 'Academic structure', perms: ['academics.manage'], words: ['academic structure', 'structure', 'terms', 'learning areas', 'subjects'] },
  { path: '/app/finance', label: 'Fees & payments', perms: ['finance.view', 'finance.collect'], words: ['finance', 'fees', 'payments', 'invoices', 'mpesa', 'm-pesa', 'bursar'] },
  { path: '/app/receipts', label: 'Receipts', perms: ['attendance.clock', 'finance.view', 'finance.manage'], words: ['receipts', 'receipt', 'send receipt', 'fuel receipt', 'expense claim'] },
  { path: '/app/transport', label: 'Transport', perms: ['transport.view', 'transport.manage', 'transport.operate'], words: ['transport', 'bus', 'buses', 'routes', 'trips'] },
  { path: '/app/meals', label: 'Meals & kitchen', perms: ['meals.view', 'meals.manage'], words: ['meals', 'kitchen', 'menu', 'lunch'] },
  { path: '/app/gate', label: 'Gate & visitors', perms: ['gate.operate'], words: ['gate', 'visitors', 'pick ups', 'pickups'] },
  { path: '/app/health', label: 'Sick bay', perms: ['health.manage'], words: ['sick bay', 'health', 'nurse', 'clinic'] },
  { path: '/app/library', label: 'Library', perms: ['library.manage'], words: ['library', 'books', 'loans'] },
  { path: '/app/announcements', label: 'Announcements', perms: ['announcements.view', 'announcements.publish'], words: ['announcements', 'notices', 'news'] },
  { path: '/app/messages', label: 'Messages & SMS', perms: ['messages.view', 'messages.send'], words: ['messages', 'sms', 'outbox', 'texts'] },
  { path: '/app/chat', label: 'Chat', perms: ['attendance.clock', 'staff.view'], words: ['chat', 'chats', 'group', 'groups', 'channel', 'channels', 'whatsapp', 'gumzo'] },
  { path: '/app/people', label: 'Colleagues', perms: ['attendance.clock', 'staff.view'], words: ['colleagues', 'my profile', 'teacher profile', 'connections', 'connect with teachers'] },
  { path: '/app/departments', label: 'Departments', perms: ['attendance.clock', 'staff.view'], words: ['departments', 'department', 'head of department', 'hod', 'idara'] },
  { path: '/app/recognition', label: 'Recognition', perms: ['attendance.clock', 'staff.view'], words: ['recognition', 'best teacher', 'outstanding', 'most improved', 'best class'] },
  { path: '/app/network', label: 'Owlbrain Network', perms: ['network.view'], words: ['network', 'eduos network', 'peer schools', 'benchmarks'] },
  { path: '/app/settings', label: 'Settings', perms: ['institution.manage', 'attendance.policy.manage'], words: ['settings', 'school settings', 'preferences'] },
  { path: '/app/roles', label: 'Roles & permissions', perms: ['roles.manage'], words: ['roles', 'permissions', 'roles and permissions'] },
  { path: '/app/billing', label: 'Plan & billing', perms: ['subscription.view', 'billing.manage'], words: ['billing', 'plan', 'subscription'] },
  { path: '/app/audit', label: 'Audit log', perms: ['audit.view'], words: ['audit', 'audit log', 'activity log'] },
  { path: '/app/profile', label: 'My profile', perms: null, words: ['profile', 'my profile', 'my account'] },
];

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const DETAIL: { re: RegExp; perms: Permission[] }[] = [
  { re: new RegExp(`^/app/students/${UUID}$`, 'i'), perms: ['students.view', 'students.view.assigned', 'students.manage'] },
  { re: new RegExp(`^/app/report-cards/${UUID}$`, 'i'), perms: ['assessments.record', 'assessments.manage', 'reports.view', 'children.view', 'self.view'] },
  { re: new RegExp(`^/app/attendance/register/${UUID}$`, 'i'), perms: ['attendance.record', 'attendance.record.any'] },
  { re: new RegExp(`^/app/finance/learners/${UUID}$`, 'i'), perms: ['finance.view', 'finance.collect', 'finance.manage'] },
  { re: new RegExp(`^/app/staff/${UUID}$`, 'i'), perms: ['staff.view', 'staff.manage'] },
  { re: new RegExp(`^/app/classes/${UUID}$`, 'i'), perms: ['classes.view', 'classes.manage'] },
  { re: new RegExp(`^/app/assessments/${UUID}$`, 'i'), perms: ['assessments.record', 'assessments.manage'] },
];

/** True when the user could open this path from their own navigation. */
export function canOpen(auth: TenantAuth, path: string): boolean {
  const clean = path.split(/[?#]/)[0].replace(/\/+$/, '') || '/app';
  const page = PAGES.find((p) => p.path === clean);
  if (page) return !page.perms || can(auth, ...page.perms);
  const d = DETAIL.find((x) => x.re.test(clean));
  return !!d && can(auth, ...d.perms);
}

export function pageLabel(path: string): string {
  return PAGES.find((p) => p.path === path)?.label ?? 'page';
}

/** Best page for free text ("fees" → Fees & payments), among pages this user can open. */
export function findPage(auth: TenantAuth, text: string): PageDef | null {
  const s = ` ${normalize(text)} `;
  const tokens = s.trim().split(' ');
  let best: { p: PageDef; score: number } | null = null;
  for (const p of PAGES) {
    if (p.perms && !can(auth, ...p.perms)) continue;
    for (const w of [p.label.toLowerCase(), ...p.words]) {
      let score = 0;
      if (s.includes(` ${normalize(w)} `)) score = 10 + w.length;
      else if (!w.includes(' ') && w.length >= 5 && tokens.some((t) => t.length >= 4 && levenshtein(t, w, 1) <= 1)) score = 5 + w.length;
      if (score && (!best || score > best.score)) best = { p, score };
    }
  }
  return best?.p ?? null;
}

/** Replace ids in a path so audit entries never carry record identifiers. */
export const pathPattern = (path: string) => path.replace(new RegExp(UUID, 'gi'), ':id').slice(0, 120);
