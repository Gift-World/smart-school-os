import { useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { Avatar } from '../ui';
import { AlertTriangle, CalendarCheck2, CheckCircle2, Users, Sparkles, Wallet, QrCode, ChevronRight, Check } from '../icons';
import { Bus, Send, Receipt, Lesson } from './icons';

/**
 * Product "screenshots" for the landing page, drawn as real HTML so they stay crisp
 * on every screen. Names and figures mirror the demo schools; nothing here is live.
 */

const toneText = { bad: 'text-bad', warn: 'text-warn', ok: 'text-growth', brand: 'text-brand' } as const;
type Tone = keyof typeof toneText;

function Pill({ tone = 'brand', children, className }: { tone?: Tone | 'neutral'; children: ReactNode; className?: string }) {
  return (
    <span
      className={clsx(
        'caption-3 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5',
        tone === 'bad' && 'bg-bad/10 text-bad',
        tone === 'warn' && 'bg-warn/10 text-warn',
        tone === 'ok' && 'bg-growth-soft text-growth',
        tone === 'brand' && 'bg-brand-soft text-brand',
        tone === 'neutral' && 'bg-surface-sunken text-ink-soft',
        className,
      )}
    >
      {children}
    </span>
  );
}

// ───── Principal command center (laptop)
export function CommandCenterMock({ compact }: { compact?: boolean }) {
  return (
    <div className="flex text-left">
      <aside className="hidden w-36 shrink-0 flex-col gap-1 bg-navy p-3 xl:flex" aria-hidden>
        {['Command center', 'Attendance', 'Fees', 'Assessments', 'Timetable', 'Campus', 'Reports'].map((l, i) => (
          <span key={l} className={clsx('caption-4 truncate rounded-lg px-2 py-1.5', i === 0 ? 'bg-white/10 text-white' : 'text-navy-400')}>{l}</span>
        ))}
      </aside>
      <div className="min-w-0 flex-1 p-3 sm:p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="caption-5 text-ink-faint">Tuesday · 8:42 am</p>
            <p className="title-4 truncate font-semibold">Good morning, Mrs Wanjiru</p>
          </div>
          <Pill tone="ok"><span className="h-1.5 w-1.5 rounded-full bg-growth" /> Live</Pill>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            { l: 'Learners in', v: '168', s: 'of 184' },
            { l: 'Staff on time', v: '13/15', s: 'QR clock in' },
            { l: 'Registers', v: '5/7', s: 'by 8:30' },
            { l: 'Term fees', v: '62%', s: 'KES 4.1M paid' },
          ].map((k) => (
            <div key={k.l} className="rounded-xl bg-white p-2.5 shadow-card">
              <p className="caption-5 truncate text-ink-soft">{k.l}</p>
              <p className="title-2 font-semibold tabular-nums">{k.v}</p>
              <p className="caption-5 truncate text-ink-faint">{k.s}</p>
            </div>
          ))}
        </div>
        {!compact && (
          <div className="mt-2 rounded-xl bg-white p-2.5 shadow-card">
            <p className="caption-4 text-ink-soft">Is attendance holding up this term?</p>
            <div className="mt-2 flex h-14 items-end gap-1" aria-hidden>
              {[88, 91, 90, 93, 89, 92, 94, 90, 87, 91, 93, 92, 95, 91, 91, 93].map((v, i) => (
                <span key={i} className={clsx('flex-1 rounded-sm', i === 15 ? 'bg-brand' : 'bg-brand/30')} style={{ height: `${(v - 80) * 6}%` }} />
              ))}
            </div>
          </div>
        )}
        <ul className="mt-2 space-y-1.5">
          {[
            { tone: 'bad' as Tone, t: '4 learners missed 6 of the last 10 days', d: 'Grade 6 East, Grade 8 Blue · call guardians' },
            { tone: 'warn' as Tone, t: '2 registers not taken by 8:30', d: 'Grade 9 Blue, Grade 5 East' },
            { tone: 'ok' as Tone, t: 'Cover found for Period 2', d: 'Mr Juma is on leave · Ms Atieno is free' },
          ].map((i) => (
            <li key={i.t} className="flex gap-2 rounded-xl bg-white p-2.5 shadow-card">
              <AlertTriangle weight="fill" className={clsx('mt-0.5 h-4 w-4 shrink-0', toneText[i.tone])} />
              <span className="min-w-0">
                <span className="caption-3 block truncate text-ink">{i.t}</span>
                <span className="caption-5 block truncate text-ink-faint">{i.d}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ───── Teacher's day (laptop or card)
const MARKS = ['P', 'L', 'A', 'E'] as const;
export function TeacherDayMock() {
  const [marks, setMarks] = useState<Record<string, (typeof MARKS)[number]>>({ 'Achieng Otieno': 'P', 'Brian Kiprotich': 'L', 'Chebet Mutai': 'P', 'David Mwangi': 'A', 'Esther Njeri': 'P' });
  return (
    <div className="grid gap-3 p-3 text-left sm:grid-cols-[1fr_1.1fr] sm:p-4">
      <div>
        <p className="caption-5 text-ink-faint">Mr Otieno · Tuesday</p>
        <p className="title-4 font-semibold">Today’s lessons</p>
        <ol className="mt-2 space-y-1.5">
          {[
            { t: '8:00', c: 'Grade 7 Blue', s: 'Mathematics', tag: <Pill tone="ok"><Check className="h-3 w-3" /> Register</Pill> },
            { t: '9:20', c: 'Grade 8 East', s: 'Integrated Science', tag: <Pill>Now</Pill> },
            { t: '11:00', c: 'Grade 6 West', s: 'English · cover', tag: <Pill tone="warn">Cover</Pill> },
            { t: '2:00', c: 'Grade 7 Blue', s: 'Rubric marks due', tag: <Pill tone="neutral">SBA</Pill> },
          ].map((l) => (
            <li key={l.t} className="flex items-center gap-2 rounded-xl bg-white p-2 shadow-card">
              <span className="caption-3 w-9 shrink-0 tabular-nums text-ink-faint">{l.t}</span>
              <span className="min-w-0 flex-1">
                <span className="caption-3 block truncate">{l.c}</span>
                <span className="caption-5 block truncate text-ink-faint">{l.s}</span>
              </span>
              {l.tag}
            </li>
          ))}
        </ol>
      </div>
      <div className="rounded-xl bg-white p-2.5 shadow-card">
        <div className="flex items-center justify-between gap-2">
          <p className="caption-3">Register · Grade 8 East</p>
          <span className="caption-5 text-ink-faint">Try it</span>
        </div>
        <ul className="mt-2 divide-y divide-surface-line">
          {Object.entries(marks).map(([name, m]) => (
            <li key={name} className="flex items-center gap-2 py-1.5">
              <Avatar name={name} size={22} />
              <span className="caption-4 min-w-0 flex-1 truncate">{name}</span>
              <span className="flex gap-0.5" role="radiogroup" aria-label={`Mark ${name}`}>
                {MARKS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={m === k}
                    onClick={() => setMarks((s) => ({ ...s, [name]: k }))}
                    className={clsx(
                      'caption-3 h-6 w-6 rounded-md transition duration-300 ease-out',
                      m === k
                        ? k === 'P' ? 'bg-growth text-white' : k === 'L' ? 'bg-warn text-white' : k === 'A' ? 'bg-bad text-white' : 'bg-brand text-white'
                        : 'bg-surface-sunken text-ink-faint hover:text-ink',
                    )}
                  >
                    {k}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <p className="caption-5 mt-2 rounded-lg bg-surface-sunken px-2 py-1.5 text-ink-soft">
          {Object.values(marks).filter((m) => m === 'P' || m === 'L').length} of 5 in · saved on the phone, synced when online
        </p>
      </div>
    </div>
  );
}

// ───── Parent phone: child status, fees + M-Pesa, report card
export function ParentPhoneMock() {
  return (
    <div className="space-y-2 px-3 pb-4 pt-2 text-left">
      <p className="title-4 px-1 font-semibold">Hi Grace</p>
      <div className="rounded-2xl bg-white p-3 shadow-card">
        <div className="flex items-center gap-2">
          <Avatar name="Amani Wanjiru" size={28} />
          <span className="min-w-0 flex-1">
            <span className="caption-3 block truncate">Amani Wanjiru</span>
            <span className="caption-5 block text-ink-faint">Grade 6 East</span>
          </span>
          <Pill tone="ok">In school</Pill>
        </div>
        <p className="caption-5 mt-2 text-ink-soft">Arrived 7:21 am · Bus 2</p>
      </div>
      <div className="rounded-2xl bg-white p-3 shadow-card">
        <div className="flex items-baseline justify-between">
          <span className="caption-4 text-ink-soft">Term 2 balance</span>
          <span className="caption-5 text-ink-faint">of KES 24,000</span>
        </div>
        <p className="title-1 font-semibold tabular-nums">KES 8,500</p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-sunken"><div className="h-full w-[65%] rounded-full bg-growth" /></div>
        <span className="caption-3 mt-3 flex h-8 items-center justify-center gap-1 rounded-lg bg-growth text-white">
          <Wallet className="h-4 w-4" /> Pay with M-Pesa
        </span>
      </div>
      <div className="rounded-2xl bg-white p-3 shadow-card">
        <p className="caption-4 text-ink-soft">Report card · Term 1</p>
        <ul className="mt-1.5 space-y-1">
          {[
            ['Mathematics', 'EE'],
            ['English', 'ME'],
            ['Kiswahili', 'ME'],
            ['Science & Technology', 'EE'],
          ].map(([s, l]) => (
            <li key={s} className="flex items-center justify-between gap-2">
              <span className="caption-5 truncate">{s}</span>
              <Pill tone={l === 'EE' ? 'ok' : 'brand'}>{l}</Pill>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ───── M-Pesa STK push + receipt (phone)
export function MpesaMock() {
  return (
    <div className="space-y-2 px-3 pb-4 pt-2 text-left">
      <div className="rounded-2xl bg-white p-3 shadow-card">
        <p className="caption-4 text-ink-soft">M-Pesa request</p>
        <p className="caption-3 mt-1">Pay KES 8,500 to Mwangaza Comprehensive</p>
        <p className="caption-5 text-ink-faint">Account ADM-2041 · Amani Wanjiru</p>
        <div className="mt-3 flex gap-1.5" aria-hidden>
          {[0, 1, 2, 3].map((i) => <span key={i} className="h-7 flex-1 rounded-lg bg-surface-sunken" />)}
        </div>
        <p className="caption-5 mt-2 text-ink-faint">Prompt sent to 0712 ••• 448 · parent enters PIN on their own phone</p>
      </div>
      <div className="rounded-2xl bg-white p-3 shadow-card">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-growth-soft p-1.5 text-growth"><CheckCircle2 weight="fill" className="h-4 w-4" /></span>
          <span className="min-w-0">
            <span className="caption-3 block">Payment received</span>
            <span className="caption-5 block text-ink-faint">SLK4H7Q2XP · 7:44 am</span>
          </span>
        </div>
        <dl className="mt-2 space-y-1">
          {[
            ['Receipt', 'R-0192'],
            ['Allocated to', 'Term 2 tuition'],
            ['New balance', 'KES 0'],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2">
              <dt className="caption-5 text-ink-faint">{k}</dt>
              <dd className="caption-3 tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex items-center gap-2 rounded-2xl bg-navy p-3 text-white">
        <Receipt className="h-4 w-4 shrink-0 text-sky" />
        <span className="caption-4">Receipt sent by SMS to Grace</span>
      </div>
    </div>
  );
}

// ───── Bus driver's trip checklist (phone, dark)
export function DriverTripMock() {
  const [done, setDone] = useState<Record<string, boolean>>({ Tyres: true, 'First aid kit': true, 'Fuel above half': true, 'Seat belts': false });
  return (
    <div className="space-y-2 px-3 pb-4 pt-2 text-left">
      <div className="flex items-center gap-2 px-1">
        <Bus className="h-5 w-5 text-sky" />
        <span className="min-w-0">
          <span className="caption-3 block">Bus 2 · Morning route</span>
          <span className="caption-5 block text-navy-400">Kahawa West → school · KCX 214M</span>
        </span>
      </div>
      <div className="rounded-2xl bg-white/5 p-3 ring-1 ring-white/10">
        <p className="caption-4 text-navy-400">Before you drive</p>
        <ul className="mt-1.5 space-y-1">
          {Object.entries(done).map(([k, v]) => (
            <li key={k}>
              <button type="button" aria-pressed={v} onClick={() => setDone((s) => ({ ...s, [k]: !s[k] }))} className="flex w-full items-center gap-2 rounded-lg py-1 text-left">
                <span className={clsx('flex h-4 w-4 items-center justify-center rounded transition duration-300 ease-out', v ? 'bg-growth' : 'ring-1 ring-white/30')}>
                  {v && <Check className="h-3 w-3 text-white" />}
                </span>
                <span className={clsx('caption-4', v ? 'text-white' : 'text-navy-400')}>{k}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="rounded-2xl bg-white/5 p-3 ring-1 ring-white/10">
        <div className="flex items-baseline justify-between">
          <p className="caption-4 text-navy-400">On board</p>
          <p className="title-3 font-semibold tabular-nums">34 / 36</p>
        </div>
        <ul className="mt-1.5 space-y-1">
          {[
            ['Kahawa West stage', '12', true],
            ['Githurai 45', '14', true],
            ['Roysambu', '8 of 10', false],
          ].map(([s, n, ok]) => (
            <li key={s as string} className="flex items-center justify-between gap-2">
              <span className="caption-5 truncate text-white/80">{s}</span>
              <span className={clsx('caption-3 tabular-nums', ok ? 'text-[#4ADE80]' : 'text-amber-300')}>{n}</span>
            </li>
          ))}
        </ul>
        <p className="caption-5 mt-2 text-navy-400">2 absent today: parents already told the school</p>
      </div>
      <span className="caption-3 flex h-9 items-center justify-center rounded-xl bg-brand text-white">Arrived at school</span>
    </div>
  );
}

// ───── AI assistant chat
type Exchange = { q: string; a: ReactNode; source: string };
export const ASSISTANT_EXCHANGES: Exchange[] = [
  {
    q: 'Who is absent today?',
    source: 'Today’s registers · 8:42 am',
    a: (
      <>
        <p>16 learners are absent across 7 classes. Four of them have now missed 6 of the last 10 days:</p>
        <ul className="mt-2 space-y-1">
          {[
            ['David Mwangi', 'Grade 8 Blue'],
            ['Faith Akinyi', 'Grade 6 East'],
            ['Kevin Kiplagat', 'Grade 6 East'],
            ['Mercy Wambui', 'Grade 8 Blue'],
          ].map(([n, c]) => (
            <li key={n} className="flex items-center gap-2"><Avatar name={n} size={20} /> <span className="caption-3">{n}</span> <span className="caption-5 text-ink-faint">{c}</span></li>
          ))}
        </ul>
        <p className="mt-2">Shall I draft an SMS to their guardians for you to review?</p>
      </>
    ),
  },
  {
    q: 'Which Grade 8 families owe more than half of this term’s fees?',
    source: 'Fees ledger · Term 2',
    a: (
      <>
        <p>9 of 41 Grade 8 learners have balances above KES 12,000, KES 131,500 in total. Three have paid nothing since the term began.</p>
        <p className="mt-2">I can prepare a polite fee reminder for the bursar to approve before anything is sent.</p>
      </>
    ),
  },
  {
    q: 'Who can cover Period 3 for Mr Juma?',
    source: 'Timetable · leave approvals',
    a: (
      <>
        <p>Mr Juma is on approved leave today. For Period 3 (Grade 7 Blue, Mathematics) these teachers are free:</p>
        <ul className="mt-2 space-y-1">
          <li className="caption-3">Ms Atieno · teaches Mathematics · 2 covers this term</li>
          <li className="caption-3">Mr Mutua · Science · 0 covers this term</li>
        </ul>
      </>
    ),
  },
];

export function AssistantChatMock({ active, className }: { active: number; className?: string }) {
  const ex = ASSISTANT_EXCHANGES[active];
  return (
    <div className={clsx('flex flex-col gap-3 p-4 text-left', className)}>
      <div className="flex items-center gap-2 border-b border-surface-line pb-3">
        <span className="rounded-lg bg-navy p-1.5 text-sky"><Sparkles className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="caption-3 block">Owlbrain assistant</span>
          <span className="caption-5 block text-ink-faint">Answers only from what you are allowed to see</span>
        </span>
      </div>
      <div key={active} className="space-y-3">
        <p className="body-6 lp-swap ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-brand px-3 py-2 text-white">{ex.q}</p>
        <div className="body-6 lp-swap max-w-[92%] rounded-2xl rounded-bl-md bg-white px-3 py-2 text-ink shadow-card" style={{ animationDelay: '250ms' }}>
          {ex.a}
          <p className="caption-5 mt-2 flex items-center gap-1 text-ink-faint"><CalendarCheck2 className="h-3.5 w-3.5" /> Source: {ex.source}</p>
        </div>
      </div>
      <div className="mt-auto flex items-center gap-2 rounded-xl bg-white px-3 py-2 shadow-card">
        <span className="caption-5 flex-1 text-ink-faint">Ask about your school…</span>
        <Send className="h-4 w-4 text-brand" />
      </div>
    </div>
  );
}

// ───── Simple role screens for the role gallery
export type RoleItem = { t: string; d?: string; tag?: string; tone?: Tone | 'neutral' };
export function RoleScreen({ title, subtitle, items, cta, dark }: { title: string; subtitle: string; items: RoleItem[]; cta?: string; dark?: boolean }) {
  return (
    <div className="space-y-2 px-3 pb-4 pt-2 text-left">
      <div className="px-1">
        <p className="caption-3">{title}</p>
        <p className={clsx('caption-5', dark ? 'text-navy-400' : 'text-ink-faint')}>{subtitle}</p>
      </div>
      <ul className="space-y-1.5">
        {items.map((i) => (
          <li key={i.t} className={clsx('flex items-center gap-2 rounded-xl p-2.5', dark ? 'bg-white/5 ring-1 ring-white/10' : 'bg-white shadow-card')}>
            <span className="min-w-0 flex-1">
              <span className="caption-3 block truncate">{i.t}</span>
              {i.d && <span className={clsx('caption-5 block truncate', dark ? 'text-navy-400' : 'text-ink-faint')}>{i.d}</span>}
            </span>
            {i.tag && <Pill tone={i.tone ?? 'neutral'}>{i.tag}</Pill>}
          </li>
        ))}
      </ul>
      {cta && <span className="caption-3 flex h-9 items-center justify-center rounded-xl bg-brand text-white">{cta}</span>}
    </div>
  );
}

// ───── Small cards for "How it works"
export function StepCard({ step }: { step: 1 | 2 | 3 | 4 }) {
  if (step === 1)
    return (
      <div className="space-y-2">
        {[
          ['School name', 'Mwangaza Comprehensive'],
          ['Type', 'Comprehensive (PP1 to Grade 9)'],
          ['County', 'Kiambu'],
        ].map(([l, v]) => (
          <div key={l}>
            <p className="caption-4 text-ink-soft">{l}</p>
            <p className="caption-4 mt-1 flex items-center justify-between rounded-lg border border-surface-line bg-white px-2.5 py-2">{v} {l === 'Type' && <ChevronRight className="h-3.5 w-3.5 rotate-90 text-ink-faint" />}</p>
          </div>
        ))}
      </div>
    );
  if (step === 2)
    return (
      <div>
        <p className="caption-4 text-ink-soft">Levels proposed for you</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {['PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'Grade 9'].map((l) => (
            <span key={l} className="caption-4 inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-brand"><Check className="h-3 w-3" />{l}</span>
          ))}
        </div>
        <div className="mt-3 space-y-1.5">
          {[
            ['CBE learning areas', '9 per stage'],
            ['Terms', '3 terms · dates you can edit'],
            ['Fee items', 'Tuition, lunch, transport'],
          ].map(([k, v]) => (
            <p key={k} className="caption-5 flex justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5"><span className="text-ink-soft">{k}</span><span className="caption-3 text-right">{v}</span></p>
          ))}
        </div>
      </div>
    );
  if (step === 3)
    return (
      <ul className="space-y-1.5">
        {[
          { n: 'Peter Otieno', r: 'Class teacher', s: 'Joined', tone: 'ok' as Tone },
          { n: 'Lucy Kamau', r: 'Bursar', s: 'Invited', tone: 'brand' as Tone },
          { n: 'John Mutiso', r: 'Bus driver', s: 'Joined', tone: 'ok' as Tone },
          { n: '142 parents', r: 'Invite links ready', s: 'Consent', tone: 'warn' as Tone },
        ].map((p) => (
          <li key={p.n} className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-1.5">
            <Avatar name={p.n} size={22} />
            <span className="min-w-0 flex-1">
              <span className="caption-3 block truncate">{p.n}</span>
              <span className="caption-5 block truncate text-ink-faint">{p.r}</span>
            </span>
            <Pill tone={p.tone}>{p.s}</Pill>
          </li>
        ))}
      </ul>
    );
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-2">
        <QrCode className="h-4 w-4 text-brand" />
        <span className="caption-4 flex-1">Staff clock in at the gate</span>
        <span className="caption-3 tabular-nums">13/15</span>
      </div>
      <div className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-2">
        <Lesson className="h-4 w-4 text-brand" />
        <span className="caption-4 flex-1">Registers taken</span>
        <span className="caption-3 tabular-nums">5/7</span>
      </div>
      <div className="rounded-lg bg-navy p-2.5 text-white">
        <p className="caption-3 flex items-center gap-1.5"><AlertTriangle weight="fill" className="h-3.5 w-3.5 text-amber-300" /> 4 learners need a call today</p>
        <p className="caption-5 mt-1 text-navy-400">Evidence: 6 absences in 10 days · Owner: class teachers</p>
      </div>
    </div>
  );
}

// ───── Institution mock: vocabulary swaps per type
export type Institution = {
  key: string;
  label: string;
  name: string;
  period: string;
  people: string;
  vocab: { people: string; staff: string; calendar: string; group: string };
  groups: { g: string; v: number }[];
  extras: { t: string; d: string }[];
};
export function InstitutionMock({ inst }: { inst: Institution }) {
  return (
    <div key={inst.key} className="lp-swap p-3 text-left sm:p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="caption-5 text-ink-faint">{inst.period}</p>
          <p className="title-4 truncate font-semibold">{inst.name}</p>
        </div>
        <Pill tone="ok"><Users className="h-3 w-3" /> {inst.people}</Pill>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-[1.2fr_1fr]">
        <div className="rounded-xl bg-white p-2.5 shadow-card">
          <p className="caption-4 text-ink-soft">Attendance today by {inst.vocab.group}</p>
          <ul className="mt-2 space-y-2">
            {inst.groups.map((g) => (
              <li key={g.g}>
                <div className="flex justify-between gap-2">
                  <span className="caption-4 truncate">{g.g}</span>
                  <span className={clsx('caption-3 tabular-nums', g.v < 85 ? 'text-warn' : 'text-ink')}>{g.v}%</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-sunken">
                  <div className={clsx('h-full rounded-full transition-[width] duration-700 ease-out', g.v < 85 ? 'bg-warn' : 'bg-brand')} style={{ width: `${g.v}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
        <ul className="space-y-1.5">
          {inst.extras.map((e) => (
            <li key={e.t} className="rounded-xl bg-white p-2.5 shadow-card">
              <span className="caption-3 block">{e.t}</span>
              <span className="caption-5 block text-ink-faint">{e.d}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ───── Floating chips for the hero scene
export function FloatChip({ icon, title, sub, tone = 'brand' }: { icon: ReactNode; title: string; sub: string; tone?: Tone }) {
  return (
    <div className="flex items-center gap-2.5 rounded-2xl bg-white p-3 pr-4 text-left text-ink shadow-pop ring-1 ring-navy/5">
      <span className={clsx('rounded-xl p-2 [&>svg]:h-4 [&>svg]:w-4', tone === 'ok' ? 'bg-growth-soft text-growth' : tone === 'warn' ? 'bg-warn/10 text-warn' : 'bg-brand-soft text-brand')}>{icon}</span>
      <span className="min-w-0">
        <span className="caption-3 block whitespace-nowrap">{title}</span>
        <span className="caption-5 block whitespace-nowrap text-ink-faint">{sub}</span>
      </span>
    </div>
  );
}

