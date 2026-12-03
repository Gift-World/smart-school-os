import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  CalendarCheck2, Sparkles, ShieldCheck, Building2, ArrowRight, CheckCircle2, QrCode, Smartphone, Network, Brain, WifiOff,
  Users, AlertTriangle, TrendUp, Lock, Menu, X, ChevronDown, GraduationCap, Handshake, BarChart, Bell,
} from '../components/icons';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Button, Field, Input, Select, Spinner, Logo, Reveal } from '../components/ui';
import { DemoPicker } from '../components/DemoSwitcher';
import { TYPE_LABEL, fmtTime } from '../lib/format';

function BrandLink({ dark }: { dark?: boolean }) {
  return (
    <Link to="/" aria-label="EduOS home" className="rounded-xl">
      <Logo dark={dark} />
    </Link>
  );
}

// ───── Auth layout: form on the left, calm navy panel with a live-feeling insight on the right
function AuthLayout({ title, subtitle, children, aside }: { title: string; subtitle?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[1fr_minmax(0,560px)]">
      <div className="flex flex-col px-4 py-6 sm:px-10">
        <BrandLink />
        <main id="main" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-10">
          <h1 className="heading-5 sm:heading-4 animate-rise">{title}</h1>
          {subtitle && <p className="body-6 mt-2 text-ink-soft">{subtitle}</p>}
          <div className="mt-8 animate-rise" style={{ animationDelay: '80ms' }}>{children}</div>
        </main>
      </div>
      <div className="hidden p-3 lg:block">
        <div className="flex h-full flex-col justify-end rounded-3xl bg-navy p-12 text-white">{aside ?? <AuthAside />}</div>
      </div>
    </div>
  );
}

function InsightPreview({ compact }: { compact?: boolean }) {
  const items = [
    { tone: 'bad', icon: <AlertTriangle weight="fill" />, t: '4 learners missed 6 of the last 10 days', d: 'Grade 6 East, Grade 8 Blue · call guardians today', who: 'Class teachers' },
    { tone: 'warn', icon: <CalendarCheck2 weight="fill" />, t: '2 registers not taken by 8:30', d: 'Grade 9 Blue, Grade 5 East', who: 'Deputy principal' },
    { tone: 'ok', icon: <Users weight="fill" />, t: '3 teachers free to cover Period 2', d: 'Mr Juma is away; cover suggested', who: 'Timetabling' },
  ];
  return (
    <div className="rounded-2xl bg-white/5 p-2 ring-1 ring-white/10">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="caption-3 text-sky">Today · 8:42 am</span>
        <span className="caption-4 rounded-full bg-growth/20 px-2 py-0.5 text-[#4ADE80]">Attendance 91.4%</span>
      </div>
      <ul className="space-y-1">
        {items.slice(0, compact ? 2 : 3).map((i, n) => (
          <li key={i.t} className="flex animate-rise gap-3 rounded-xl bg-white/5 p-3" style={{ animationDelay: `${200 + n * 120}ms` }}>
            <span className={clsx('mt-0.5 [&>svg]:h-5 [&>svg]:w-5', i.tone === 'bad' ? 'text-red-400' : i.tone === 'warn' ? 'text-amber-300' : 'text-[#4ADE80]')}>{i.icon}</span>
            <span className="min-w-0">
              <span className="body-5 block text-white">{i.t}</span>
              <span className="caption-5 block text-navy-400">{i.d}</span>
              <span className="caption-4 mt-1 inline-block rounded-full bg-white/10 px-2 py-0.5 text-white/80">Owner: {i.who}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AuthAside() {
  return (
    <>
      <p className="eyebrow text-sky">The intelligence behind better education</p>
      <p className="heading-5 mt-4 max-w-md text-white">Every morning, the three things your school should act on. With the evidence.</p>
      <div className="mt-8">
        <InsightPreview />
      </div>
      <p className="caption-5 mt-4 text-navy-400">Example from the Mwangaza demo school.</p>
    </>
  );
}

// ───── Landing
const NAV_LINKS = [
  { href: '#how', label: 'How it works' },
  { href: '#intelligence', label: 'Intelligence' },
  { href: '#network', label: 'Network' },
  { href: '#faq', label: 'FAQ' },
];

function SiteNav() {
  const { me } = useAuth();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => void (document.body.style.overflow = '');
  }, [open]);
  return (
    <>
      <div className="fixed inset-x-0 top-4 z-40 flex justify-center px-4">
        <nav aria-label="Site" className="flex w-full max-w-4xl items-center gap-2 rounded-2xl bg-navy/80 p-2 pl-4 shadow-pop ring-1 ring-white/10 backdrop-blur-xl">
          <BrandLink dark />
          <ul className="ml-6 hidden flex-1 items-center gap-1 md:flex">
            {NAV_LINKS.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="body-5 rounded-xl px-3 py-2 text-navy-400 transition duration-300 ease-out hover:bg-white/5 hover:text-white">{l.label}</a>
              </li>
            ))}
          </ul>
          <div className="ml-auto hidden items-center gap-2 md:flex">
            {me?.user ? (
              <Link to="/app"><Button size="sm" variant="light" className="h-9">Open EduOS</Button></Link>
            ) : (
              <>
                <Link to="/login" className="body-4 rounded-xl px-3 py-2 text-white/80 transition duration-300 ease-out hover:text-white">Sign in</Link>
                <Link to="/register"><Button size="sm" className="h-9">Start free trial</Button></Link>
              </>
            )}
          </div>
          <button onClick={() => setOpen((o) => !o)} className="relative ml-auto h-10 w-10 rounded-xl text-white md:hidden" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open}>
            <Menu className={clsx('absolute inset-2 h-6 w-6 transition duration-500 ease-out', open ? 'rotate-90 scale-50 opacity-0' : 'opacity-100')} />
            <X className={clsx('absolute inset-2 h-6 w-6 transition duration-500 ease-out', open ? 'opacity-100' : '-rotate-90 scale-50 opacity-0')} />
          </button>
        </nav>
      </div>
      {open && (
        <div className="fixed inset-0 z-30 flex animate-fade flex-col bg-navy/95 px-6 pb-10 pt-28 backdrop-blur-2xl md:hidden">
          <ul className="space-y-2">
            {NAV_LINKS.map((l, i) => (
              <li key={l.href} className="animate-rise" style={{ animationDelay: `${Math.min(i * 60, 400)}ms` }}>
                <a href={l.href} onClick={() => setOpen(false)} className="heading-5 block py-2 text-white">{l.label}</a>
              </li>
            ))}
          </ul>
          <div className="mt-auto grid animate-rise gap-2" style={{ animationDelay: '300ms' }}>
            <Link to="/register"><Button size="lg" className="w-full">Start free trial</Button></Link>
            <Link to="/login"><Button size="lg" variant="light" className="w-full">Sign in</Button></Link>
          </div>
        </div>
      )}
    </>
  );
}

/** Tagline that lights up word by word as it scrolls through the viewport. */
function TaglineReveal({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [lit, setLit] = useState(0);
  const words = text.split(' ');
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return setLit(words.length);
    let frame = 0;
    const update = () => {
      frame = 0;
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const trigger = window.innerHeight * 0.65;
      const progress = (trigger - r.top) / Math.max(r.height, 1);
      setLit(Math.max(0, Math.min(words.length, Math.ceil(progress * words.length))));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(frame);
    };
  }, [words.length]);
  return (
    <p ref={ref} className="heading-4 sm:heading-2 mx-auto max-w-[680px] text-center">
      {words.map((w, i) => (
        <span key={i} className={clsx('transition-opacity duration-500 ease-out', i < lit ? 'opacity-100' : 'opacity-30')}>
          {w}{' '}
        </span>
      ))}
    </p>
  );
}

function Faq({ q, a }: { q: string; a: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card overflow-hidden">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition duration-300 ease-out hover:bg-surface-sunken">
        <span className="title-3 font-semibold">{q}</span>
        <ChevronDown className={clsx('h-5 w-5 shrink-0 text-ink-faint transition-transform duration-500 ease-out', open && 'rotate-180')} />
      </button>
      {open && <div className="body-6 animate-fade px-5 pb-5 text-ink-soft">{a}</div>}
    </div>
  );
}

const FAQS: { q: string; a: ReactNode }[] = [
  { q: 'Who can see our learners’ data?', a: 'Only people your school invites, and only what their role allows. Every school is isolated at the database level with row level security, so one school can never read another’s records, and every sensitive action is written to an audit log your principal can read.' },
  { q: 'Does it work when the network is poor?', a: 'Registers are built for phones on patchy connections. Marks are kept on the device as a draft and retried safely, so a dropped connection never creates duplicate or lost entries. A full offline mode for the app is on the roadmap.' },
  { q: 'Is EduOS ready for CBE?', a: 'Yes for structure: levels from PP1 to Grade 12, CBE learning areas for each stage, junior and senior school, and the transition of former secondary schools. The CBE assessment engine with rubrics and portfolios is the next academic module.' },
  { q: 'Can parents pay fees with M-Pesa?', a: 'Not yet. Fees and M-Pesa reconciliation are the next major module. We will not show a payment button until payments are verified end to end with Safaricom’s Daraja API.' },
  { q: 'What does it cost?', a: 'Every school starts with a 30 day trial of the Growth plan, with no card needed. Plans are billed per term, and pricing is agreed during onboarding while we work with our first schools.' },
  { q: 'Is EduOS only for primary and secondary schools?', a: 'Kenyan primary, junior, senior and comprehensive schools come first. TVET institutions, colleges and universities use the same platform through configurable modules, not a separate app.' },
  { q: 'What is the EduOS Network?', a: 'An opt in community of schools. Listed schools can find each other and arrange peer visits, resource sharing and joint events. Schools that share anonymised figures see how they compare with similar schools. Nothing is shared unless your school turns it on.' },
  { q: 'Do you use AI on our data?', a: 'Only where it earns its place. Today’s insights are transparent rules with the evidence shown. Future AI features will read only what the asking user is allowed to see, will be logged, and will never act without a person approving it.' },
];

export function Landing() {
  const { me } = useAuth();
  const startHref = me?.user ? '/app' : '/register';
  return (
    <div className="min-h-screen bg-surface-sunken">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-white focus:px-4 focus:py-2">Skip to content</a>
      <SiteNav />
      <main id="main">
        {/* Hero */}
        <section className="p-2 sm:p-3">
          <div className="rounded-3xl bg-navy px-4 pb-16 pt-32 sm:px-10 sm:pt-40 lg:px-16">
            <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[1.1fr_1fr]">
              <div>
                <p className="caption-3 inline-flex animate-rise items-center gap-2 rounded-full px-3 py-1 uppercase tracking-wider text-sky ring-1 ring-white/15">
                  <span className="h-2 w-2 rounded-full bg-growth" /> Built in Kenya for CBE schools
                </p>
                <h1 className="heading-3 sm:heading-2 xl:heading-1 hero-text mt-6 max-w-[680px] animate-rise" style={{ animationDelay: '80ms' }}>
                  Know which learners need you
                  <br className="hidden sm:block" /> before the school day ends.
                </h1>
                <p className="body-3 mt-6 max-w-[680px] animate-rise text-navy-400 sm:text-lg" style={{ animationDelay: '160ms' }}>
                  EduOS reads every register, gate scan and staff clock in, then tells your leadership team the three things to act on today, with the evidence and the person who should act.
                </p>
                <div className="mt-8 flex animate-rise flex-wrap items-center gap-4" style={{ animationDelay: '240ms' }}>
                  <Link to={startHref}><Button size="lg">{me?.user ? 'Open EduOS' : 'Start your 30 day trial'} <ArrowRight className="h-5 w-5" /></Button></Link>
                  <Link to="/login" className="body-4 rounded-xl px-2 py-2 text-white underline decoration-white/30 underline-offset-4 transition duration-300 ease-out hover:decoration-white">Explore the demo school</Link>
                </div>
                <ul className="caption-4 mt-8 flex animate-rise flex-wrap gap-x-6 gap-y-2 text-navy-400" style={{ animationDelay: '320ms' }}>
                  {['No card needed', 'Guided setup for your levels and learning areas', 'Kenya Data Protection Act ready'].map((t) => (
                    <li key={t} className="flex items-center gap-2"><CheckCircle2 weight="fill" className="h-4 w-4 text-growth" /> {t}</li>
                  ))}
                </ul>
              </div>
              <div className="animate-rise" style={{ animationDelay: '200ms' }}>
                <div className="rounded-3xl bg-white/5 p-3 ring-1 ring-white/10">
                  <div className="rounded-2xl bg-white p-4 text-ink shadow-pop">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="caption-4 text-ink-faint">Principal’s command center</p>
                        <p className="title-3 font-semibold">Mwangaza Comprehensive</p>
                      </div>
                      <span className="caption-3 shrink-0 whitespace-nowrap rounded-full bg-growth-soft px-2 py-1 text-growth">Live school day</span>
                    </div>
                    <div className="mt-4 grid grid-cols-3 gap-2">
                      {[
                        { l: 'Learners in', v: '168', s: 'of 184' },
                        { l: 'Staff on time', v: '86.7%', s: '13 of 15' },
                        { l: 'Registers', v: '5/7', s: 'by 8:30' },
                      ].map((k) => (
                        <div key={k.l} className="rounded-xl bg-surface-sunken p-3">
                          <p className="caption-5 text-ink-soft">{k.l}</p>
                          <p className="heading-6 tabular-nums">{k.v}</p>
                          <p className="caption-5 text-ink-faint">{k.s}</p>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex h-20 items-end gap-1 rounded-xl bg-surface-sunken p-3" aria-hidden>
                      {[88, 91, 90, 93, 89, 92, 94, 90, 87, 91, 93, 92, 95, 91, 91].map((v, i) => (
                        <span key={i} className="flex-1 origin-bottom animate-rise rounded-sm bg-brand/80" style={{ height: `${(v - 80) * 4}%`, animationDelay: `${400 + i * 40}ms` }} />
                      ))}
                    </div>
                  </div>
                  <div className="mt-3">
                    <InsightPreview compact />
                  </div>
                </div>
                <p className="caption-5 mt-3 text-center text-navy-400">Preview built from the EduOS demo school’s data.</p>
              </div>
            </div>
          </div>
        </section>

        {/* Problem → solution */}
        <section className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
          <Reveal className="grid gap-12 lg:grid-cols-2">
            <div>
              <p className="eyebrow text-brand">The problem</p>
              <h2 className="heading-4 sm:heading-3 mt-4">Schools already have the data. Nobody has time to read it.</h2>
            </div>
            <div className="body-3 space-y-4 text-ink-soft">
              <p>Registers sit in exercise books and spreadsheets. A learner who misses one day a week looks fine on any single day, and by the time it shows up in a report card, months have passed.</p>
              <p>EduOS reads everything as it happens, notices the patterns a busy principal can’t, and turns them into a short list of actions with an owner, so a missed week becomes a phone call this morning instead of a dropout next term.</p>
            </div>
          </Reveal>
        </section>

        {/* Benefits */}
        <section id="intelligence" className="mx-auto max-w-6xl scroll-mt-24 px-4 pb-24 sm:px-6">
          <Reveal>
            <p className="eyebrow text-brand">What changes on day one</p>
            <h2 className="heading-4 sm:heading-3 mt-4 max-w-2xl">Intelligence that does a job, not decoration</h2>
          </Reveal>
          <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: <Bell />, t: 'Proactive alerts', d: 'Chronic absence, late registers and staff who haven’t clocked in, surfaced before first break with the evidence attached.' },
              { icon: <CalendarCheck2 />, t: 'Attendance you can trust', d: 'A rotating QR code at the gate verifies staff arrivals. Phone registers retry safely when the network drops.' },
              { icon: <GraduationCap />, t: 'Every role, its own view', d: 'Principals get a command center, teachers their classes, parents a simple phone portal, young learners a friendly one.' },
              { icon: <ShieldCheck />, t: 'Private by design', d: 'Database level isolation between schools, granular permissions, guardian consent records and a full audit trail.' },
            ].map((f, i) => (
              <Reveal key={f.t} delay={i * 80}>
                <div className="card h-full p-6 transition duration-500 ease-out hover:-translate-y-1 hover:shadow-pop">
                  <div className="inline-flex rounded-xl bg-brand-soft p-3 text-brand [&>svg]:h-6 [&>svg]:w-6">{f.icon}</div>
                  <h3 className="title-2 mt-6 font-semibold">{f.t}</h3>
                  <p className="body-6 mt-2 text-ink-soft">{f.d}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        {/* Tagline reveal */}
        <section className="px-4 py-24 sm:px-6" aria-label="Our promise">
          <TaglineReveal text="The intelligence behind better education. Every register read, every learner noticed, every single morning." />
        </section>

        {/* How it works */}
        <section id="how" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-24 sm:px-6">
          <Reveal>
            <p className="eyebrow text-brand">How it works</p>
            <h2 className="heading-4 sm:heading-3 mt-4 max-w-2xl">From sign up to your first insight in one afternoon</h2>
          </Reveal>
          <ol className="mt-12 grid gap-4 lg:grid-cols-3">
            {[
              { n: '01', t: 'Register your school', d: 'Choose your type, from primary to university. EduOS proposes the right levels, terms and CBE learning areas, and you edit anything.' },
              { n: '02', t: 'Bring in your people', d: 'Invite staff by email, create classes, assign class and subject teachers, and register learners with guardians and consent.' },
              { n: '03', t: 'Run a normal school day', d: 'Teachers mark registers on their phones, staff scan in at the gate, and the command center starts noticing what matters.' },
            ].map((s, i) => (
              <Reveal key={s.n} delay={i * 100}>
                <li className="card h-full list-none p-6">
                  <span className="caption-3 rounded-full bg-navy px-3 py-1 text-white">{s.n}</span>
                  <h3 className="title-1 mt-6 font-semibold">{s.t}</h3>
                  <p className="body-6 mt-2 text-ink-soft">{s.d}</p>
                </li>
              </Reveal>
            ))}
          </ol>
        </section>

        {/* Network */}
        <section id="network" className="scroll-mt-24 p-2 sm:p-3">
          <div className="rounded-3xl bg-navy px-4 py-24 text-white sm:px-10 lg:px-16">
            <div className="mx-auto max-w-6xl">
              <Reveal>
                <p className="eyebrow text-sky">EduOS Network</p>
                <h2 className="heading-4 sm:heading-3 hero-text mt-4 max-w-2xl">A community of schools, not just software</h2>
                <p className="body-3 mt-4 max-w-2xl text-navy-400">Head teachers trust other head teachers. The network lets schools learn from each other, on their own terms, with nothing shared unless they switch it on.</p>
              </Reveal>
              <div className="mt-12 grid gap-4 lg:grid-cols-3">
                {[
                  { icon: <BarChart />, t: 'Compare with similar schools', d: 'See where your attendance, register completion and staff punctuality sit against schools like yours. Only aggregates, and never for groups smaller than five schools.', tag: 'Available' },
                  { icon: <Handshake />, t: 'Find and meet peer schools', d: 'An opt in directory for peer visits, resource sharing, joint events and teacher exchange. Contact details appear only after both schools agree.', tag: 'Available' },
                  { icon: <Users />, t: 'Relief teachers on demand', d: 'When a teacher is away at 7:45, match vetted relief teachers nearby. We are building this with the first school groups.', tag: 'On the roadmap' },
                ].map((c, i) => (
                  <Reveal key={c.t} delay={i * 100}>
                    <div className="h-full rounded-2xl bg-white/5 p-6 ring-1 ring-white/10 transition duration-500 ease-out hover:-translate-y-1 hover:bg-white/10">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex rounded-xl bg-white/10 p-3 text-sky [&>svg]:h-6 [&>svg]:w-6">{c.icon}</span>
                        <span className={clsx('caption-3 rounded-full px-2 py-1', c.tag === 'Available' ? 'bg-growth/20 text-[#4ADE80]' : 'bg-white/10 text-navy-400')}>{c.tag}</span>
                      </div>
                      <h3 className="title-1 mt-6 font-semibold">{c.t}</h3>
                      <p className="body-6 mt-2 text-navy-400">{c.d}</p>
                    </div>
                  </Reveal>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Trust strip */}
        <section className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
          <Reveal className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: <Lock />, t: 'Row level isolation', d: 'Enforced by Postgres on every query' },
              { icon: <WifiOff />, t: 'Built for patchy data', d: 'Safe retries, no duplicate marks' },
              { icon: <Brain />, t: 'Human in the loop', d: 'Insights recommend, people decide' },
              { icon: <TrendUp />, t: 'Kenya first, Africa next', d: 'Country, currency and calendar are settings' },
            ].map((t) => (
              <div key={t.t} className="flex items-start gap-3">
                <span className="rounded-xl bg-growth-soft p-2 text-growth [&>svg]:h-5 [&>svg]:w-5">{t.icon}</span>
                <span>
                  <span className="body-4 block">{t.t}</span>
                  <span className="caption-5 text-ink-soft">{t.d}</span>
                </span>
              </div>
            ))}
          </Reveal>
        </section>

        {/* FAQ */}
        <section id="faq" className="mx-auto max-w-3xl scroll-mt-24 px-4 pb-24 sm:px-6">
          <Reveal>
            <p className="eyebrow text-brand">Questions</p>
            <h2 className="heading-4 sm:heading-3 mt-4">What school leaders ask us</h2>
          </Reveal>
          <div className="mt-8 space-y-2">
            {FAQS.map((f) => (
              <Faq key={f.q} q={f.q} a={f.a} />
            ))}
          </div>
        </section>

        {/* Final CTA */}
        <section className="p-2 sm:p-3">
          <Reveal className="rounded-3xl bg-brand px-4 py-16 text-center text-white sm:px-10">
            <h2 className="heading-4 sm:heading-3 mx-auto max-w-[680px]">Know which learners need you before the school day ends.</h2>
            <p className="body-3 mx-auto mt-4 max-w-xl text-white/80">Start with a 30 day trial. No card needed, and your data stays yours.</p>
            <Link to={startHref} className="mt-8 inline-block"><Button size="lg" variant="light">{me?.user ? 'Open EduOS' : 'Start your 30 day trial'} <ArrowRight className="h-5 w-5" /></Button></Link>
          </Reveal>
        </section>
      </main>
      <footer className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-12 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div>
          <Logo />
          <p className="caption-5 mt-2 text-ink-faint">The intelligence behind better education · Nairobi, Kenya · © {new Date().getFullYear()}</p>
        </div>
        <nav aria-label="Legal" className="flex gap-4">
          <Link to="/legal/privacy" className="body-5 text-ink-soft hover:text-ink">Privacy</Link>
          <Link to="/legal/terms" className="body-5 text-ink-soft hover:text-ink">Terms</Link>
          <Link to="/login" className="body-5 text-ink-soft hover:text-ink">Sign in</Link>
        </nav>
      </footer>
    </div>
  );
}

// ───── Legal (summaries; formal documents require legal review before launch)
export function LegalPage() {
  const { doc } = useParams();
  const privacy = doc !== 'terms';
  return (
    <div className="min-h-screen bg-surface-sunken px-4 py-8">
      <div className="mx-auto max-w-2xl">
        <BrandLink />
        <main id="main" className="card mt-8 p-6 sm:p-8">
          <p className="eyebrow text-brand">{privacy ? 'Privacy' : 'Terms'}</p>
          <h1 className="heading-5 mt-2">{privacy ? 'How EduOS handles school data' : 'Using EduOS'}</h1>
          <Alert tone="warn" title="Draft summary">This page summarises how the product works today. The formal policy is being prepared with legal counsel and will replace it before general availability.</Alert>
          <div className="body-6 mt-6 space-y-4 text-ink-soft">
            {privacy ? (
              <>
                <p>Each school is the data controller for its learner, guardian and staff records under the Kenya Data Protection Act, 2019. EduOS processes that data on the school’s instructions.</p>
                <p>Schools are isolated from each other at the database level. Staff see only what their role permits, and sensitive actions are recorded in an audit log the school can read.</p>
                <p>Guardian consent is recorded per purpose (records, parent portal, SMS, photos and more) and kept as a history.</p>
                <p>EduOS Network sharing is off by default. When a school opts in, only its public profile and anonymised aggregates are used; learner level data never leaves the school.</p>
                <p>We never sell learner data.</p>
              </>
            ) : (
              <>
                <p>Schools register through an authorised administrator who accepts the data processing agreement on the school’s behalf.</p>
                <p>New schools start with a 30 day trial. Plans are billed per term once pricing is agreed during onboarding.</p>
                <p>Integrations such as M-Pesa and SMS are shown as planned until they are live and verified.</p>
              </>
            )}
          </div>
          <Link to="/" className="mt-8 inline-block"><Button variant="secondary">Back to EduOS</Button></Link>
        </main>
      </div>
    </div>
  );
}

// ───── Login
export function Login() {
  const { refresh, me } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const [params] = useSearchParams();

  useEffect(() => {
    // In demo mode the sign-in page is the person picker, so stay here even when signed in.
    if (me?.user && !me.demoMode) navigate(params.get('next') || (me.institution ? '/app' : me.user.isPlatformAdmin ? '/platform' : '/app'), { replace: true });
  }, [me, navigate, params]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError(new Error('Enter the email address you use for EduOS.'));
    if (!password) return setError(new Error('Enter your password.'));
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/login', { email, password });
      await refresh();
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  };

  const [showPassword, setShowPassword] = useState(false);
  const passwordForm = (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <Alert tone="bad">{error.message}</Alert>}
      <Field label="Email">
        <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus={!me?.demoMode} />
      </Field>
      <Field label="Password">
        <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      <Button type="submit" size="lg" className="w-full" loading={busy}>Sign in</Button>
    </form>
  );

  if (me?.demoMode)
    return (
      <AuthLayout title="Explore EduOS" subtitle="Demo mode: pick a school and a person to see EduOS exactly as they do. No password needed.">
        <DemoPicker />
        <div className="mt-8 border-t border-surface-line pt-4">
          <button onClick={() => setShowPassword((v) => !v)} className="text-sm font-medium text-ink-soft hover:text-ink">
            {showPassword ? 'Hide' : 'Sign in with email and password instead'}
          </button>
          {showPassword && <div className="mt-4">{passwordForm}</div>}
        </div>
      </AuthLayout>
    );

  return (
    <AuthLayout title="Welcome back" subtitle={<>New school? <Link to="/register" className="font-semibold text-brand hover:underline">Register your institution</Link></>}>
      {passwordForm}
    </AuthLayout>
  );
}

// ───── Register institution (2 steps)
export function Register() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState<1 | 2>(1);
  const [inst, setInst] = useState({ name: '', type: 'comprehensive', curriculum: 'CBE', country: 'KE', region: '', phone: '' });
  const [countries, setCountries] = useState<{ code: string; name: string; currency: string; regionLabel: string; regions?: string[]; phone: { example: string }; curricula: string[]; dataProtection: string }[]>([]);
  useEffect(() => {
    api.get<any[]>('/auth/countries').then(setCountries).catch(() => setCountries([]));
  }, []);
  const country = countries.find((c) => c.code === inst.country);
  const [admin, setAdmin] = useState({ fullName: '', email: '', phone: '', password: '' });
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const fe = (n: string) => fieldError(error, n);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (step === 1) {
      if (inst.name.trim().length < 3) return setError(new ApiError(422, 'Enter the institution name', { 'institution.name': ['Enter the institution name'] }));
      setError(null);
      return setStep(2);
    }
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/register-institution', {
        institution: { ...inst, region: inst.region || undefined, phone: inst.phone || undefined, curriculum: ['tvet', 'college', 'university'].includes(inst.type) ? inst.curriculum || 'CBET' : inst.curriculum },
        admin: { ...admin, phone: admin.phone || undefined },
        consent,
      });
      await refresh();
      navigate('/app/setup/academics');
    } catch (err) {
      setError(err);
      if (fieldError(err, 'institution')) setStep(1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title={step === 1 ? 'Register your institution' : 'Create your administrator account'}
      subtitle={<>Step {step} of 2 · Already registered? <Link to="/login" className="font-medium text-brand hover:underline">Sign in</Link></>}
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error instanceof Error && !(error instanceof ApiError && error.fields && Object.keys(error.fields).length) && <Alert tone="bad">{error.message}</Alert>}
        {step === 1 ? (
          <>
            <Field label="Institution name" error={fe('institution.name')}>
              <Input value={inst.name} onChange={(e) => setInst({ ...inst, name: e.target.value })} placeholder="e.g. Mwangaza Comprehensive School" autoFocus />
            </Field>
            <Field label="Institution type" hint="This sets up the right levels, learning areas and dashboards. You can edit everything later.">
              <Select value={inst.type} onChange={(e) => setInst({ ...inst, type: e.target.value })}>
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Country" error={fe('institution.country')} hint={country ? `Currency ${country.currency} · you can change regional settings later` : undefined}>
                <Select value={inst.country} onChange={(e) => setInst({ ...inst, country: e.target.value, region: '' })}>
                  {(countries.length ? countries : [{ code: 'KE', name: 'Kenya' }]).map((c) => (
                    <option key={c.code} value={c.code}>{c.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label={country?.regionLabel ?? 'County'} error={fe('institution.region')}>
                {country?.regions ? (
                  <Select value={inst.region} onChange={(e) => setInst({ ...inst, region: e.target.value })}>
                    <option value="">Select {country.regionLabel.toLowerCase()}</option>
                    {country.regions.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </Select>
                ) : (
                  <Input value={inst.region} onChange={(e) => setInst({ ...inst, region: e.target.value })} />
                )}
              </Field>
            </div>
            <Field label="School phone (optional)" error={fe('institution.phone')}>
              <Input value={inst.phone} onChange={(e) => setInst({ ...inst, phone: e.target.value })} placeholder={country?.phone.example ?? '0712 345 678'} inputMode="tel" />
            </Field>
            <Button type="submit" size="lg" className="w-full">Continue <ArrowRight className="h-4 w-4" /></Button>
          </>
        ) : (
          <>
            <Field label="Your full name" error={fe('admin.fullName')}>
              <Input value={admin.fullName} onChange={(e) => setAdmin({ ...admin, fullName: e.target.value })} autoComplete="name" autoFocus />
            </Field>
            <Field label="Work email" error={fe('admin.email') ?? fe('email')}>
              <Input type="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} autoComplete="email" />
            </Field>
            <Field label="Mobile number (optional)" error={fe('admin.phone')}>
              <Input value={admin.phone} onChange={(e) => setAdmin({ ...admin, phone: e.target.value })} placeholder={country?.phone.example ?? '0712 345 678'} inputMode="tel" />
            </Field>
            <Field label="Password" error={fe('admin.password')} hint="At least 10 characters, with letters and numbers.">
              <Input type="password" value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} autoComplete="new-password" />
            </Field>
            <label className="flex items-start gap-2.5 text-sm text-ink-soft">
              <input type="checkbox" className="mt-0.5 h-4 w-4 rounded accent-[rgb(var(--brand))]" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>
                I am authorised to register this institution and accept the <Link to="/legal/terms" className="font-semibold text-brand">terms</Link> and the data processing agreement. The institution is the data controller for learner and staff records under the {country?.dataProtection ?? 'Data Protection Act, 2019'}{country ? ` (${country.name})` : ''}.
              </span>
            </label>
            {fe('consent') && <p className="text-xs text-bad">{fe('consent')}</p>}
            <div className="flex gap-2">
              <Button type="button" variant="secondary" size="lg" onClick={() => setStep(1)}>Back</Button>
              <Button type="submit" size="lg" className="flex-1" loading={busy}>Create institution</Button>
            </div>
          </>
        )}
      </form>
    </AuthLayout>
  );
}

// ───── Accept invitation
export function AcceptInvite() {
  const { token } = useParams();
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [inv, setInv] = useState<any>(null);
  const [loadErr, setLoadErr] = useState<Error | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get(`/auth/invitations/${token}`).then(setInv).catch(setLoadErr);
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`/auth/invitations/${token}/accept`, { password });
      await refresh();
      navigate('/app');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loadErr)
    return (
      <AuthLayout title="Invitation unavailable">
        <Alert tone="bad">{loadErr.message}</Alert>
        <Link to="/login" className="mt-4 inline-block text-sm font-medium text-brand">Go to sign in →</Link>
      </AuthLayout>
    );
  if (!inv) return <Spinner />;
  return (
    <AuthLayout title={`Join ${inv.institutionName}`} subtitle={`You’ve been invited as ${inv.roleName}.`}>
      <form onSubmit={submit} className="space-y-4">
        {error instanceof Error && <Alert tone="bad">{error.message}</Alert>}
        <Field label="Email">
          <Input value={inv.email} disabled />
        </Field>
        <Field
          label={inv.hasAccount ? 'Your existing password' : 'Choose a password'}
          hint={inv.hasAccount ? 'You already have an EduOS account; this adds the institution to it.' : 'At least 10 characters, with letters and numbers.'}
          error={fieldError(error, 'password')}
        >
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={inv.hasAccount ? 'current-password' : 'new-password'} autoFocus />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={busy}>Accept invitation</Button>
      </form>
    </AuthLayout>
  );
}

// ───── QR clock-in landing (opened by scanning the gate kiosk with a phone camera)
export function ClockPage() {
  const [params] = useSearchParams();
  const { me, loading } = useAuth();
  const navigate = useNavigate();
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const token = params.get('t') ?? '';

  useEffect(() => {
    if (!loading && !me?.user) navigate(`/login?next=${encodeURIComponent(`/clock?t=${token}`)}`, { replace: true });
  }, [loading, me, navigate, token]);

  const act = async (action: 'in' | 'out') => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.post('/attendance/clock', { action, token }));
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
    }
  };

  if (loading || !me?.user) return <Spinner />;
  const msg: Record<string, string> = {
    clocked_in: 'You’re clocked in',
    clocked_out: 'You’re clocked out',
    already_clocked_in: 'You were already clocked in today',
    already_clocked_out: 'You were already clocked out today',
  };
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-surface-sunken p-4">
      <Logo />
      <div className="card w-full max-w-sm animate-rise p-6 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-soft text-brand">
          {result ? <CheckCircle2 className="h-6 w-6" /> : <QrCode className="h-6 w-6" />}
        </div>
        <p className="text-sm text-ink-soft">{me.institution?.name}</p>
        <h1 className="mt-1 text-xl font-semibold">{result ? msg[result.status] : `Hello, ${me.user.fullName.split(' ')[0]}`}</h1>
        {result?.late && <p className="mt-2 text-sm text-warn">Recorded as a late arrival.</p>}
        {result?.earlyDeparture && <p className="mt-2 text-sm text-warn">Recorded as an early departure.</p>}
        {result?.clockInAt && <p className="mt-1 text-sm text-ink-soft">at {fmtTime(result.clockInAt)}</p>}
        {error && <div className="mt-4"><Alert tone="bad">{error.message}</Alert></div>}
        {!token && <div className="mt-4"><Alert>Scan the QR code shown on the screen at the gate to clock in.</Alert></div>}
        {!result && token && (
          <div className="mt-6 grid gap-2">
            <Button size="lg" loading={busy} onClick={() => act('in')}>Clock in</Button>
            <Button size="lg" variant="secondary" disabled={busy} onClick={() => act('out')}>Clock out</Button>
          </div>
        )}
        {result && <Link to="/app"><Button variant="secondary" className="mt-6 w-full">Go to my dashboard</Button></Link>}
        <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-ink-faint"><Smartphone className="h-3.5 w-3.5" /> Codes refresh every 30 seconds</p>
      </div>
    </div>
  );
}
