import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Logo } from '../components/ui';

/**
 * Privacy policy, terms of service and data processing agreement.
 * Written for the Kenya Data Protection Act, 2019 and its 2021 regulations. Fill in the
 * operator's legal name and contact once the company details are final (OPERATOR below).
 */
const OPERATOR = {
  /** Registered legal name of the company that runs Owlbrain. */
  name: 'the Owlbrain operator',
  /** Privacy contact. Until set, people are pointed to their school and the in-app help. */
  email: null as string | null,
};
const VERSION = 'Version 1.0 · effective 8 December 2026';

const contact = () =>
  OPERATOR.email ? (
    <a className="font-semibold text-brand underline" href={`mailto:${OPERATOR.email}`}>{OPERATOR.email}</a>
  ) : (
    <>your school’s administrator, who will pass your request to us</>
  );

type Section = { id: string; title: string; body: ReactNode };

const PRIVACY: Section[] = [
  {
    id: 'who',
    title: 'Who we are and our role',
    body: (
      <>
        <p>Owlbrain is school management software used by schools, colleges and universities. Each institution that uses Owlbrain decides what records it keeps and why. Under the Kenya Data Protection Act, 2019 (“the Act”) the institution is the <b>data controller</b> for its learners’, guardians’ and staff records, and {OPERATOR.name} is its <b>data processor</b>: we store and process those records only on the institution’s instructions.</p>
        <p>For the accounts of the people who register an institution, and for running and securing the service itself, we act as a data controller.</p>
      </>
    ),
  },
  {
    id: 'what',
    title: 'What we process',
    body: (
      <ul>
        <li><b>Learners:</b> name, admission and UPI/NEMIS numbers, gender, date of birth, class, attendance, assessment results and report cards, homework, fees and payments, transport, meals, boarding, health visits and medical alerts the school records, library loans.</li>
        <li><b>Guardians:</b> name, phone, email, relationship, consents given, messages sent to and from the school, payments made.</li>
        <li><b>Staff:</b> name, contacts, job and employment details, TSC number, attendance and clock-in times, leave, teaching allocations, and, where the school uses payroll, salary, statutory numbers (KRA PIN, NSSF, SHA) and the last four digits of bank or M-Pesa accounts. Full account numbers are never stored.</li>
        <li><b>Account and security data:</b> email, a securely hashed password, one-time sign-in codes (hashed, valid 10 minutes), trusted-device records, sign-in times, IP address and an audit log of sensitive actions.</li>
      </ul>
    ),
  },
  {
    id: 'children',
    title: 'Children’s data',
    body: (
      <>
        <p>Most learners are children. Section 33 of the Act requires consent from a parent or guardian, given in the child’s best interests. Owlbrain records each guardian’s consent per purpose (school records, parent portal, SMS, photos, AI assistance) with a full history, and a school must confirm it holds this consent before importing learner records in bulk.</p>
        <p>Learners using the student portal see only their own records. Learner-level data is never shared between schools and never used for advertising.</p>
      </>
    ),
  },
  {
    id: 'why',
    title: 'Why we process it (lawful basis)',
    body: (
      <ul>
        <li>To provide the school management service the institution has contracted for (contract, and the school’s own lawful basis such as its legal duties under the Basic Education Act).</li>
        <li>With consent, for optional purposes such as the parent portal, SMS updates, photos and AI assistance. Consent can be withdrawn at any time through the school.</li>
        <li>For legitimate interests: keeping the service secure, preventing fraud, fixing faults and improving the product using aggregated, non-identifying statistics.</li>
        <li>To meet legal obligations, for example tax records of subscription payments.</li>
      </ul>
    ),
  },
  {
    id: 'sharing',
    title: 'Who else sees it',
    body: (
      <>
        <p>We never sell personal data. We use these service providers (sub-processors) only to run Owlbrain:</p>
        <ul>
          <li><b>Supabase</b>: database hosting, where all records are stored, encrypted at rest.</li>
          <li><b>Vercel</b>: application hosting and request logs.</li>
          <li><b>Google (Gmail) or Resend</b>: sending sign-in codes, invitations and school emails.</li>
          <li><b>Africa’s Talking</b>: SMS, when the school turns SMS on.</li>
          <li><b>Safaricom (M-Pesa Daraja)</b>: fee and subscription payments, when used.</li>
          <li><b>Anthropic</b>: the optional AI assistant, only when the school turns it on and only with the records needed to answer the question asked. Anthropic does not use this data to train its models.</li>
        </ul>
        <p>Some providers store data outside Kenya. We transfer data abroad only with the safeguards required by sections 48–50 of the Act and the Data Protection (General) Regulations, 2021: contractual protections, encryption in transit and at rest, and providers bound by comparable data protection law. We will tell schools before adding a new sub-processor.</p>
        <p>Owlbrain Network (schools connecting with each other) is off by default. When a school opts in, only its public profile, posts its staff choose to publish and anonymised aggregates are shared. Learner-level data never leaves the school.</p>
        <p>We disclose data to authorities only when the law requires it, and we tell the school unless the law forbids that.</p>
      </>
    ),
  },
  {
    id: 'security',
    title: 'How we protect it',
    body: (
      <ul>
        <li>Every school’s data is separated at the database level (row-level security), not only in the application.</li>
        <li>Staff see only what their role permits. Sensitive actions are written to an audit log the school can read.</li>
        <li>Passwords and sign-in codes are stored only as hashes. A new device must confirm a code sent by email, and two-step sign-in is available for every account.</li>
        <li>All traffic is encrypted (HTTPS). Payment card and full bank details are never stored.</li>
        <li>If a breach puts people at real risk, we inform the affected school without delay so that it and we can notify the Office of the Data Protection Commissioner within 72 hours (section 43) and inform the people affected.</li>
      </ul>
    ),
  },
  {
    id: 'retention',
    title: 'How long we keep it',
    body: (
      <>
        <p>Records are kept for as long as the school keeps its Owlbrain account and needs them for the purpose collected, including records it must keep by law (for example academic and financial records). When a school leaves Owlbrain it can export its data; we then delete it within 90 days, except backups, which expire within a further 30 days, and anything we must keep by law.</p>
        <p>One-time codes expire after 10 minutes; trusted-device records after 180 days of non-use.</p>
      </>
    ),
  },
  {
    id: 'rights',
    title: 'Your rights',
    body: (
      <>
        <p>Under section 26 of the Act you can ask to be informed about how your data is used, to access it, to correct or delete it, to object to its processing, and to receive it in a portable format. A parent or guardian can exercise these rights for their child.</p>
        <p>Because the school controls its records, please make requests to the school first. We help the school respond within the time limits in the Act. You can also contact {contact()}.</p>
        <p>If you are not satisfied, you may complain to the <b>Office of the Data Protection Commissioner</b> (odpc.go.ke).</p>
      </>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to this policy',
    body: <p>We will tell schools in Owlbrain at least 30 days before a material change takes effect. The version and date are at the top of this page.</p>,
  },
];

const TERMS: Section[] = [
  {
    id: 'agreement',
    title: 'The agreement',
    body: <p>These terms are an agreement between {OPERATOR.name} and the institution that registers for Owlbrain. The person who registers confirms they are authorised to act for the institution. Staff, guardians and learners use Owlbrain under their institution’s account and its rules.</p>,
  },
  {
    id: 'service',
    title: 'The service',
    body: (
      <>
        <p>Owlbrain provides attendance, academics, assessments, fees, communication, campus operations, HR and payroll, analytics and related tools. Features depend on the plan. Integrations such as M-Pesa, SMS and email are shown as live only when connected and verified.</p>
        <p>We aim to keep Owlbrain available at all times and to give notice of planned maintenance, but we do not guarantee uninterrupted service. Offline registers on the mobile app sync when the connection returns.</p>
      </>
    ),
  },
  {
    id: 'trial',
    title: 'Trial, fees and payment',
    body: (
      <ul>
        <li>New institutions get a 30-day free trial.</li>
        <li>After the trial, plans are billed per term at the price shown in Plan &amp; billing or agreed in writing. Prices include VAT where applicable.</li>
        <li>Invoices can be paid by M-Pesa or bank transfer. If an invoice is unpaid 14 days after its due date, Owlbrain shows reminders; it never deletes data or blocks exports for late payment.</li>
        <li>Fees collected from parents through Owlbrain go to the school’s own M-Pesa till, Paybill or bank account. Owlbrain does not hold the school’s money.</li>
      </ul>
    ),
  },
  {
    id: 'responsibilities',
    title: 'The institution’s responsibilities',
    body: (
      <ul>
        <li>Keep records accurate and obtain the consents the law requires, including guardian consent for children’s data.</li>
        <li>Give each person access suited to their role, and remove access when someone leaves.</li>
        <li>Keep passwords private and tell us promptly about any suspected unauthorised access.</li>
        <li>Check statutory payroll rates (PAYE, NSSF, SHIF, Housing Levy) before approving payroll. Owlbrain provides configurable defaults, not tax advice.</li>
        <li>Not use Owlbrain to send unlawful, abusive or unsolicited bulk messages.</li>
      </ul>
    ),
  },
  {
    id: 'data',
    title: 'Your data',
    body: <p>The institution owns its data. It can export it at any time, including after its subscription ends, for 90 days. Our handling of personal data is set out in the Privacy policy and the Data processing agreement, which form part of these terms.</p>,
  },
  {
    id: 'ai',
    title: 'AI features',
    body: <p>AI features are optional and off unless the institution turns them on. AI suggestions can be wrong; staff remain responsible for decisions about learners and staff. AI never makes automated decisions with legal or similarly significant effects (section 35 of the Act).</p>,
  },
  {
    id: 'liability',
    title: 'Liability',
    body: <p>Nothing in these terms limits liability that cannot be limited under Kenyan law. Otherwise, our total liability in any 12 months is limited to the fees the institution paid in that period, and neither party is liable for indirect losses.</p>,
  },
  {
    id: 'ending',
    title: 'Ending the agreement',
    body: <p>The institution can stop using Owlbrain at any time; paid terms are not refunded part-way. We may suspend an account that seriously breaches these terms after giving notice, except where immediate action is needed to protect people or the service.</p>,
  },
  {
    id: 'law',
    title: 'Law and disputes',
    body: <p>These terms are governed by the laws of Kenya. The parties will first try to settle any dispute by negotiation; failing that, the courts of Kenya have jurisdiction.</p>,
  },
];

const DPA: Section[] = [
  {
    id: 'scope',
    title: 'Scope',
    body: <p>This agreement applies when {OPERATOR.name} (“processor”) processes personal data on behalf of an institution (“controller”) under the Owlbrain terms, as required by section 42 of the Kenya Data Protection Act, 2019.</p>,
  },
  {
    id: 'instructions',
    title: 'Processing only on instructions',
    body: <p>The processor processes the controller’s personal data only to provide Owlbrain as configured by the controller, and as the law requires. The categories of people and data are listed in the Privacy policy.</p>,
  },
  {
    id: 'confidentiality',
    title: 'Confidentiality and security',
    body: <p>People who can access controller data are bound by confidentiality. The processor maintains the measures described under “How we protect it” in the Privacy policy, including tenant isolation, encryption, access control and audit logging.</p>,
  },
  {
    id: 'subprocessors',
    title: 'Sub-processors',
    body: <p>The controller authorises the sub-processors listed in the Privacy policy. The processor will give 30 days’ notice of a new sub-processor, during which the controller may object, and stays responsible for its sub-processors.</p>,
  },
  {
    id: 'assistance',
    title: 'Helping the controller',
    body: <p>The processor helps the controller answer data subject requests, carry out data protection impact assessments and meet its obligations to the Data Commissioner, including breach notification. It notifies the controller of a personal data breach without undue delay.</p>,
  },
  {
    id: 'transfers',
    title: 'Transfers outside Kenya',
    body: <p>Data stored or processed outside Kenya is protected by the safeguards in sections 48–50 of the Act and the 2021 General Regulations.</p>,
  },
  {
    id: 'end',
    title: 'End of processing',
    body: <p>When the agreement ends, the controller can export its data for 90 days; the processor then deletes it, including from backups within a further 30 days, unless the law requires it to be kept.</p>,
  },
  {
    id: 'audit',
    title: 'Information and audits',
    body: <p>On reasonable request the processor provides the information needed to show compliance with this agreement, and allows audits on reasonable notice, at most once a year unless required by the Data Commissioner.</p>,
  },
];

const DOCS = {
  privacy: { title: 'Privacy policy', lead: 'How Owlbrain handles the personal data of learners, guardians and staff.', sections: PRIVACY },
  terms: { title: 'Terms of service', lead: 'The agreement between Owlbrain and the institutions that use it.', sections: TERMS },
  dpa: { title: 'Data processing agreement', lead: 'What Owlbrain commits to as the processor of each school’s data.', sections: DPA },
} as const;

export function LegalPage() {
  const { doc } = useParams();
  const key = (doc && doc in DOCS ? doc : 'privacy') as keyof typeof DOCS;
  const d = DOCS[key];
  return (
    <div className="min-h-screen bg-surface-sunken px-4 py-8">
      <div className="mx-auto max-w-3xl">
        <Link to="/" aria-label="Owlbrain home" className="inline-block rounded-xl"><Logo /></Link>
        <nav className="mt-6 flex flex-wrap gap-2" aria-label="Legal documents">
          {(Object.keys(DOCS) as (keyof typeof DOCS)[]).map((k) => (
            <Link key={k} to={`/legal/${k}`} className={clsx('rounded-full px-3 py-1.5 text-sm font-semibold', k === key ? 'bg-navy text-white' : 'bg-white text-ink-soft hover:text-ink')}>
              {DOCS[k].title}
            </Link>
          ))}
        </nav>
        <main id="main" className="card mt-4 p-6 sm:p-10">
          <p className="eyebrow text-brand">Legal</p>
          <h1 className="heading-4 mt-2">{d.title}</h1>
          <p className="body-6 mt-2 text-ink-soft">{d.lead}</p>
          <p className="caption-5 mt-1 text-ink-faint">{VERSION}</p>
          <ol className="mt-6 space-y-1 border-y border-surface-line py-4 text-sm">
            {d.sections.map((s, i) => (
              <li key={s.id}><a href={`#${s.id}`} className="text-ink-soft hover:text-brand">{i + 1}. {s.title}</a></li>
            ))}
          </ol>
          <div className="legal mt-6 space-y-8">
            {d.sections.map((s, i) => (
              <section key={s.id} id={s.id} className="scroll-mt-6">
                <h2 className="text-lg font-semibold">{i + 1}. {s.title}</h2>
                <div className="body-6 mt-2 space-y-3 text-ink-soft [&_b]:text-ink [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-2">{s.body}</div>
              </section>
            ))}
          </div>
          <div className="mt-10 border-t border-surface-line pt-6">
            <Link to="/" className="text-sm font-semibold text-brand hover:underline">← Back to Owlbrain</Link>
          </div>
        </main>
      </div>
    </div>
  );
}
