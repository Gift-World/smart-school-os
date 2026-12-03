export const PERMISSIONS = {
  'institution.manage': 'Edit institution profile, branding and type',
  'roles.manage': 'Create and edit roles',
  'users.invite': 'Invite staff and guardians to sign in',
  'academics.manage': 'Manage academic years, terms, levels and learning areas',
  'classes.view': 'View classes',
  'classes.manage': 'Create classes and assign teachers',
  'staff.view': 'View staff directory',
  'staff.manage': 'Create and edit staff',
  'students.view': 'View all learners',
  'students.view.assigned': 'View learners in assigned classes',
  'students.manage': 'Register and edit learners and guardians',
  'attendance.policy.manage': 'Configure attendance rules and methods',
  'attendance.record': 'Take registers for assigned classes',
  'attendance.record.any': 'Take or correct registers for any class',
  'attendance.view': 'View institution-wide attendance',
  'attendance.staff.view': 'View staff clock-in records',
  'attendance.clock': 'Clock in and out',
  'attendance.kiosk': 'Open the QR gate kiosk',
  'announcements.publish': 'Publish announcements',
  'announcements.view': 'Read announcements',
  'insights.view': 'View operational insights',
  'insights.manage': 'Acknowledge and resolve insights',
  'audit.view': 'Read the audit log',
  'subscription.view': 'View plan and entitlements',
  'billing.manage': 'Change the subscription plan and billing details',
  'finance.view': 'View fees, invoices, payments and finance reports',
  'finance.manage': 'Set fee structures, issue invoices and record expenses',
  'finance.collect': 'Record payments and start M-Pesa requests',
  'assessments.record': 'Record assessments for assigned classes',
  'assessments.manage': 'Manage assessments, rubrics and strands for any class',
  'reports.view': 'View report cards and assessment summaries',
  'timetable.view': 'View timetables',
  'timetable.manage': 'Build and edit timetables and assign lesson cover',
  'leave.request': 'Request leave',
  'leave.manage': 'Approve or decline staff leave',
  'messages.view': 'See the message outbox (SMS, email)',
  'messages.send': 'Send SMS and messages to guardians and staff',
  'network.view': 'EduOS Network: see the school directory and peer benchmarks',
  'network.manage': 'EduOS Network: opt in, edit the school profile, send and answer connection requests',
  'children.view': 'Guardian: view linked learners',
  'self.view': 'Learner: view own records',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export type Dashboard = 'principal' | 'teacher' | 'student' | 'parent' | 'staff';

const ALL = Object.keys(PERMISSIONS).filter((p) => p !== 'children.view' && p !== 'self.view') as Permission[];
const without = (...ex: Permission[]) => ALL.filter((p) => !ex.includes(p));

export interface RoleTemplate {
  key: string;
  name: string;
  dashboard: Dashboard;
  permissions: Permission[];
}

export const ROLE_TEMPLATES: RoleTemplate[] = [
  { key: 'owner', name: 'Owner / Proprietor', dashboard: 'principal', permissions: ALL },
  { key: 'principal', name: 'Principal / Headteacher', dashboard: 'principal', permissions: ALL },
  {
    key: 'deputy',
    name: 'Deputy Principal',
    dashboard: 'principal',
    permissions: without('institution.manage', 'roles.manage', 'subscription.view', 'network.manage', 'billing.manage', 'finance.manage', 'finance.collect'),
  },
  {
    key: 'teacher',
    name: 'Teacher',
    dashboard: 'teacher',
    permissions: ['classes.view', 'students.view.assigned', 'attendance.record', 'attendance.clock', 'announcements.view', 'assessments.record', 'reports.view', 'timetable.view', 'leave.request'],
  },
  {
    key: 'finance',
    name: 'Finance / Bursar',
    dashboard: 'staff',
    permissions: ['students.view', 'classes.view', 'attendance.clock', 'announcements.view', 'subscription.view', 'finance.view', 'finance.manage', 'finance.collect', 'messages.view', 'messages.send', 'leave.request', 'timetable.view'],
  },
  {
    key: 'hr',
    name: 'HR Officer',
    dashboard: 'staff',
    permissions: ['staff.view', 'staff.manage', 'attendance.staff.view', 'attendance.clock', 'announcements.view', 'users.invite', 'leave.request', 'leave.manage', 'timetable.view'],
  },
  {
    key: 'registrar',
    name: 'Registrar',
    dashboard: 'staff',
    permissions: ['students.view', 'students.manage', 'classes.view', 'attendance.clock', 'announcements.view', 'reports.view', 'leave.request', 'timetable.view'],
  },
  { key: 'parent', name: 'Parent / Guardian', dashboard: 'parent', permissions: ['children.view', 'announcements.view'] },
  { key: 'student', name: 'Learner', dashboard: 'student', permissions: ['self.view', 'announcements.view'] },
];

/** When a user holds several roles, the first match here picks the default dashboard. */
/**
 * Plan modules (plans.modules) that unlock each feature area. A route guarded by
 * requireModule() answers 402 when the school's plan does not include the module.
 */
export const MODULES = {
  finance: 'Fees, invoices, M-Pesa and expenses',
  cbe: 'CBE assessments, portfolios and report cards',
  academics: 'Timetable and lesson cover',
  staff: 'Leave and staff operations',
  communication: 'SMS and message outbox',
} as const;
export type Module = keyof typeof MODULES;

export const DASHBOARD_PRIORITY: Dashboard[] = ['principal', 'staff', 'teacher', 'parent', 'student'];
