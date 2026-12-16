import { Navigate, Outlet, Route, Routes, useLocation, Link } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { AppShell, PortalShell } from './components/AppShell';
import { Spinner, EmptyState, Button, Logo } from './components/ui';
import { Landing, Login, AcceptInvite, ClockPage } from './pages/public';
import { LegalPage } from './pages/legal';
import { lazy, Suspense } from 'react';

// Route-level code splitting: the landing page and sign-in load without the workspace.
const named = <M extends Record<string, any>, K extends keyof M>(load: () => Promise<M>, key: K) => lazy(() => load().then((m) => ({ default: m[key] })));
const PrincipalDashboard = lazy(() => import('./pages/dashboards/Principal'));
const others = () => import('./pages/dashboards/Others');
const ParentDashboard = named(others, 'ParentDashboard');
const StaffDashboard = named(others, 'StaffDashboard');
const StudentDashboard = named(others, 'StudentDashboard');
const TeacherDashboard = named(others, 'TeacherDashboard');
const setup = () => import('./pages/setup');
const SetupPage = named(setup, 'SetupPage');
const AcademicStructure = named(setup, 'AcademicStructure');
const people = () => import('./pages/people');
const StaffPage = named(people, 'StaffPage');
const ClassesPage = named(people, 'ClassesPage');
const ClassDetail = named(people, 'ClassDetail');
const StudentsPage = named(people, 'StudentsPage');
const StudentDetail = named(people, 'StudentDetail');
const attendance = () => import('./pages/attendance');
const AttendancePage = named(attendance, 'AttendancePage');
const SignUpPage = named(() => import('./pages/register'), 'Register');
const RegisterPage = named(attendance, 'RegisterPage');
const KioskPage = named(attendance, 'KioskPage');
const admin = () => import('./pages/admin');
const SettingsPage = named(admin, 'SettingsPage');
const AnnouncementsPage = named(admin, 'AnnouncementsPage');
const AuditPage = named(admin, 'AuditPage');
const PlatformPage = named(admin, 'PlatformPage');
const NetworkPage = named(() => import('./pages/network'), 'NetworkPage');
const StaffDetail = named(people, 'StaffDetail');
const finance = () => import('./pages/finance');
const FinancePage = named(finance, 'FinancePage');
const LearnerStatementPage = named(finance, 'LearnerStatementPage');
const assessments = () => import('./pages/assessments');
const AssessmentsPage = named(assessments, 'AssessmentsPage');
const AssessmentDetail = named(assessments, 'AssessmentDetail');
const ReportCardPage = named(assessments, 'ReportCardPage');
const timetable = () => import('./pages/timetable');
const TimetablePage = named(timetable, 'TimetablePage');
const CoverPage = named(timetable, 'CoverPage');
const LeavePage = named(timetable, 'LeavePage');
const CorrectionsPage = named(timetable, 'CorrectionsPage');
const MessagesPage = named(() => import('./pages/messages'), 'MessagesPage');
const BillingPage = named(() => import('./pages/billing'), 'BillingPage');
const RolesPage = named(() => import('./pages/roles'), 'RolesPage');
const campus = () => import('./pages/campus');
const TransportPage = named(campus, 'TransportPage');
const MealsPage = named(campus, 'MealsPage');
const GatePage = named(campus, 'GatePage');
const HealthPage = named(campus, 'HealthPage');
const LibraryPage = named(campus, 'LibraryPage');
const CalendarPage = named(() => import('./pages/calendar'), 'CalendarPage');
const MyProfilePage = named(() => import('./pages/calendar'), 'MyProfilePage');
const ReportsPage = named(() => import('./pages/reports'), 'ReportsPage');
const ReceiptsPage = named(() => import('./pages/receipts'), 'ReceiptsPage');
const DepartmentsPage = named(() => import('./pages/departments'), 'DepartmentsPage');
const DepartmentPage = named(() => import('./pages/departments'), 'DepartmentPage');
const SupportPage = named(() => import('./pages/support'), 'SupportPage');
const PlatformPostsPage = named(() => import('./pages/support'), 'PlatformPostsPage');
const publicSupport = () => import('./pages/public-support');
const SupportListPage = named(publicSupport, 'SupportListPage');
const SupportNeedPage = named(publicSupport, 'SupportNeedPage');
const SupportOfferPage = named(publicSupport, 'SupportOfferPage');
const OfferSuggestPage = named(publicSupport, 'OfferSuggestPage');
const publicJobs = () => import('./pages/public-jobs');
const JobsListPage = named(publicJobs, 'JobsListPage');
const JobPage = named(publicJobs, 'JobPage');
const JobStatusPage = named(publicJobs, 'JobStatusPage');
const RecognitionPage = named(() => import('./pages/recognition'), 'RecognitionPage');
const ChatPage = named(() => import('./pages/chat'), 'ChatPage');
const ColleaguesPage = named(() => import('./pages/colleagues'), 'ColleaguesPage');
const PersonPage = named(() => import('./pages/colleagues'), 'PersonPage');
const today = () => import('./pages/today');
const TodayPage = named(today, 'TodayPage');
const OverviewPage = named(today, 'OverviewPage');
const NotesPage = named(today, 'NotesPage');
const homework = () => import('./pages/homework');
const HomeworkPage = named(homework, 'HomeworkPage');
const HomeworkDetail = named(homework, 'HomeworkDetail');
const ExamsPage = named(homework, 'ExamsPage');
const papers = () => import('./pages/papers');
const PapersPage = named(papers, 'PapersPage');
const PaperPage = named(papers, 'PaperPage');
const admissions = () => import('./pages/admissions');
const AdmissionsPage = named(admissions, 'AdmissionsPage');
const ApplyPage = named(() => import('./components/admissions/Apply'), 'ApplyPage');
const SchoolSitePage = named(() => import('./components/website/SchoolPage'), 'SchoolSitePage');
const WebsiteSettingsPage = named(() => import('./pages/website'), 'WebsiteSettingsPage');
const ApplyStatusPage = named(() => import('./components/admissions/ApplyStatus'), 'ApplyStatusPage');
const security = () => import('./pages/security');
const ForgotPasswordPage = named(security, 'ForgotPasswordPage');
const ResetPasswordPage = named(security, 'ResetPasswordPage');
const BoardingPage = named(() => import('./pages/boarding'), 'BoardingPage');
const InventoryPage = named(() => import('./pages/inventory'), 'InventoryPage');
const PayrollPage = named(() => import('./pages/payroll'), 'PayrollPage');
const registration = () => import('./pages/registration');
const RegistrationPage = named(registration, 'RegistrationPage');
const MyUnitsPage = named(registration, 'MyUnitsPage');
const TranscriptPage = named(registration, 'TranscriptPage');

function RequireAuth() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="mx-auto max-w-6xl p-6"><Spinner /></div>;
  if (!me?.user) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <Outlet />;
}

function RequirePerm({ perms }: { perms: string[] }) {
  const { can } = useAuth();
  if (!can(...perms)) return <EmptyState title="You don’t have access to this page" description="Ask your school administrator if you need it." action={<Link to="/app"><Button variant="secondary">Back to dashboard</Button></Link>} />;
  return <Outlet />;
}

/** Parents and learners get the mobile-first portal; everyone else gets the workspace. */
function TenantArea() {
  const { me } = useAuth();
  const loc = useLocation();
  if (!me?.institution) {
    if (me?.user?.isPlatformAdmin) return <Navigate to="/platform" replace />;
    return <div className="p-6"><EmptyState title="Your account isn’t linked to an active institution" description="If your school was suspended or your access was removed, contact the school office." /></div>;
  }
  const d = me.activeRole?.dashboard; // a staff role whenever the person holds one
  // Portal users see their dashboard at /app and portal-safe pages (e.g. report cards) below it.
  const atHome = loc.pathname.replace(/\/$/, '') === '/app';
  if (d === 'parent') return <PortalShell>{atHome ? <ParentDashboard /> : <Outlet />}</PortalShell>;
  if (d === 'student') return <PortalShell>{atHome ? <StudentDashboard /> : <Outlet />}</PortalShell>;
  return <AppShell />;
}

function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-navy p-6 text-center text-white">
      <Logo dark />
      <p className="heading-2 hero-text">404</p>
      <p className="body-3 max-w-sm text-navy-400">This page isn’t part of Owlbrain. It may have moved, or the link may be mistyped.</p>
      <Link to="/"><Button variant="light">Back to Owlbrain</Button></Link>
    </div>
  );
}

export default function App() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-6xl p-6"><Spinner /></div>}>
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<SignUpPage />} />
      <Route path="/invite/:token" element={<AcceptInvite />} />
      <Route path="/clock" element={<ClockPage />} />
      <Route path="/legal/:doc" element={<LegalPage />} />
      <Route path="/school/:slug" element={<SchoolSitePage />} />
      <Route path="/apply/:slug" element={<ApplyPage />} />
      <Route path="/apply/:slug/status" element={<ApplyStatusPage />} />
      <Route path="/support" element={<SupportListPage />} />
      <Route path="/support/give" element={<OfferSuggestPage />} />
      <Route path="/support/offers/:id" element={<SupportOfferPage />} />
      <Route path="/support/:id" element={<SupportNeedPage />} />
      <Route path="/jobs" element={<JobsListPage />} />
      <Route path="/jobs/status" element={<JobStatusPage />} />
      <Route path="/jobs/:id" element={<JobPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
      <Route element={<RequireAuth />}>
        <Route path="/platform" element={<PlatformPage />} />
        <Route path="/platform/posts" element={<PlatformPostsPage />} />
        <Route path="/app/attendance/kiosk" element={<KioskPage />} />
        <Route path="/app" element={<TenantArea />}>
          <Route index element={<TodayPage />} />
          <Route path="overview" element={<OverviewPage />} />
          <Route element={<RequirePerm perms={['attendance.clock', 'finance.view', 'finance.manage']} />}>
            <Route path="receipts" element={<ReceiptsPage />} />
          </Route>
          <Route element={<RequirePerm perms={['attendance.clock', 'staff.view']} />}>
            <Route path="departments" element={<DepartmentsPage />} />
            <Route path="departments/:id" element={<DepartmentPage />} />
            <Route path="recognition" element={<RecognitionPage />} />
            <Route path="chat" element={<ChatPage />} />
            <Route path="people" element={<ColleaguesPage />} />
            <Route path="people/:userId" element={<PersonPage />} />
          </Route>
          {/* Managers run it; other staff only see the open jobs (the API decides too). */}
          <Route element={<RequirePerm perms={['institution.manage', 'students.manage', 'finance.manage', 'staff.manage', 'attendance.clock', 'staff.view']} />}>
            <Route path="support" element={<SupportPage />} />
          </Route>
          <Route element={<RequirePerm perms={['children.view']} />}>
            <Route path="children" element={<ParentDashboard />} />
          </Route>
          <Route element={<RequirePerm perms={['attendance.record', 'attendance.record.any', 'students.view.assigned']} />}>
            <Route path="notes" element={<NotesPage />} />
          </Route>
          <Route path="setup" element={<SetupPage />} />
          <Route element={<RequirePerm perms={['academics.manage']} />}>
            <Route path="setup/academics" element={<AcademicStructure />} />
          </Route>
          <Route element={<RequirePerm perms={['attendance.view', 'attendance.record', 'attendance.record.any']} />}>
            <Route path="attendance" element={<AttendancePage />} />
            <Route path="attendance/register/:classId" element={<RegisterPage />} />
          </Route>
          <Route element={<RequirePerm perms={['students.view', 'students.view.assigned', 'students.manage']} />}>
            <Route path="students" element={<StudentsPage />} />
            <Route path="students/:id" element={<StudentDetail />} />
          </Route>
          <Route element={<RequirePerm perms={['staff.view', 'staff.manage']} />}>
            <Route path="staff" element={<StaffPage />} />
            <Route path="staff/:id" element={<StaffDetail />} />
          </Route>
          <Route element={<RequirePerm perms={['finance.view', 'finance.collect']} />}>
            <Route path="finance" element={<FinancePage />} />
            <Route path="finance/learners/:id" element={<LearnerStatementPage />} />
          </Route>
          <Route element={<RequirePerm perms={['assessments.record', 'assessments.manage', 'reports.view']} />}>
            <Route path="assessments" element={<AssessmentsPage />} />
            <Route path="assessments/:id" element={<AssessmentDetail />} />
          </Route>
          <Route element={<RequirePerm perms={['assessments.record', 'assessments.manage', 'reports.view', 'children.view', 'self.view']} />}>
            <Route path="report-cards/:studentId" element={<ReportCardPage />} />
          </Route>
          <Route element={<RequirePerm perms={['timetable.view', 'timetable.manage']} />}>
            <Route path="timetable" element={<TimetablePage />} />
            <Route path="timetable/cover" element={<CoverPage />} />
          </Route>
          <Route element={<RequirePerm perms={['leave.request', 'leave.manage']} />}>
            <Route path="leave" element={<LeavePage />} />
          </Route>
          <Route element={<RequirePerm perms={['attendance.record', 'attendance.record.any']} />}>
            <Route path="attendance/corrections" element={<CorrectionsPage />} />
          </Route>
          <Route element={<RequirePerm perms={['messages.view', 'messages.send']} />}>
            <Route path="messages" element={<MessagesPage />} />
          </Route>
          <Route element={<RequirePerm perms={['subscription.view', 'billing.manage']} />}>
            <Route path="billing" element={<BillingPage />} />
          </Route>
          <Route element={<RequirePerm perms={['roles.manage']} />}>
            <Route path="roles" element={<RolesPage />} />
          </Route>
          <Route path="profile" element={<MyProfilePage />} />
          <Route element={<RequirePerm perms={['homework.manage', 'children.view', 'self.view', 'students.view']} />}>
            <Route path="homework" element={<HomeworkPage />} />
            <Route path="homework/:id" element={<HomeworkDetail />} />
          </Route>
          <Route element={<RequirePerm perms={['exams.manage', 'timetable.view', 'children.view', 'self.view']} />}>
            <Route path="exams" element={<ExamsPage />} />
          </Route>
          <Route element={<RequirePerm perms={['assessments.record', 'assessments.manage', 'exams.manage']} />}>
            <Route path="papers" element={<PapersPage />} />
            <Route path="papers/:id" element={<PaperPage />} />
          </Route>
          <Route element={<RequirePerm perms={['admissions.manage']} />}>
            <Route path="admissions" element={<AdmissionsPage />} />
          </Route>
          {/* House parents reach boarding through their duty; the API limits them to their own house. */}
          <Route element={<RequirePerm perms={['boarding.manage', 'attendance.clock', 'gate.operate']} />}>
            <Route path="boarding" element={<BoardingPage />} />
          </Route>
          {/* Any staff member can ask the store for supplies; managers get the full page. */}
          <Route element={<RequirePerm perms={['inventory.manage', 'attendance.clock']} />}>
            <Route path="inventory" element={<InventoryPage />} />
          </Route>
          <Route element={<RequirePerm perms={['payroll.manage', 'attendance.clock']} />}>
            <Route path="payroll" element={<PayrollPage />} />
          </Route>
          <Route element={<RequirePerm perms={['registration.manage']} />}>
            <Route path="registration" element={<RegistrationPage />} />
          </Route>
          <Route element={<RequirePerm perms={['self.view', 'children.view', 'registration.manage', 'reports.view']} />}>
            <Route path="my-units" element={<MyUnitsPage />} />
            <Route path="transcripts/:studentId" element={<TranscriptPage />} />
          </Route>
          <Route element={<RequirePerm perms={['calendar.view', 'calendar.manage']} />}>
            <Route path="calendar" element={<CalendarPage />} />
          </Route>
          <Route element={<RequirePerm perms={['reports.analytics']} />}>
            <Route path="reports" element={<ReportsPage />} />
          </Route>
          <Route element={<RequirePerm perms={['transport.view', 'transport.manage', 'transport.operate']} />}>
            <Route path="transport" element={<TransportPage />} />
          </Route>
          <Route element={<RequirePerm perms={['meals.view', 'meals.manage']} />}>
            <Route path="meals" element={<MealsPage />} />
          </Route>
          <Route element={<RequirePerm perms={['gate.operate']} />}>
            <Route path="gate" element={<GatePage />} />
          </Route>
          <Route element={<RequirePerm perms={['health.manage']} />}>
            <Route path="health" element={<HealthPage />} />
          </Route>
          <Route element={<RequirePerm perms={['library.manage']} />}>
            <Route path="library" element={<LibraryPage />} />
          </Route>
          <Route element={<RequirePerm perms={['classes.view', 'classes.manage']} />}>
            <Route path="classes" element={<ClassesPage />} />
            <Route path="classes/:id" element={<ClassDetail />} />
          </Route>
          <Route path="announcements" element={<AnnouncementsPage />} />
          <Route element={<RequirePerm perms={['network.view']} />}>
            <Route path="network" element={<NetworkPage />} />
          </Route>
          <Route element={<RequirePerm perms={['institution.manage', 'attendance.policy.manage']} />}>
            <Route path="settings" element={<SettingsPage />} />
            <Route path="settings/attendance" element={<SettingsPage section="attendance" />} />
          </Route>
          <Route element={<RequirePerm perms={['institution.manage']} />}>
            <Route path="settings/website" element={<WebsiteSettingsPage />} />
          </Route>
          <Route element={<RequirePerm perms={['audit.view']} />}>
            <Route path="audit" element={<AuditPage />} />
          </Route>
          <Route path="*" element={<EmptyState title="Page not found" action={<Link to="/app"><Button variant="secondary">Back to dashboard</Button></Link>} />} />
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
    </Suspense>
  );
}
