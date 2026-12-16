import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { useAuth } from '../../lib/auth';
import { Button, Logo, Reveal } from '../ui';
import {
  ArrowRight, CheckCircle2, ChevronDown, Menu, X, ShieldCheck, Lock, Users, Sparkles, GraduationCap, QrCode,
  CalendarCheck2, Network, Brain, ScrollText, Smartphone, LayoutDashboard,
} from '../icons';
import { Bus, Meals, SickBay, Student, Calculator, Badge, Exam, Lesson, Calendar, Fingerprint, Database, Chat } from './icons';
import { HeroScene } from './HeroScene';
import { Laptop, Phone, Tilt } from './Devices';
import {
  ASSISTANT_EXCHANGES, AssistantChatMock, CommandCenterMock, DriverTripMock, InstitutionMock, MpesaMock, ParentPhoneMock,
  RoleScreen, StepCard, TeacherDayMock, type Institution,
} from './Mocks';
import './landing.css';

// ───── Shared bits
function Eyebrow({ n, children, dark }: { n?: string; children: ReactNode; dark?: boolean }) {
  return (
    <p className={clsx('eyebrow flex items-center gap-3', dark ? 'text-sky' : 'text-brand')}>
      {n && <span className={clsx('tabular-nums', dark ? 'text-navy-400' : 'text-ink-faint')}>{n}</span>}
      {n && <span className={clsx('h-px w-6', dark ? 'bg-white/20' : 'bg-surface-line')} aria-hidden />}
      {children}
    </p>
  );
}

function SectionHead({ n, eyebrow, title, intro, dark, center }: { n?: string; eyebrow: string; title: ReactNode; intro?: ReactNode; dark?: boolean; center?: boolean }) {
  return (
    <Reveal className={clsx('max-w-2xl', center && 'mx-auto text-center [&_.eyebrow]:justify-center')}>
      <Eyebrow n={n} dark={dark}>{eyebrow}</Eyebrow>
      <h2 className={clsx('heading-4 sm:heading-3 mt-4', dark && 'hero-text')}>{title}</h2>
      {intro && <p className={clsx('body-3 mt-4', dark ? 'text-navy-400' : 'text-ink-soft')}>{intro}</p>}
    </Reveal>
  );
}

function useCtas() {
  const { me } = useAuth();
  const signedIn = !!me?.user;
  return {
    signedIn,
    primary: signedIn ? { to: '/app', label: 'Open Owlbrain' } : { to: '/login', label: 'Explore the live demo' },
    secondary: { to: '/register', label: 'Register your school' },
  };
}

// ───── Nav
const NAV_LINKS = [
  { href: '#institutions', label: 'Institutions' },
  { href: '#how', label: 'How it works' },
  { href: '#roles', label: 'Roles' },
  { href: '#assistant', label: 'Assistant' },
  { href: '#faq', label: 'FAQ' },
];

function SiteNav() {
  const { signedIn, primary } = useCtas();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => void (document.body.style.overflow = '');
  }, [open]);
  return (
    <>
      <div className="fixed inset-x-0 top-3 z-40 flex justify-center px-3 sm:top-4 sm:px-4">
        <nav aria-label="Site" className="flex w-full max-w-5xl items-center gap-2 rounded-2xl bg-navy/80 p-2 pl-4 shadow-pop ring-1 ring-white/10 backdrop-blur-xl">
          <Link to="/" aria-label="Owlbrain home" className="rounded-xl">
            <Logo dark />
          </Link>
          <ul className="ml-6 hidden flex-1 items-center gap-1 lg:flex">
            {NAV_LINKS.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="body-5 rounded-xl px-3 py-2 text-navy-400 transition duration-300 ease-out hover:bg-white/5 hover:text-white">{l.label}</a>
              </li>
            ))}
          </ul>
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            {!signedIn && <Link to="/login" className="body-4 hidden rounded-xl px-3 py-2 text-white/80 transition duration-300 ease-out hover:text-white sm:block">Sign in</Link>}
            <Link to={signedIn ? '/app' : '/register'} className="hidden sm:block">
              <Button size="sm" className="h-9">{signedIn ? 'Open Owlbrain' : 'Get started'}</Button>
            </Link>
            <button onClick={() => setOpen((o) => !o)} className="relative h-10 w-10 rounded-xl text-white lg:hidden" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open}>
              <Menu className={clsx('absolute inset-2 h-6 w-6 transition duration-500 ease-out', open ? 'rotate-90 scale-50 opacity-0' : 'opacity-100')} />
              <X className={clsx('absolute inset-2 h-6 w-6 transition duration-500 ease-out', open ? 'opacity-100' : '-rotate-90 scale-50 opacity-0')} />
            </button>
          </div>
        </nav>
      </div>
      {open && (
        <div className="fixed inset-0 z-30 flex animate-fade flex-col bg-navy/95 px-6 pb-10 pt-28 backdrop-blur-2xl lg:hidden">
          <ul className="space-y-2">
            {NAV_LINKS.map((l, i) => (
              <li key={l.href} className="animate-rise" style={{ animationDelay: `${Math.min(i * 60, 400)}ms` }}>
                <a href={l.href} onClick={() => setOpen(false)} className="heading-5 block py-2 text-white">{l.label}</a>
              </li>
            ))}
          </ul>
          <div className="mt-auto grid animate-rise gap-2" style={{ animationDelay: '300ms' }}>
            <Link to={primary.to}><Button size="lg" className="w-full">{primary.label}</Button></Link>
            {!signedIn && <Link to="/register"><Button size="lg" variant="light" className="w-full">Register your school</Button></Link>}
            {!signedIn && <Link to="/login" className="body-4 py-2 text-center text-white/80">Sign in</Link>}
          </div>
        </div>
      )}
    </>
  );
}

// ───── Hero
function Hero() {
  const { primary, secondary, signedIn } = useCtas();
  return (
    <section className="p-2 sm:p-3">
      <div className="overflow-hidden rounded-3xl bg-navy px-4 pb-8 pt-28 sm:px-10 sm:pt-36 lg:px-16">
        <div className="mx-auto grid max-w-6xl items-center gap-10 lg:grid-cols-[1fr_1.05fr] lg:gap-8">
          <div>
            <p className="caption-3 inline-flex animate-rise items-center gap-2 rounded-full px-3 py-1 uppercase tracking-wider text-sky ring-1 ring-white/15">
              <span className="relative flex h-2 w-2">
                <span className="lp-ping absolute inset-0 rounded-full bg-growth" />
                <span className="relative h-2 w-2 rounded-full bg-growth" />
              </span>
              Built in Kenya for every kind of institution
            </p>
            <h1 className="heading-3 sm:heading-2 xl:heading-1 hero-text mt-6 max-w-[620px] animate-rise" style={{ animationDelay: '80ms' }}>
              See your whole school clearly,
              <br className="hidden sm:block" /> every single morning.
            </h1>
            <p className="body-3 mt-6 max-w-[560px] animate-rise text-navy-400 sm:text-lg" style={{ animationDelay: '160ms' }}>
              Registers, fees, assessments, timetables and campus life in one calm system. Owlbrain reads it all as it happens and tells you what needs you today, with the evidence and the person who should act.
            </p>
            <div className="mt-8 flex animate-rise flex-col gap-3 min-[420px]:flex-row min-[420px]:flex-wrap min-[420px]:items-center" style={{ animationDelay: '240ms' }}>
              <Link to={primary.to}><Button size="lg" className="w-full min-[420px]:w-auto">{primary.label} <ArrowRight className="h-5 w-5" /></Button></Link>
              {!signedIn && (
                <Link to={secondary.to} className="body-4 rounded-xl px-2 py-2 text-center text-white underline decoration-white/30 underline-offset-4 transition duration-300 ease-out hover:decoration-white">
                  {secondary.label}
                </Link>
              )}
            </div>
            <ul className="caption-4 mt-6 flex animate-rise flex-wrap gap-x-5 gap-y-2 text-navy-400" style={{ animationDelay: '320ms' }}>
              {['No sign up needed to look around', 'CBE and 8-4-4 ready', 'Kenya Data Protection Act aware'].map((t) => (
                <li key={t} className="flex items-center gap-2"><CheckCircle2 weight="fill" className="h-4 w-4 text-growth" /> {t}</li>
              ))}
            </ul>
          </div>
          <div className="animate-rise" style={{ animationDelay: '200ms' }}>
            <HeroScene />
            <p className="caption-5 text-center text-navy-400">Illustrated with the Mwangaza demo school.</p>
          </div>
        </div>
        <div className="mx-auto mt-12 max-w-6xl border-t border-white/10 pt-6">
          <ul className="lp-noscroll flex items-center gap-x-6 gap-y-2 overflow-x-auto whitespace-nowrap sm:flex-wrap sm:justify-center" aria-label="Institution types">
            <li className="eyebrow text-navy-400">One system for</li>
            {['Primary', 'Comprehensive', 'CBE senior school', '8-4-4 secondary', 'TVET', 'University'].map((t) => (
              <li key={t} className="body-5 flex items-center gap-2 text-white/80"><span className="h-1 w-1 rounded-full bg-sky" aria-hidden />{t}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

// ───── Institutions
const INSTITUTIONS: Institution[] = [
  {
    key: 'primary', label: 'Primary', name: 'Mwangaza Primary · Kiambu', period: 'Term 2 · Week 6', people: '412 learners',
    vocab: { people: 'Learners', staff: 'Teachers', calendar: 'Terms', group: 'class' },
    groups: [{ g: 'Grade 1 Red', v: 96 }, { g: 'Grade 3 Blue', v: 93 }, { g: 'Grade 5 East', v: 82 }, { g: 'Grade 6 East', v: 91 }],
    extras: [{ t: 'CBE report cards', d: 'EE, ME, AE and BE per learning area' }, { t: 'KNEC SBA export', d: 'School based assessment scores, ready to upload' }],
  },
  {
    key: 'high', label: 'High school', name: 'Elimu Bora Senior School · Nakuru', period: 'Term 2 · Week 6', people: '1,180 students',
    vocab: { people: 'Students', staff: 'Teachers', calendar: 'Terms', group: 'stream' },
    groups: [{ g: 'Grade 10 STEM', v: 94 }, { g: 'Grade 10 Social Sciences', v: 90 }, { g: 'Form 3 West', v: 88 }, { g: 'Form 4 East', v: 83 }],
    extras: [{ t: 'CBE pathways and 8-4-4 together', d: 'Grade 10 pathways while Forms 3 and 4 finish' }, { t: 'Boarding and campus', d: 'Meals, sick bay and gate logs in one place' }],
  },
  {
    key: 'university', label: 'University', name: 'Lakeside University College · Kisumu', period: 'Semester 1 · Week 9', people: '6,240 students',
    vocab: { people: 'Students', staff: 'Lecturers', calendar: 'Semesters', group: 'unit' },
    groups: [{ g: 'BCom 2.1 · Financial Accounting', v: 88 }, { g: 'BSc Computer Science 3.2', v: 91 }, { g: 'BEd Arts 1.1', v: 79 }, { g: 'LLB 4.1 · Evidence', v: 93 }],
    extras: [{ t: 'Lecture attendance by unit', d: 'Lecturers mark in class, students see their own' }, { t: 'Fees by semester', d: 'Invoices and M-Pesa per student account' }],
  },
  {
    key: 'tvet', label: 'TVET', name: 'Mwangaza Technical College · Machakos', period: 'Term 2 · Week 4', people: '1,960 trainees',
    vocab: { people: 'Trainees', staff: 'Trainers', calendar: 'Terms', group: 'course' },
    groups: [{ g: 'Electrical Installation · Level 5', v: 92 }, { g: 'Fashion Design · Level 4', v: 89 }, { g: 'Motor Vehicle Mechanics · Level 6', v: 84 }, { g: 'ICT Technician · Level 5', v: 95 }],
    extras: [{ t: 'Competency based assessment', d: 'Units of competency with evidence' }, { t: 'Theory and practicals', d: 'Workshop sessions on the same timetable' }],
  },
];

function Institutions() {
  const [active, setActive] = useState(0);
  const inst = INSTITUTIONS[active];
  return (
    <section id="institutions" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-20 sm:px-6 sm:py-28">
      <div className="grid items-center gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:gap-16">
        <div>
          <SectionHead
            n="01"
            eyebrow="Every kind of institution"
            title="One system that speaks your institution’s language"
            intro="Pick your type when you register and Owlbrain sets up the right levels, calendar and words. Learners or trainees, teachers or lecturers, terms or semesters. You can change any of it later."
          />
          <div role="tablist" aria-label="Institution type" className="mt-8 inline-flex max-w-full flex-wrap gap-1 rounded-2xl bg-white p-1 shadow-card ring-1 ring-surface-line">
            {INSTITUTIONS.map((i, n) => (
              <button
                key={i.key}
                role="tab"
                aria-selected={n === active}
                aria-controls="inst-panel"
                onClick={() => setActive(n)}
                className={clsx('body-5 rounded-xl px-3 py-2 transition duration-300 ease-out sm:px-4', n === active ? 'bg-navy text-white' : 'text-ink-soft hover:bg-surface-sunken hover:text-ink')}
              >
                {i.label}
              </button>
            ))}
          </div>
          <dl className="mt-6 grid max-w-md grid-cols-3 gap-2">
            {[
              ['People', inst.vocab.people],
              ['Teaching staff', inst.vocab.staff],
              ['Calendar', inst.vocab.calendar],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl border border-surface-line bg-white px-3 py-2">
                <dt className="caption-5 text-ink-faint">{k}</dt>
                <dd key={v} className="body-4 lp-swap truncate">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
        <Reveal>
          <Tilt>
            <div id="inst-panel" role="tabpanel" aria-label={`${inst.label} preview`}>
              <Laptop url={`Owlbrain · ${inst.name.split(' · ')[0]}`}>
                <InstitutionMock inst={inst} />
              </Laptop>
            </div>
          </Tilt>
        </Reveal>
      </div>
    </section>
  );
}

// ───── How it works
const STEPS = [
  { n: '01', t: 'Register your school', d: 'Tell us your name, type and county. Your principal or owner becomes the first administrator. No card needed for the trial.' },
  { n: '02', t: 'Start from a preset', d: 'Owlbrain proposes levels, CBE learning areas, terms and fee items for your type of institution. Edit anything, import your learners.' },
  { n: '03', t: 'Invite staff and parents', d: 'Teachers, bursar, drivers, cooks and nurses get invite links with exactly the access their role needs. Parents give consent on their phones.' },
  { n: '04', t: 'Run the day', d: 'Registers on phones, QR clock in at the gate, M-Pesa fees and report cards. Each morning, insights tell you what needs attention.' },
] as const;

function HowItWorks() {
  return (
    <section id="how" className="scroll-mt-24 border-y border-surface-line bg-white">
      <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 sm:py-28">
        <SectionHead n="02" eyebrow="How it works" title="From sign up to your first school day in an afternoon" />
        <ol className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.n} className="list-none">
              <Reveal delay={i * 90} className="flex h-full flex-col rounded-card border border-surface-line bg-surface-sunken p-2">
                <div className="px-3 pb-4 pt-3">
                  <span className="heading-5 tabular-nums text-brand">{s.n}</span>
                  <h3 className="title-2 mt-3 font-semibold">{s.t}</h3>
                  <p className="body-6 mt-2 text-ink-soft">{s.d}</p>
                </div>
                <div className="mt-auto rounded-xl bg-surface-line/50 p-3" aria-hidden>
                  <StepCard step={(i + 1) as 1 | 2 | 3 | 4} />
                </div>
              </Reveal>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// ───── Roles
type Role = { key: string; label: string; icon: ReactNode; line: string; screen: ReactNode; device: 'laptop' | 'phone' | 'phone-dark' };
const ROLES: Role[] = [
  { key: 'principal', label: 'Principal', icon: <LayoutDashboard />, device: 'laptop', line: 'A command center that answers one question: what needs me today? Attendance, staff, fees and insights, each with an owner.', screen: <CommandCenterMock /> },
  { key: 'teacher', label: 'Teacher', icon: <Lesson />, device: 'laptop', line: 'Today’s lessons, one tap registers with P, L, A and E, cover duties and rubric marks. Try marking the register.', screen: <TeacherDayMock /> },
  {
    key: 'bursar', label: 'Bursar', icon: <Calculator />, device: 'phone', line: 'Invoices, M-Pesa payments matched to the right learner, receipts and expenses, without a spreadsheet.',
    screen: (
      <RoleScreen
        title="Fees · Term 2"
        subtitle="Mwangaza Comprehensive"
        items={[
          { t: 'KES 4.1M collected', d: '62% of what is expected', tag: 'On track', tone: 'ok' },
          { t: 'M-Pesa today', d: '23 payments matched', tag: 'Matched', tone: 'brand' },
          { t: 'Unmatched payment', d: 'KES 3,000 · no admission number', tag: 'Review', tone: 'warn' },
          { t: 'Food supplies', d: 'Expense · KES 46,800', tag: 'Approve' },
        ]}
        cta="Prepare fee reminders"
      />
    ),
  },
  { key: 'parent', label: 'Parent', icon: <Users />, device: 'phone', line: 'One card per child: in school or not, fee balance with M-Pesa, and the latest report card. No app store needed.', screen: <ParentPhoneMock /> },
  {
    key: 'learner', label: 'Learner', icon: <Student />, device: 'phone', line: 'Friendly and encouraging, never punitive. Larger cards for younger learners.',
    screen: (
      <RoleScreen
        title="Hi Amani"
        subtitle="Grade 6 East · Tuesday"
        items={[
          { t: 'Mathematics · fractions', d: 'Period 1 · Mr Otieno', tag: 'Now', tone: 'brand' },
          { t: 'Homework: parts of a plant', d: 'Science & Technology · due Thursday', tag: 'Due', tone: 'warn' },
          { t: 'My attendance', d: '98% this term', tag: 'Great', tone: 'ok' },
          { t: 'Library book', d: 'Return by Friday', tag: 'Library' },
        ]}
      />
    ),
  },
  { key: 'driver', label: 'Bus driver', icon: <Bus />, device: 'phone-dark', line: 'A pre trip checklist, who boarded at each stop and one tap to tell parents the bus has arrived.', screen: <DriverTripMock /> },
  {
    key: 'cook', label: 'Cook', icon: <Meals />, device: 'phone', line: 'How many meals to prepare from today’s registers, special diets flagged, and stock that is running low.',
    screen: (
      <RoleScreen
        title="Kitchen · Tuesday lunch"
        subtitle="From this morning’s registers"
        items={[
          { t: 'Meals to prepare', d: '371 learners and 28 staff', tag: '399', tone: 'brand' },
          { t: 'Special diets', d: '6 no beef · 2 nut allergies', tag: 'Check', tone: 'warn' },
          { t: 'Rice', d: '2 bags left', tag: 'Low', tone: 'warn' },
          { t: 'Menu', d: 'Githeri, cabbage and fruit' },
        ]}
        cta="Log meals served"
      />
    ),
  },
  {
    key: 'nurse', label: 'Nurse', icon: <SickBay />, device: 'phone', line: 'Sick bay visits, allergies and care plans in one record, with the guardian informed.',
    screen: (
      <RoleScreen
        title="Sick bay · today"
        subtitle="3 visits"
        items={[
          { t: 'Faith Akinyi · Grade 6 East', d: 'Headache · rested 30 minutes', tag: 'Parent told', tone: 'ok' },
          { t: 'Brian Kiprotich · Grade 8 East', d: 'Asthma care plan on file', tag: 'Watch', tone: 'warn' },
          { t: 'Allergies on record', d: '14 learners across the school' },
        ]}
        cta="Record a visit"
      />
    ),
  },
  {
    key: 'security', label: 'Security', icon: <Badge />, device: 'phone-dark', line: 'Visitors, learner pick ups by verified guardians and staff QR clock in, all logged at the gate.',
    screen: (
      <RoleScreen
        dark
        title="Main gate · morning"
        subtitle="Shift started 6:00 am"
        items={[
          { t: 'Visitors signed in', d: '3 today · 1 still on site', tag: 'On site', tone: 'brand' },
          { t: 'Pick up · Kevin Kiplagat', d: 'Collected by a verified guardian', tag: 'Verified', tone: 'ok' },
          { t: 'Staff clock in', d: 'Rotating QR · 13 of 15', tag: 'QR' },
        ]}
        cta="Sign in a visitor"
      />
    ),
  },
];

function Roles() {
  const [active, setActive] = useState(0);
  const role = ROLES[active];
  return (
    <section id="roles" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-20 sm:px-6 sm:py-28">
      <SectionHead
        n="03"
        eyebrow="Everyone sees what they need"
        title="One school, nine very different days"
        intro="Each person gets a screen built for their job, and sees only what their role allows. You decide the roles in the roles editor."
      />
      <div className="mt-10 grid gap-8 lg:grid-cols-[260px_1fr] lg:gap-12">
        <div role="tablist" aria-label="Roles" className="lp-noscroll -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
          {ROLES.map((r, n) => (
            <button
              key={r.key}
              role="tab"
              aria-selected={n === active}
              aria-controls="role-panel"
              onClick={() => setActive(n)}
              className={clsx(
                'body-5 flex shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left transition duration-300 ease-out [&>svg]:h-5 [&>svg]:w-5',
                n === active ? 'bg-navy text-white shadow-pop' : 'bg-white text-ink-soft ring-1 ring-surface-line hover:text-ink lg:bg-transparent lg:ring-0 lg:hover:bg-white',
              )}
            >
              {r.icon}
              {r.label}
            </button>
          ))}
        </div>
        <div id="role-panel" role="tabpanel" aria-label={role.label} className={clsx('grid min-w-0 content-center items-center gap-8 rounded-3xl bg-white p-4 ring-1 ring-surface-line sm:p-8 lg:min-h-[600px]', role.device !== 'laptop' && 'md:grid-cols-[1fr_auto]')}>
          <div key={role.key} className="lp-swap max-w-md">
            <p className="eyebrow text-brand">{role.label}</p>
            <p className="heading-6 mt-3">{role.line}</p>
            <Link to="/login" className="body-4 mt-6 inline-flex items-center gap-2 text-brand hover:underline">Open the demo as a {role.label.toLowerCase()} <ArrowRight className="h-4 w-4" /></Link>
          </div>
          <Tilt className="w-full min-w-0">
            <div key={role.key} className="lp-swap">
              {role.device === 'laptop' ? (
                <Laptop className="mx-auto w-full max-w-[640px]">{role.screen}</Laptop>
              ) : (
                <Phone className="mx-auto" dark={role.device === 'phone-dark'}>{role.screen}</Phone>
              )}
            </div>
          </Tilt>
        </div>
      </div>
      <p className="caption-5 mt-4 text-ink-faint">Campus roles for drivers, cooks, nurses, security and librarians are the newest part of Owlbrain.</p>
    </section>
  );
}

// ───── AI assistant
function Assistant() {
  const [active, setActive] = useState(0);
  return (
    <section id="assistant" className="scroll-mt-24 p-2 sm:p-3">
      <div className="overflow-hidden rounded-3xl bg-navy px-4 py-20 text-white sm:px-10 sm:py-28 lg:px-16">
        <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-2">
          <div>
            <SectionHead
              dark
              n="04"
              eyebrow="Owlbrain assistant"
              title="Ask your school a question. Get an answer you can check."
              intro="Type the way you would ask your deputy. The assistant answers from your school’s own records, shows where each answer came from, and only drafts actions for a person to approve."
            />
            <p className="caption-4 mt-8 text-navy-400">Try asking</p>
            <div className="mt-3 flex flex-col items-start gap-2">
              {ASSISTANT_EXCHANGES.map((e, n) => (
                <button
                  key={e.q}
                  onClick={() => setActive(n)}
                  aria-pressed={n === active}
                  className={clsx('body-5 flex items-center gap-2 rounded-xl px-3 py-2 text-left transition duration-300 ease-out', n === active ? 'bg-white text-navy' : 'bg-white/5 text-white/80 ring-1 ring-white/10 hover:bg-white/10')}
                >
                  <Chat className="h-4 w-4 shrink-0" /> {e.q}
                </button>
              ))}
            </div>
            <ul className="mt-8 grid gap-3 sm:grid-cols-2">
              {[
                { i: <Lock />, t: 'Reads only what you can see', d: 'A teacher’s question never reaches the fees ledger.' },
                { i: <CheckCircle2 />, t: 'Never acts on its own', d: 'SMS and reminders are drafts until a person approves.' },
              ].map((p) => (
                <li key={p.t} className="flex gap-3">
                  <span className="rounded-xl bg-white/10 p-2 text-sky [&>svg]:h-5 [&>svg]:w-5">{p.i}</span>
                  <span>
                    <span className="body-4 block">{p.t}</span>
                    <span className="caption-5 text-navy-400">{p.d}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <Reveal>
            <Tilt>
              <div className="rounded-3xl bg-white/5 p-2 ring-1 ring-white/10">
                <AssistantChatMock active={active} className="min-h-[460px] rounded-2xl bg-surface-sunken text-ink" />
              </div>
            </Tilt>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

// ───── Fees & M-Pesa
function Fees() {
  return (
    <section id="fees" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-20 sm:px-6 sm:py-28">
      <div className="grid items-center gap-12 lg:grid-cols-[1.1fr_1fr]">
        <Reveal className="order-2 flex justify-center gap-4 lg:order-1">
          <Tilt>
            <div className="flex items-end gap-4">
              <Phone className="hidden sm:block">
                <ParentPhoneMock />
              </Phone>
              <Phone className="sm:-translate-y-10">
                <MpesaMock />
              </Phone>
            </div>
          </Tilt>
        </Reveal>
        <div className="order-1 lg:order-2">
          <SectionHead
            n="05"
            eyebrow="Fees and M-Pesa"
            title="Fees that reconcile themselves"
            intro="Parents pay from the phone in their hand. The payment lands on the right learner’s account, a receipt goes out, and your bursar stops matching paybill statements by hand."
          />
          <ul className="mt-8 space-y-4">
            {[
              { t: 'Invoices per term or semester', d: 'Fee structures by level, with transport, lunch and boarding as optional items.' },
              { t: 'M-Pesa STK Push', d: 'The parent gets a prompt on their phone and enters their own PIN. Owlbrain never sees it.' },
              { t: 'Receipts and balances', d: 'Every payment is allocated and receipted, and the parent sees the new balance at once.' },
            ].map((f) => (
              <li key={f.t} className="flex gap-3">
                <CheckCircle2 weight="fill" className="mt-0.5 h-5 w-5 shrink-0 text-growth" />
                <span>
                  <span className="body-4 block">{f.t}</span>
                  <span className="body-6 text-ink-soft">{f.d}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="caption-5 mt-8 rounded-xl bg-sky-soft px-4 py-3 text-ink-soft">
            M-Pesa runs in simulation until you connect your own Safaricom Daraja keys. SMS works the same way: connect your SMS provider to send real messages.
          </p>
        </div>
      </div>
    </section>
  );
}

// ───── Difference grid
const FEATURES = [
  { i: <CalendarCheck2 />, t: 'Registers that keep up.', d: 'CBE registers on any phone with P, L, A and E. Drafts survive a dropped connection and never double count.' },
  { i: <QrCode />, t: 'Honest staff clock in.', d: 'A rotating QR code at the gate, so arrival times are real and nobody signs for a colleague.' },
  { i: <Exam />, t: 'Assessments and report cards.', d: 'CBE rubric levels per learning area, report cards parents can read, and KNEC SBA export.' },
  { i: <Calendar />, t: 'Timetables and cover.', d: 'Generate a clash free timetable. When leave is approved, Owlbrain suggests who is free to cover.' },
  { i: <Smartphone />, t: 'Parents in the loop.', d: 'A phone first parent portal and SMS for the families who need it, with consent recorded per purpose.' },
  { i: <Fingerprint />, t: 'Roles you control.', d: 'A roles editor decides exactly who sees learners, fees, health records and reports.' },
  { i: <Brain />, t: 'Insights with evidence.', d: 'Transparent rules flag chronic absence, late registers and overdue fees, each with an owner and a status.' },
  { i: <ScrollText />, t: 'Calendar and reports.', d: 'One school calendar and a reports centre for the numbers your board and county ask for.' },
  { i: <Network />, t: 'The Owlbrain Network.', d: 'Opt in to meet peer schools and compare anonymised figures with schools like yours.' },
];

function Difference() {
  return (
    <section className="border-y border-surface-line bg-white">
      <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 sm:py-28">
        <SectionHead n="06" eyebrow="The difference" title="Everything a school day touches, in one place" />
        <div className="mt-12 grid gap-x-10 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f, n) => (
            <Reveal key={f.t} delay={(n % 3) * 80}>
              <div className="flex items-center gap-3">
                <span className="rounded-xl bg-brand-soft p-2.5 text-brand [&>svg]:h-5 [&>svg]:w-5">{f.i}</span>
                <span className="caption-3 tabular-nums text-ink-faint">{String(n + 1).padStart(2, '0')}</span>
              </div>
              <p className="body-6 mt-4 text-ink-soft">
                <strong className="body-4 text-ink">{f.t}</strong> {f.d}
              </p>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

// ───── Trust
function Trust() {
  return (
    <section id="trust" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-20 sm:px-6 sm:py-28">
      <div className="grid gap-12 lg:grid-cols-[0.9fr_1.1fr]">
        <SectionHead
          n="07"
          eyebrow="Trust and privacy"
          title="Your learners’ data stays your school’s data"
          intro="Under the Kenya Data Protection Act, 2019, your school is the data controller. Owlbrain processes records on your instructions, and we never sell learner data."
        />
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            { i: <Database />, t: 'Kept per school', d: 'Every school is isolated in the database with row level security. One school can never read another’s records.' },
            { i: <ShieldCheck />, t: 'Consent per purpose', d: 'Guardians choose what they agree to: records, portal, SMS, photos. Every change is kept as history.' },
            { i: <ScrollText />, t: 'An audit trail', d: 'Sensitive actions are logged, and your principal can read the log at any time.' },
            { i: <Lock />, t: 'Network is opt in', d: 'Nothing leaves your school unless you turn sharing on, and then only anonymised totals.' },
          ].map((p, n) => (
            <Reveal key={p.t} delay={n * 80} className="h-full">
              <div className="card h-full p-5">
                <span className="inline-flex rounded-xl bg-growth-soft p-2.5 text-growth [&>svg]:h-5 [&>svg]:w-5">{p.i}</span>
                <h3 className="title-3 mt-4 font-semibold">{p.t}</h3>
                <p className="body-6 mt-1 text-ink-soft">{p.d}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

// ───── Stories
const STORIES = [
  { q: 'I used to find out about a learner’s absences at the end of term. Now the list is waiting for me before assembly, with the guardian’s number next to each name.', n: 'Wanjiku', r: 'Deputy principal', c: 'Kiambu County' },
  { q: 'Matching paybill statements took my Mondays. Payments now land on the right child, and parents stop calling to ask whether we received the money.', n: 'Otieno', r: 'Bursar', c: 'Kisumu County' },
  { q: 'I can see that my daughter got to school, what we still owe and how she is doing, all on my phone, in the evening, without visiting the office.', n: 'Amina', r: 'Parent', c: 'Mombasa County' },
];

function Stories() {
  return (
    <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-28">
      <SectionHead n="08" eyebrow="A day with Owlbrain" title="What it feels like from the inside" />
      <div className="mt-12 grid gap-4 lg:grid-cols-3">
        {STORIES.map((s, n) => (
          <Reveal key={s.n} delay={n * 90} className="h-full">
            <figure className="card flex h-full flex-col p-6">
              <blockquote className="body-3 flex-1 text-ink">“{s.q}”</blockquote>
              <figcaption className="mt-6 flex items-center gap-3 border-t border-surface-line pt-4">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-navy text-white caption-3">{s.n[0]}</span>
                <span>
                  <span className="body-4 block">{s.n}</span>
                  <span className="caption-5 text-ink-faint">{s.r} · {s.c}</span>
                </span>
              </figcaption>
            </figure>
          </Reveal>
        ))}
      </div>
      <p className="caption-5 mt-4 text-ink-faint">Illustrative stories based on the demo schools’ people and workflows, not endorsements from named customers.</p>
    </section>
  );
}

// ───── FAQ
const FAQS: { q: string; a: ReactNode }[] = [
  { q: 'Can I try it without signing up?', a: 'Yes. Open the live demo and choose a person, from the principal to a parent or the bus driver. No email or password is needed.' },
  { q: 'Which institutions is Owlbrain for?', a: 'Primary, comprehensive, CBE junior and senior schools, 8-4-4 secondary schools during the transition, Cambridge schools, TVET institutions, colleges and universities. You can tick more than one, for example primary, junior and senior together. What you choose sets the classes, subjects, words and dashboards.' },
  { q: 'Can parents pay fees with M-Pesa?', a: 'Yes, through M-Pesa STK Push with automatic allocation and receipts. It runs in simulation until your school connects its own Safaricom Daraja keys, so nothing pretends to be live before it is.' },
  { q: 'Is Owlbrain ready for CBE?', a: 'Levels from PP1 to Grade 12, CBE learning areas, rubric based assessments with EE, ME, AE and BE, report cards and KNEC SBA export are built in. 8-4-4 classes can run alongside while they finish.' },
  { q: 'Who can see our learners’ data?', a: 'Only people your school invites, and only what their role allows. Schools are isolated at the database level, and sensitive actions are written to an audit log your principal can read.' },
  { q: 'What does the assistant do with our data?', a: 'It answers questions from your own school’s records, limited to what the person asking may see. It shows its sources and drafts actions such as SMS for a person to approve; it never sends anything on its own.' },
  { q: 'Does it work on a poor connection?', a: 'Registers are built for phones on patchy networks. Marks are kept on the device and retried safely, so a dropped connection never creates duplicate or lost entries.' },
  { q: 'What does it cost?', a: 'Every school starts with a 30 day trial, no card needed. Plans are billed per term, and pricing is agreed during onboarding while we work with our first schools.' },
];

function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section id="faq" className="scroll-mt-24 border-t border-surface-line bg-white">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-20 sm:px-6 sm:py-28 lg:grid-cols-[0.8fr_1.2fr]">
        <SectionHead n="09" eyebrow="Questions" title="What school leaders ask us" intro={<>Something else? Explore the demo, or <Link to="/register" className="text-brand hover:underline">register your school</Link> and we will help you set up.</>} />
        <div className="divide-y divide-surface-line border-y border-surface-line">
          {FAQS.map((f, n) => (
            <div key={f.q}>
              <button
                onClick={() => setOpen(open === n ? null : n)}
                aria-expanded={open === n}
                aria-controls={`faq-${n}`}
                className="flex w-full items-center justify-between gap-4 py-5 text-left"
              >
                <span className="title-3 font-semibold">{f.q}</span>
                <ChevronDown className={clsx('h-5 w-5 shrink-0 text-ink-faint transition-transform duration-500 ease-out', open === n && 'rotate-180')} />
              </button>
              {open === n && <div id={`faq-${n}`} className="body-6 animate-fade pb-5 pr-8 text-ink-soft">{f.a}</div>}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ───── Closing CTA + footer
function ClosingCta() {
  const { primary, secondary, signedIn } = useCtas();
  return (
    <section className="p-2 sm:p-3">
      <Reveal className="relative overflow-hidden rounded-3xl bg-brand px-4 py-20 text-center text-white sm:px-10">
        <GraduationCap className="mx-auto h-10 w-10 text-white/70" aria-hidden />
        <h2 className="heading-4 sm:heading-3 mx-auto mt-6 max-w-[680px]">See your school running on Owlbrain in two minutes.</h2>
        <p className="body-3 mx-auto mt-4 max-w-xl text-white/80">Walk through a real school day as the principal, a teacher, a parent or the bus driver. When you are ready, register and start a 30 day trial.</p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 min-[420px]:flex-row">
          <Link to={primary.to}><Button size="lg" variant="light">{primary.label} <ArrowRight className="h-5 w-5" /></Button></Link>
          {!signedIn && (
            <Link to={secondary.to} className="body-4 rounded-xl px-3 py-2 text-white underline decoration-white/40 underline-offset-4 hover:decoration-white">{secondary.label}</Link>
          )}
        </div>
      </Reveal>
    </section>
  );
}

function Footer() {
  const cols = [
    { h: 'Product', l: [['#institutions', 'Institutions'], ['#how', 'How it works'], ['#roles', 'Roles'], ['#assistant', 'Assistant'], ['#fees', 'Fees and M-Pesa']] },
    { h: 'Get started', l: [['/login', 'Explore the live demo'], ['/register', 'Register your school'], ['/login', 'Sign in']] },
    { h: 'Community', l: [['/support', 'Support a learner'], ['/support/give', 'Give a scholarship'], ['/jobs', 'Jobs in schools']] },
    { h: 'Trust', l: [['#trust', 'Data protection'], ['/legal/privacy', 'Privacy'], ['/legal/terms', 'Terms']] },
  ];
  return (
    <footer className="mx-auto max-w-6xl px-4 pb-10 pt-16 sm:px-6">
      <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(4,1fr)]">
        <div>
          <Logo />
          <p className="body-6 mt-4 max-w-xs text-ink-soft">The intelligence behind better education. We help every school notice every learner, in time.</p>
          <p className="caption-5 mt-4 flex items-center gap-2 text-ink-faint"><Sparkles className="h-4 w-4" /> Built in Nairobi, Kenya</p>
        </div>
        {cols.map((c) => (
          <nav key={c.h} aria-label={c.h}>
            <p className="eyebrow text-ink-faint">{c.h}</p>
            <ul className="mt-4 space-y-3">
              {c.l.map(([href, label]) => (
                <li key={label}>
                  {href.startsWith('#') ? (
                    <a href={href} className="body-5 text-ink-soft transition duration-300 ease-out hover:text-ink">{label}</a>
                  ) : (
                    <Link to={href} className="body-5 text-ink-soft transition duration-300 ease-out hover:text-ink">{label}</Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="caption-5 mt-12 flex flex-col gap-2 border-t border-surface-line pt-6 text-ink-faint sm:flex-row sm:justify-between">
        <p>© {new Date().getFullYear()} Owlbrain. All rights reserved.</p>
        <p>Processing school data under the Kenya Data Protection Act, 2019.</p>
      </div>
    </footer>
  );
}

export function LandingPage() {
  return (
    <div className="min-h-screen overflow-x-clip bg-surface-sunken">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-white focus:px-4 focus:py-2">Skip to content</a>
      <SiteNav />
      <main id="main">
        <Hero />
        <Institutions />
        <HowItWorks />
        <Roles />
        <Assistant />
        <Fees />
        <Difference />
        <Trust />
        <Stories />
        <Faq />
        <div className="py-10">
          <ClosingCta />
        </div>
      </main>
      <Footer />
    </div>
  );
}
