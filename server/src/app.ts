import { sendAfterCommit } from './core/messaging/outbox.js';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { HttpError } from './core/lib/http.js';
import { loadAuth, type Env } from './core/identity/context.js';
import { authRoutes } from './core/identity/routes.js';
import { academicRoutes } from './operations/academics/routes.js';
import { setupRoutes } from './operations/academics/setup.routes.js';
import { staffRoutes } from './operations/people/staff.routes.js';
import { classRoutes } from './operations/people/classes.routes.js';
import { studentRoutes } from './operations/people/students.routes.js';
import { importRoutes } from './operations/people/import.routes.js';
import { invitationRoutes } from './operations/people/invitations.routes.js';
import { attendanceRoutes } from './operations/attendance/routes.js';
import { dashboardRoutes } from './experience/dashboards/routes.js';
import { networkRoutes } from './intelligence/network/routes.js';
import { miscRoutes } from './core/platform/routes.js';
import { financeRoutes } from './operations/finance/routes.js';
import { slipRoutes } from './operations/finance/slips.js';
import { claimRoutes } from './operations/finance/claims.js';
import { assessmentRoutes } from './operations/assessments/routes.js';
import { timetableRoutes } from './operations/timetable/routes.js';
import { leaveRoutes } from './operations/people/leave.routes.js';
import { correctionRoutes } from './operations/attendance/corrections.routes.js';
import { messagingRoutes } from './core/messaging/routes.js';
import { billingRoutes } from './core/platform/billing.routes.js';
import { todayRoutes } from './experience/today/routes.js';
import { roleRoutes } from './core/authz/roles.routes.js';
import { campusRoutes } from './operations/campus/routes.js';
import { calendarRoutes } from './operations/calendar/routes.js';
import { reportRoutes } from './intelligence/reports/routes.js';
import { assistantRoutes } from './intelligence/assistant/routes.js';
import { portalRoutes } from './experience/portal/routes.js';
import { homeworkRoutes } from './operations/homework/routes.js';
import { paperRoutes } from './operations/papers/routes.js';
import { admissionRoutes } from './operations/admissions/routes.js';
import { securityRoutes } from './core/identity/security.routes.js';
import { profileRoutes } from './core/identity/profile.routes.js';
import { inboxRoutes } from './core/identity/inbox.js';
import { boardingRoutes } from './operations/boarding/routes.js';
import { inventoryRoutes } from './operations/inventory/routes.js';
import { payrollRoutes } from './operations/payroll/routes.js';
import { departmentRoutes } from './operations/departments/routes.js';
import { chatRoutes } from './experience/chat/routes.js';
import { peopleRoutes } from './experience/profiles/routes.js';
import { recognitionRoutes } from './operations/departments/recognition.js';
import { registrationRoutes } from './operations/registration/routes.js';
import { websiteRoutes } from './operations/website/routes.js';
import { EMBED_PATH, embedHeaders } from './operations/website/embed.js';
import { opportunityRoutes } from './operations/opportunities/routes.js';

export function createApp() {
  const app = new Hono<Env>();
  app.use(EMBED_PATH, embedHeaders); // before secureHeaders: lifts the framing ban for the public news box only
  app.use('*', secureHeaders());

  // CSRF defence for cookie auth: state-changing requests must be JSON from our own origin.
  app.use('/api/*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const ct = c.req.header('content-type') ?? '';
      if (!ct.includes('application/json')) return c.json({ error: 'Content-Type must be application/json' }, 415);
      const origin = c.req.header('origin');
      const allowed = [
        process.env.APP_URL || 'http://localhost:5180',
        `http://localhost:${process.env.API_PORT || 8787}`,
        // Vercel: the deployment's own URLs (production, branch and per-deployment).
        ...[process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_URL].filter(Boolean).map((h) => `https://${h}`),
      ];
      if (origin && !allowed.includes(origin)) return c.json({ error: 'Cross-origin request rejected' }, 403);
    }
    await next();
  });

  // Queued SMS and email go out after the handler's transaction commits, before the response.
  app.use('/api/*', sendAfterCommit);
  app.use('/api/*', loadAuth);
  app.get('/api/health', (c) => c.json({ ok: true }));
  app.route('/api/auth', authRoutes);
  app.route('/api/auth', securityRoutes);
  const routes = [websiteRoutes, departmentRoutes, recognitionRoutes, peopleRoutes, chatRoutes, profileRoutes, inboxRoutes, academicRoutes, setupRoutes, importRoutes, invitationRoutes, staffRoutes, classRoutes, studentRoutes, attendanceRoutes, correctionRoutes, leaveRoutes, timetableRoutes, assessmentRoutes, financeRoutes, slipRoutes, claimRoutes, messagingRoutes, billingRoutes, roleRoutes, campusRoutes, calendarRoutes, reportRoutes, assistantRoutes, portalRoutes, homeworkRoutes, paperRoutes, admissionRoutes, opportunityRoutes, boardingRoutes, inventoryRoutes, payrollRoutes, registrationRoutes, dashboardRoutes, todayRoutes, networkRoutes, miscRoutes];
  for (const r of routes) app.route('/api', r);

  app.notFound((c) => c.json({ error: 'Not found' }, 404));
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, fields: err.details }, err.status as any);
    if ((err as any)?.name === 'ZodError') return c.json({ error: 'Invalid request' }, 400);
    console.error(err);
    return c.json({ error: 'Something went wrong on our side. Please try again.' }, 500);
  });
  return app;
}
