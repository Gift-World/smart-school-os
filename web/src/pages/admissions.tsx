import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Printer, PaperPlaneTilt, Student, ShareNetwork, GearSix, Confetti, IdentificationCard, FileText, ChatCircleText, CalendarPlus, Envelope, Kanban, ListBullets } from '@phosphor-icons/react';
import { CheckCircle2, Phone, Plus, Search, Clock, Users, ChevronRight, Lock, ArrowRight, Sparkles } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, ApiError, fieldError } from '../lib/api';
import { useTerms, termsFor } from '../lib/terms';
import { fmtDate, fmtLongDate, fmtMoney, timeAgo } from '../lib/format';
import { Alert, Avatar, Badge, Button, Card, CopyField, EmptyState, ErrorState, Field, Input, Logo, Modal, PageHeader, Select, Skeleton, Spinner, Stat, Toggle, useToast, type Tone } from '../components/ui';

/**
 * Admissions.
 *   ApplyPage (/apply/:slug): a warm, school-branded public application form, phone first.
 *   AdmissionsPage (/app/admissions): the staff pipeline (board on desktop, list on phones),
 *   applicant drawer with interview, offer letter, guardian messages, notes and one-click enrolment.
 */

// ════════════════ Types & words
type Status = 'submitted' | 'reviewing' | 'interview_scheduled' | 'offered' | 'accepted' | 'enrolled' | 'waitlisted' | 'rejected' | 'withdrawn';
const STATUS: Record<Status, { label: string; tone: Tone; dot: string }> = {
  submitted: { label: 'New', tone: 'neutral', dot: 'bg-navy/30' },
  reviewing: { label: 'Reviewing', tone: 'brand', dot: 'bg-brand' },
  interview_scheduled: { label: 'Interview', tone: 'warn', dot: 'bg-amber-500' },
  offered: { label: 'Offered', tone: 'ok', dot: 'bg-growth' },
  accepted: { label: 'Accepted', tone: 'ok', dot: 'bg-growth' },
  enrolled: { label: 'Enrolled', tone: 'ok', dot: 'bg-growth' },
  waitlisted: { label: 'Waitlisted', tone: 'warn', dot: 'bg-amber-300' },
  rejected: { label: 'Not offered', tone: 'bad', dot: 'bg-red-400' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral', dot: 'bg-navy/20' },
};
const ACTION_LABEL: Partial<Record<Status, string>> = {
  reviewing: 'Start review', offered: 'Make offer', accepted: 'Mark accepted', waitlisted: 'Waitlist', rejected: 'Not offered', withdrawn: 'Withdraw',
};
const BOARD: { key: string; title: string; statuses: Status[] }[] = [
  { key: 'new', title: 'New', statuses: ['submitted'] },
  { key: 'reviewing', title: 'Reviewing', statuses: ['reviewing'] },
  { key: 'interview', title: 'Interview', statuses: ['interview_scheduled'] },
  { key: 'offered', title: 'Offered', statuses: ['offered'] },
  { key: 'accepted', title: 'Accepted', statuses: ['accepted'] },
  { key: 'enrolled', title: 'Enrolled', statuses: ['enrolled'] },
  { key: 'closed', title: 'Waitlist & closed', statuses: ['waitlisted', 'rejected', 'withdrawn'] },
];
const RELATIONSHIPS = [['mother', 'Mother'], ['father', 'Father'], ['guardian', 'Guardian'], ['grandparent', 'Grandparent'], ['sponsor', 'Sponsor'], ['other', 'Other']] as const;

interface Row {
  id: string; reference: string; intakeYear: number; levelId: string | null; levelName: string; programme: string | null; firstName: string; lastName: string; gender: string | null;
  guardianName: string; guardianPhone: string; status: Status; source: 'online' | 'walk_in'; createdAt: string; statusChangedAt: string; interviewAt: string | null;
  interviewLocation: string | null; studentId: string | null; previousSchool: string | null; daysInStage: number; noteCount: number;
}
interface Stats {
  intakeYear: number; years: number[]; open: boolean; total: number; byStatus: Record<Status, number>; byLevel: { level: string; total: number; byStatus: Partial<Record<Status, number>> }[];
  conversionRate: number | null; offerAcceptanceRate: number | null; avgDaysToDecision: number | null; medianDaysToDecision: number | null; interviewsThisWeek: number; newThisWeek: number; waitingOverAWeek: number;
}
interface SettingsData {
  settings: { isOpen: boolean; intakeYear: number; levelIds: string[]; programmes: string[]; requiredDocuments: string[]; feeNote: string | null; closesOn: string | null; intro: string | null };
  levels: { id: string; name: string }[]; programmeSuggestions: string[]; publicUrl: string; applyPath: string;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const fullName = (r: { firstName: string; lastName: string }) => `${r.firstName} ${r.lastName}`;
const what = (r: { levelName: string; programme: string | null }) => (r.programme ? `${r.programme} · ${r.levelName}` : r.levelName);

// ════════════════ Public application page
interface PublicInfo {
  open: boolean;
  school: { name: string; slug: string; type: string; motto: string | null; logoUrl: string | null; primaryColor: string; phone: string | null; email: string | null; region: string | null };
  intakeYear: number | null; levels?: { id: string; name: string }[]; programmes?: string[]; requiredDocuments?: string[]; feeNote?: string | null; closesOn?: string | null; intro?: string | null; closedOn?: string | null;
}
const emptyForm = () => ({
  levelId: '', programme: '', firstName: '', lastName: '', otherNames: '', gender: '' as '' | 'female' | 'male', dateOfBirth: '', previousSchool: '', previousLevel: '',
  guardian: { fullName: '', phone: '', email: '', relationship: 'mother' },
  documents: [] as { name: string; url: string }[],
  note: '',
  consents: { core_records: false, sms_notifications: true, parent_portal: true, photos: false },
  website: '',
});

function Section({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="card p-5 sm:p-6">
      <div className="mb-4 flex items-start gap-3">
        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white" style={{ background: 'var(--school)' }}>{n}</span>
        <div>
          <h2 className="title-2 font-semibold">{title}</h2>
          {hint && <p className="caption-5 mt-0.5 text-ink-soft">{hint}</p>}
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

export function ApplyPage() {
  const { slug = '' } = useParams();
  const { data, error, loading } = useApi<PublicInfo>(`/public/admissions/${encodeURIComponent(slug)}`);
  const [form, setForm] = useState(emptyForm);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ reference: string; learner: string; level: string; programme: string | null; intakeYear: number; confirmationSent: boolean } | null>(null);
  const t = termsFor(data?.school.type);

  useEffect(() => {
    if (data?.school) document.title = `Apply to ${data.school.name} · Owlbrain`;
  }, [data?.school]);
  useEffect(() => {
    // One link field per required document, ready to fill.
    if (data?.requiredDocuments && form.documents.length === 0) setForm((f) => ({ ...f, documents: data.requiredDocuments!.map((name) => ({ name, url: '' })) }));
    if (data?.levels?.length === 1 && !form.levelId) setForm((f) => ({ ...f, levelId: data.levels![0].id }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const set = (patch: Partial<ReturnType<typeof emptyForm>>) => setForm((f) => ({ ...f, ...patch }));
  const setG = (patch: Partial<ReturnType<typeof emptyForm>['guardian']>) => setForm((f) => ({ ...f, guardian: { ...f.guardian, ...patch } }));
  const fe = (n: string) => fieldError(err, n);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const missing: Record<string, string[]> = {};
    if (!form.levelId) missing.levelId = [`Choose a ${t.level}`];
    if (data?.programmes?.length && !form.programme) missing.programme = ['Choose a programme'];
    if (form.firstName.trim().length < 2) missing.firstName = ['Enter the first name'];
    if (form.lastName.trim().length < 2) missing.lastName = ['Enter the last name'];
    if (!form.gender) missing.gender = ['Choose one'];
    if (form.guardian.fullName.trim().length < 3) missing['guardian.fullName'] = ['Enter your full name'];
    if (form.guardian.phone.replace(/\D/g, '').length < 9) missing['guardian.phone'] = ['Enter a mobile number'];
    if (!form.consents.core_records) missing.consents = ['Please agree so the school can keep this application'];
    if (Object.keys(missing).length) {
      setErr(new ApiError(422, 'A few details are missing. They are highlighted below.', missing));
      document.getElementById(Object.keys(missing)[0])?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const payload = {
        ...form,
        gender: form.gender,
        programme: form.programme || undefined,
        documents: form.documents.filter((d) => d.url.trim()).map((d) => ({ name: d.name.trim() || 'Document', url: d.url.trim() })),
      };
      setDone(await api.post(`/public/admissions/${encodeURIComponent(slug)}/apply`, payload));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };

  const color = data?.school.primaryColor ?? '#2563eb';
  const shell = (children: ReactNode) => (
    <div className="min-h-screen bg-surface-sunken" style={{ ['--school' as any]: color }}>
      <header className="text-white" style={{ background: color }}>
        <div className="mx-auto max-w-2xl px-4 pb-16 pt-6 sm:px-6">
          <div className="flex items-center gap-3">
            {data?.school.logoUrl ? <img src={data.school.logoUrl} alt="" className="h-10 w-10 rounded-xl bg-white object-contain p-1" /> : <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-white/15"><Student weight="fill" className="h-6 w-6" /></span>}
            <div className="min-w-0">
              <p className="truncate text-base font-semibold">{data?.school.name ?? 'Admissions'}</p>
              {data?.school.motto && <p className="truncate text-xs text-white/80">{data.school.motto}</p>}
            </div>
          </div>
          {data?.open && !done && (
            <div className="mt-8 animate-rise">
              <p className="eyebrow text-white/80">Admissions {data.intakeYear}</p>
              <h1 className="heading-4 mt-2 text-white">Apply for a place</h1>
              <p className="body-5 mt-2 max-w-lg text-white/85">{data.intro ?? `Tell us about your ${t.learner}. It takes about five minutes, and you will get a reference number straight away.`}</p>
              <div className="mt-4 flex flex-wrap gap-2 text-xs font-semibold">
                {data.closesOn && <span className="rounded-full bg-white/15 px-3 py-1">Closes {fmtLongDate(data.closesOn)}</span>}
                <span className="rounded-full bg-white/15 px-3 py-1">{data.levels?.map((l) => l.name).join(' · ')}</span>
              </div>
            </div>
          )}
        </div>
      </header>
      <main id="main" className="mx-auto -mt-10 max-w-2xl px-4 pb-16 sm:px-6">{children}</main>
      <footer className="flex items-center justify-center gap-2 pb-10 text-xs text-ink-faint">Admissions by <Logo className="scale-75" /></footer>
    </div>
  );

  if (loading && !data) return shell(<div className="card space-y-3 p-6"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>);
  if (error) return shell(<div className="card p-6"><EmptyState icon={<Lock />} title="We couldn’t open this page" description={error.message} /></div>);
  if (!data) return null;

  if (!data.open)
    return shell(
      <div className="card p-6 text-center sm:p-10">
        <div className="mx-auto mb-4 inline-flex rounded-2xl bg-sky-soft p-3 text-brand"><Clock className="h-7 w-7" /></div>
        <h1 className="heading-5">Online applications are closed</h1>
        <p className="body-6 mx-auto mt-2 max-w-md text-ink-soft">
          {data.closedOn ? `Applications closed on ${fmtLongDate(data.closedOn)}.` : `${data.school.name} is not taking applications online right now.`} You can still contact the school office.
        </p>
        <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
          {data.school.phone && <a href={`tel:${data.school.phone}`} className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-white"><Phone className="h-4 w-4" /> Call {data.school.phone}</a>}
          {data.school.email && <a href={`mailto:${data.school.email}`} className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-surface-line bg-white px-4 text-sm font-semibold"><Envelope className="h-4 w-4" /> Email the school</a>}
        </div>
      </div>,
    );

  if (done)
    return shell(
      <div className="card animate-rise overflow-hidden">
        <div className="p-6 text-center sm:p-10">
          <div className="mx-auto mb-4 inline-flex rounded-full bg-growth-soft p-4 text-growth"><Confetti weight="duotone" className="h-9 w-9" /></div>
          <h1 className="heading-5">Application received</h1>
          <p className="body-5 mx-auto mt-2 max-w-md text-ink-soft">Thank you. {data.school.name} has {done.learner}’s application for {done.programme ? `${done.programme} (${done.level})` : done.level}, {done.intakeYear}.</p>
          <div className="mx-auto mt-6 max-w-xs rounded-2xl border border-dashed border-surface-line bg-surface-sunken p-4">
            <p className="caption-3 text-ink-soft">Your reference number</p>
            <p className="mt-1 font-mono text-2xl font-bold tracking-wide text-ink">{done.reference}</p>
            <button className="mt-2 text-xs font-semibold text-brand hover:underline" onClick={() => navigator.clipboard?.writeText(done.reference)}>Copy</button>
          </div>
        </div>
        <div className="border-t border-surface-line bg-surface-sunken/60 p-6 sm:px-10">
          <p className="title-3 font-semibold">What happens next</p>
          <ol className="mt-3 space-y-3">
            {[
              done.confirmationSent ? 'We have sent a confirmation by SMS' + (form.guardian.email ? ' and email.' : '.') : 'Keep your reference number: you chose not to get SMS updates.',
              'The admissions team reviews every application, usually within a week.',
              `If shortlisted, you will be invited for a short interview or visit${data.requiredDocuments?.length ? `. Bring: ${data.requiredDocuments.join(', ')}` : ''}.`,
            ].map((s, i) => (
              <li key={i} className="flex gap-3"><span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-xs font-bold ring-1 ring-surface-line">{i + 1}</span><span className="body-6 text-ink-soft">{s}</span></li>
            ))}
          </ol>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row">
            <Button variant="secondary" onClick={() => { setDone(null); setForm({ ...emptyForm(), guardian: form.guardian, consents: form.consents, documents: (data.requiredDocuments ?? []).map((name) => ({ name, url: '' })) }); window.scrollTo({ top: 0 }); }}>
              <Plus className="h-4 w-4" /> Apply for another child
            </Button>
            {data.school.phone && <a href={`tel:${data.school.phone}`} className="inline-flex h-10 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink"><Phone className="h-4 w-4" /> {data.school.phone}</a>}
          </div>
        </div>
      </div>,
    );

  const e = err as Error | null;
  return shell(
    <form onSubmit={submit} className="space-y-4" noValidate>
      {e && <div className="animate-rise"><Alert tone="bad">{e.message}</Alert></div>}

      <Section n={1} title={`The ${t.learner}`} hint="As written on the birth certificate.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" error={fe('firstName')}><Input id="firstName" value={form.firstName} onChange={(x) => set({ firstName: x.target.value })} autoComplete="off" error={fe('firstName')} /></Field>
          <Field label="Surname" error={fe('lastName')}><Input id="lastName" value={form.lastName} onChange={(x) => set({ lastName: x.target.value })} autoComplete="off" error={fe('lastName')} /></Field>
          <Field label="Other names (optional)"><Input value={form.otherNames} onChange={(x) => set({ otherNames: x.target.value })} /></Field>
          <Field label="Date of birth (optional)" error={fe('dateOfBirth')}><Input type="date" value={form.dateOfBirth} onChange={(x) => set({ dateOfBirth: x.target.value })} /></Field>
        </div>
        <div id="gender">
          <span className="label">Gender</span>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Gender">
            {(['female', 'male'] as const).map((g) => (
              <button key={g} type="button" role="radio" aria-checked={form.gender === g} onClick={() => set({ gender: g })}
                className={clsx('h-11 rounded-xl border text-sm font-semibold transition duration-300 ease-out', form.gender === g ? 'border-transparent text-white shadow-sm' : 'border-surface-line bg-white text-ink hover:border-ink/20')}
                style={form.gender === g ? { background: color } : undefined}>
                {g === 'female' ? 'Girl' : 'Boy'}
              </button>
            ))}
          </div>
          {fe('gender') && <p className="caption-4 mt-1 text-bad">{fe('gender')}</p>}
        </div>
        {!!data.programmes?.length && (
          <Field label="Programme" error={fe('programme')}>
            <Select id="programme" value={form.programme} onChange={(x) => set({ programme: x.target.value })} error={fe('programme')}>
              <option value="">Choose a programme…</option>
              {data.programmes.map((p) => <option key={p}>{p}</option>)}
            </Select>
          </Field>
        )}
        <div id="levelId">
          <span className="label">{t.Level} applying for, {data.intakeYear}</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {data.levels!.map((l) => (
              <button key={l.id} type="button" onClick={() => set({ levelId: l.id })} aria-pressed={form.levelId === l.id}
                className={clsx('min-h-11 rounded-xl border px-3 py-2 text-sm font-semibold transition duration-300 ease-out', form.levelId === l.id ? 'border-transparent text-white shadow-sm' : 'border-surface-line bg-white hover:border-ink/20')}
                style={form.levelId === l.id ? { background: color } : undefined}>
                {l.name}
              </button>
            ))}
          </div>
          {fe('levelId') && <p className="caption-4 mt-1 text-bad">{fe('levelId')}</p>}
        </div>
      </Section>

      <Section n={2} title="Current or previous school" hint="Leave blank if this is their first school.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="School name"><Input value={form.previousSchool} onChange={(x) => set({ previousSchool: x.target.value })} /></Field>
          <Field label={`${t.Level} completed`}><Input value={form.previousLevel} onChange={(x) => set({ previousLevel: x.target.value })} placeholder={data.school.type === 'university' || data.school.type === 'tvet' ? 'e.g. Form 4 (KCSE)' : 'e.g. Grade 6'} /></Field>
        </div>
      </Section>

      <Section n={3} title={`You, the ${t.guardian === 'sponsor' ? 'sponsor or parent' : 'parent or guardian'}`} hint="We use this to send you updates about the application.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your full name" error={fe('guardian.fullName')}><Input id="guardian.fullName" value={form.guardian.fullName} onChange={(x) => setG({ fullName: x.target.value })} autoComplete="name" error={fe('guardian.fullName')} /></Field>
          <Field label="Relationship">
            <Select value={form.guardian.relationship} onChange={(x) => setG({ relationship: x.target.value })}>
              {RELATIONSHIPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Mobile number" error={fe('guardian.phone')} hint="We send updates by SMS.">
            <Input id="guardian.phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0712 345 678" value={form.guardian.phone} onChange={(x) => setG({ phone: x.target.value })} error={fe('guardian.phone')} />
          </Field>
          <Field label="Email (optional)" error={fe('guardian.email')}>
            <Input type="email" inputMode="email" autoComplete="email" value={form.guardian.email} onChange={(x) => setG({ email: x.target.value })} error={fe('guardian.email')} />
          </Field>
        </div>
      </Section>

      <Section n={4} title="Documents" hint="Optional now: paste a link (Google Drive, OneDrive, Dropbox) or bring the originals to the interview.">
        {form.documents.map((d, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[minmax(0,180px)_1fr]">
            <Input aria-label="Document name" value={d.name} onChange={(x) => set({ documents: form.documents.map((o, j) => (j === i ? { ...o, name: x.target.value } : o)) })} />
            <Input aria-label={`Link to ${d.name || 'document'}`} type="url" inputMode="url" placeholder="https://" value={d.url} onChange={(x) => set({ documents: form.documents.map((o, j) => (j === i ? { ...o, url: x.target.value } : o)) })} error={fe(`documents.${i}.url`)} />
          </div>
        ))}
        {fe('documents') && <p className="caption-4 text-bad">{fe('documents')}</p>}
        {form.documents.length < 10 && (
          <button type="button" className="inline-flex items-center gap-1.5 text-sm font-semibold hover:underline" style={{ color }} onClick={() => set({ documents: [...form.documents, { name: '', url: '' }] })}>
            <Plus className="h-4 w-4" /> Add another link
          </button>
        )}
        {data.feeNote && <Alert tone="brand">{data.feeNote}</Alert>}
        <Field label="Anything else we should know? (optional)">
          <textarea className="input min-h-[88px]" value={form.note} maxLength={1000} onChange={(x) => set({ note: x.target.value })} placeholder="e.g. a sibling at the school, special needs, transport" />
        </Field>
      </Section>

      <Section n={5} title="Your consent" hint="Kenya Data Protection Act 2019: you choose what the school may do with this information.">
        <div id="consents" className="space-y-4">
          <Toggle checked={form.consents.core_records} onChange={(v) => set({ consents: { ...form.consents, core_records: v } })} label="Keep this application on record (required)" description={`${data.school.name} stores these details to process the application and, if admitted, the ${t.learner}’s school records.`} />
          <Toggle checked={form.consents.sms_notifications} onChange={(v) => set({ consents: { ...form.consents, sms_notifications: v } })} label="Send me updates by SMS and email" description="Interview invitations, offers and reminders. You can stop them at any time." />
          <Toggle checked={form.consents.parent_portal} onChange={(v) => set({ consents: { ...form.consents, parent_portal: v } })} label="Invite me to the parent portal if admitted" description="See attendance, fees and reports on your phone." />
          <Toggle checked={form.consents.photos} onChange={(v) => set({ consents: { ...form.consents, photos: v } })} label="Photos in school publications" description="Newsletters and noticeboards only. Never sold or shared with advertisers." />
          {fe('consents') && <p className="caption-4 text-bad">{fe('consents')}</p>}
        </div>
      </Section>

      {/* Honeypot: hidden from people and screen readers. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={(x) => set({ website: x.target.value })} /></label>
      </div>

      <div className="sticky bottom-0 -mx-4 border-t border-surface-line bg-white/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:rounded-2xl sm:border-0 sm:bg-transparent sm:p-0">
        <button type="submit" disabled={busy} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl text-base font-semibold text-white shadow-sm transition duration-300 ease-out hover:-translate-y-px hover:shadow-lift disabled:opacity-60" style={{ background: color }}>
          {busy ? 'Sending…' : <>Submit application <ArrowRight className="h-4 w-4" /></>}
        </button>
        <p className="caption-5 mt-2 text-center text-ink-faint">No payment is taken online.</p>
      </div>
    </form>,
  );
}

// ════════════════ Staff: pipeline
export function AdmissionsPage() {
  const t = useTerms();
  const toast = useToast();
  const stats = useApi<Stats>('/admissions/stats');
  const settings = useApi<SettingsData>('/admissions/settings');
  const [filters, setFilters] = useState<{ q: string; levelId: string; status: '' | Status }>({ q: '', levelId: '', status: '' });
  const qs = new URLSearchParams(Object.entries({ ...filters, intakeYear: String(stats.data?.intakeYear ?? '') }).filter(([, v]) => v)).toString();
  const list = useApi<Row[]>(stats.data ? `/admissions/applications${qs ? `?${qs}` : ''}` : null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [modal, setModal] = useState<null | 'settings' | 'new'>(null);
  const [view, setView] = useState<'board' | 'list'>('board');

  const reloadAll = () => {
    stats.reload();
    list.reload();
  };

  if (stats.error) return <ErrorState error={stats.error} onRetry={stats.reload} />;
  if (!stats.data) return <Spinner />;
  const s = stats.data;
  const rows = list.data ?? [];
  const offersOut = s.byStatus.offered;
  const shareUrl = settings.data?.publicUrl;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={`Admissions ${s.intakeYear}`}
        title="Admissions"
        description={s.open ? 'Applications are open. Share your link with families.' : 'Online applications are closed. Open them in Settings.'}
        actions={
          <>
            {shareUrl && (
              <Button variant="secondary" onClick={async () => { await navigator.clipboard?.writeText(shareUrl); toast('Application link copied'); }}>
                <ShareNetwork className="h-4 w-4" /> Copy apply link
              </Button>
            )}
            <Button variant="secondary" onClick={() => setModal('settings')}><GearSix className="h-4 w-4" /> Settings</Button>
            <Button onClick={() => setModal('new')}><Plus className="h-4 w-4" /> Walk-in</Button>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Applications" value={s.total} sub={s.newThisWeek ? `${s.newThisWeek} new this week` : 'None new this week'} icon={<FileText />} />
        <Stat label="Interviews this week" value={s.interviewsThisWeek} icon={<CalendarPlus />} />
        <Stat label="Offers waiting" value={offersOut} sub={s.offerAcceptanceRate != null ? `${s.offerAcceptanceRate}% of offers accepted` : undefined} icon={<Envelope />} />
        <Stat label="Conversion" value={s.conversionRate != null ? `${s.conversionRate}%` : '—'} sub="Accepted or enrolled" tone={s.conversionRate != null && s.conversionRate >= 30 ? 'ok' : undefined} icon={<Student />} />
        {/* Fifth figure only where a row of five fits; phones keep a tidy 2×2. */}
        <div className="hidden lg:block [&>div]:h-full"><Stat label="Days to decision" value={s.avgDaysToDecision ?? '—'} sub={s.medianDaysToDecision != null ? `Median ${s.medianDaysToDecision}` : 'Average'} tone={s.avgDaysToDecision != null && s.avgDaysToDecision > 14 ? 'warn' : undefined} icon={<Clock />} /></div>
      </div>

      {s.waitingOverAWeek > 0 && (
        <button className="flex w-full items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left transition duration-300 ease-out hover:shadow-pop" onClick={() => setFilters({ ...filters, status: 'submitted' })}>
          <Sparkles className="h-5 w-5 shrink-0 text-amber-600" />
          <span className="body-5 flex-1 text-amber-900"><strong>{s.waitingOverAWeek} {s.waitingOverAWeek === 1 ? 'family has' : 'families have'} waited over a week</strong> without hearing back. A quick “we’re reviewing” keeps them with you.</span>
          <ChevronRight className="h-4 w-4 text-amber-700" />
        </button>
      )}

      <ByLevelCard stats={s} levelLabel={t.Level} />

      <div className="card p-3 sm:p-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <Input aria-label="Search applicants" placeholder="Search name, reference or phone" className="pl-9" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
          </div>
          <Select aria-label={t.Level} className="sm:w-48" value={filters.levelId} onChange={(e) => setFilters({ ...filters, levelId: e.target.value })}>
            <option value="">Every {t.level}</option>
            {settings.data?.levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
          <div className="hidden rounded-xl bg-navy/5 p-1 xl:flex" role="tablist" aria-label="View">
            {(['board', 'list'] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)} className={clsx('inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition duration-300 ease-out', view === v ? 'bg-white text-ink shadow-sm' : 'text-ink-soft hover:text-ink')}>
                {v === 'board' ? <Kanban className="h-4 w-4" /> : <ListBullets className="h-4 w-4" />} {v === 'board' ? 'Board' : 'List'}
              </button>
            ))}
          </div>
        </div>
        <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
          <Chip active={!filters.status} onClick={() => setFilters({ ...filters, status: '' })}>All <span className="tabular-nums opacity-70">{s.total}</span></Chip>
          {(Object.keys(STATUS) as Status[]).map((k) => (
            <Chip key={k} active={filters.status === k} onClick={() => setFilters({ ...filters, status: filters.status === k ? '' : k })}>
              <span className={clsx('h-2 w-2 rounded-full', STATUS[k].dot)} /> {STATUS[k].label} <span className="tabular-nums opacity-70">{s.byStatus[k] ?? 0}</span>
            </Chip>
          ))}
        </div>
      </div>

      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <div className="grid gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40" />)}</div>
      ) : rows.length === 0 ? (
        <div className="card">
          <EmptyState icon={<Users />} title={s.total ? 'No applicants match' : 'No applications yet'} description={s.total ? 'Try another search or status.' : 'Share your application link with families, or record a walk-in.'}
            action={shareUrl ? <Button variant="secondary" onClick={async () => { await navigator.clipboard?.writeText(shareUrl); toast('Application link copied'); }}>Copy apply link</Button> : undefined} />
        </div>
      ) : (
        <>
          <div className={clsx(view === 'board' ? 'hidden xl:block' : 'hidden')}>
            <Board rows={rows} onOpen={setOpenId} />
          </div>
          <div className={clsx(view === 'board' ? 'xl:hidden' : '')}>
            <ApplicantList rows={rows} onOpen={setOpenId} />
          </div>
        </>
      )}

      {openId && <ApplicantDrawer id={openId} onClose={() => setOpenId(null)} onChanged={reloadAll} />}
      {settings.data && <SettingsModal open={modal === 'settings'} data={settings.data} onClose={() => setModal(null)} onSaved={() => { settings.reload(); stats.reload(); }} />}
      {settings.data && <WalkInModal open={modal === 'new'} levels={settings.data.levels} onClose={() => setModal(null)} onSaved={(id) => { reloadAll(); setOpenId(id); }} />}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} aria-pressed={active} className={clsx('inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-semibold transition duration-300 ease-out', active ? 'bg-navy text-white' : 'bg-navy/5 text-ink-soft hover:bg-navy/10 hover:text-ink')}>
      {children}
    </button>
  );
}

function ByLevelCard({ stats, levelLabel }: { stats: Stats; levelLabel: string }) {
  if (!stats.byLevel.length) return null;
  const groups: { key: string; label: string; statuses: Status[]; cls: string }[] = [
    { key: 'new', label: 'New & reviewing', statuses: ['submitted', 'reviewing'], cls: 'bg-brand/40' },
    { key: 'interview', label: 'Interview', statuses: ['interview_scheduled'], cls: 'bg-amber-400' },
    { key: 'won', label: 'Offered, accepted, enrolled', statuses: ['offered', 'accepted', 'enrolled'], cls: 'bg-growth' },
    { key: 'closed', label: 'Waitlist & closed', statuses: ['waitlisted', 'rejected', 'withdrawn'], cls: 'bg-navy/15' },
  ];
  const max = Math.max(...stats.byLevel.map((l) => l.total));
  return (
    <Card title={`Where are this year’s applicants, by ${levelLabel.toLowerCase()}?`} subtitle={`${stats.total} applications for ${stats.intakeYear}`}>
      <div className="space-y-3 p-5">
        {stats.byLevel.map((l) => (
          <div key={l.level} className="grid grid-cols-[minmax(0,7rem)_1fr_2rem] items-center gap-3 sm:grid-cols-[minmax(0,12rem)_1fr_2.5rem]">
            <span className="body-5 truncate" title={l.level}>{l.level}</span>
            <div className="flex h-3 overflow-hidden rounded-full bg-navy/5" style={{ width: `${Math.max(8, (100 * l.total) / max)}%` }}>
              {groups.map((g) => {
                const n = g.statuses.reduce((a, st) => a + (l.byStatus[st] ?? 0), 0);
                return n ? <span key={g.key} className={g.cls} style={{ width: `${(100 * n) / l.total}%` }} title={`${g.label}: ${n}`} /> : null;
              })}
            </div>
            <span className="text-right text-sm font-semibold tabular-nums">{l.total}</span>
          </div>
        ))}
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
          {groups.map((g) => <span key={g.key} className="caption-5 inline-flex items-center gap-1.5 text-ink-soft"><span className={clsx('h-2 w-2 rounded-full', g.cls)} /> {g.label}</span>)}
        </div>
      </div>
    </Card>
  );
}

function AppCard({ r, onOpen }: { r: Row; onOpen: (id: string) => void }) {
  const soon = r.interviewAt && r.status === 'interview_scheduled';
  const stale = r.status === 'submitted' && r.daysInStage > 7;
  return (
    <button onClick={() => onOpen(r.id)} className="card group block w-full p-3 text-left transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop focus-visible:ring-4 focus-visible:ring-brand/20">
      <div className="flex items-start gap-2.5">
        <Avatar name={fullName(r)} size={32} />
        <div className="min-w-0 flex-1">
          <p className="body-5 truncate font-semibold">{fullName(r)}</p>
          <p className="caption-5 truncate text-ink-soft">{what(r)}</p>
        </div>
      </div>
      {soon && (
        <p className="caption-4 mt-2 flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-1 text-amber-800"><CalendarPlus className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{when(r.interviewAt!)}</span></p>
      )}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="caption-5 font-mono text-ink-faint">{r.reference}</span>
        <span className={clsx('caption-5', stale ? 'font-semibold text-warn' : 'text-ink-faint')}>{r.daysInStage === 0 ? 'Today' : `${r.daysInStage}d`}</span>
      </div>
    </button>
  );
}

function Board({ rows, onOpen }: { rows: Row[]; onOpen: (id: string) => void }) {
  return (
    <div className="grid grid-cols-7 gap-3">
      {BOARD.map((col) => {
        const items = rows.filter((r) => col.statuses.includes(r.status));
        return (
          <div key={col.key} className="min-w-0 rounded-2xl bg-navy/[0.03] p-2">
            <div className="flex items-center justify-between px-1.5 pb-2 pt-1">
              <span className="caption-3 font-semibold text-ink">{col.title}</span>
              <span className="caption-4 rounded-full bg-white px-2 py-0.5 tabular-nums text-ink-soft ring-1 ring-surface-line">{items.length}</span>
            </div>
            <div className="max-h-[70vh] space-y-2 overflow-y-auto">
              {items.map((r) => <AppCard key={r.id} r={r} onOpen={onOpen} />)}
              {items.length === 0 && <p className="caption-5 px-2 py-6 text-center text-ink-faint">Nobody here</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ApplicantList({ rows, onOpen }: { rows: Row[]; onOpen: (id: string) => void }) {
  return (
    <div className="card overflow-hidden">
      <ul className="divide-y divide-surface-line">
        {rows.map((r) => (
          <li key={r.id}>
            <button onClick={() => onOpen(r.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left transition duration-300 ease-out hover:bg-surface-sunken">
              <Avatar name={fullName(r)} size={36} />
              <span className="min-w-0 flex-1">
                <span className="body-5 block truncate font-semibold">{fullName(r)}</span>
                <span className="caption-5 block truncate text-ink-soft">
                  {what(r)}{r.status === 'interview_scheduled' && r.interviewAt ? ` · ${when(r.interviewAt)}` : ` · ${timeAgo(r.createdAt)}`}
                </span>
              </span>
              <Badge tone={STATUS[r.status].tone} className="shrink-0">{STATUS[r.status].label}</Badge>
              <ChevronRight className="hidden h-4 w-4 shrink-0 text-ink-faint sm:block" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ════════════════ Applicant drawer
interface Detail {
  id: string; reference: string; intakeYear: number; levelId: string | null; levelName: string; programme: string | null; firstName: string; lastName: string; otherNames: string | null;
  gender: string | null; dateOfBirth: string | null; previousSchool: string | null; previousLevel: string | null;
  guardian: { fullName: string; phone: string; email: string | null; relationship: string };
  documents: { name: string; url: string }[]; consents: Record<string, boolean>; note: string | null; source: string; status: Status; statusLabel: string;
  statusChangedAt: string; createdAt: string; interview: { at: string; label: string; location: string | null; panel: string | null } | null;
  offerText: string | null; offeredAt: string | null; enrolledAt: string | null; student: { id: string; admissionNo: string; name: string } | null;
  next: Status[]; canMessage: boolean; requiredDocuments: string[]; feeNote: string | null; school: { name: string; phone: string | null; email: string | null };
  events: { id: string; kind: string; body: string; fromStatus: string | null; toStatus: string | null; createdAt: string; author: string | null }[];
  messages: { id: string; channel: string; to: string; body: string; status: string; createdAt: string }[];
  classes: { id: string; name: string; matchesLevel: boolean; capacity: number | null; learners: number }[];
  feeStructure: { id: string; name: string; total: number; dueDate: string | null } | null;
}

function ApplicantDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const { data: d, error, reload } = useApi<Detail>(`/admissions/applications/${id}`);
  const [panel, setPanel] = useState<null | 'interview' | 'offer' | 'enrol' | 'message'>(null);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const refresh = () => {
    reload();
    onChanged();
  };
  const move = async (status: Status) => {
    if (status === 'offered' && !d?.offerText) return setPanel('offer');
    setBusy(status);
    try {
      const r = await api.post<{ notified: { sms: boolean; email: boolean; skipped?: string } | null }>(`/admissions/applications/${id}/status`, { status, notify });
      toast(`${STATUS[status].label}${r.notified?.sms ? ' · guardian told by SMS' : r.notified?.skipped ? ' · no message (no consent)' : ''}`);
      refresh();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const addNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!note.trim()) return;
    setBusy('note');
    try {
      await api.post(`/admissions/applications/${id}/notes`, { body: note });
      setNote('');
      reload();
    } catch (err) {
      toast((err as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };

  const title = d ? fullName(d) : 'Applicant';
  return (
    <Modal open onClose={onClose} title={title} wide>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !d ? (
        <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-32" /><Skeleton className="h-24" /></div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <Avatar name={title} size={52} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
                <span className="caption-4 font-mono text-ink-soft">{d.reference}</span>
                {d.source === 'walk_in' && <Badge>Walk-in</Badge>}
              </div>
              <p className="body-5 mt-1 font-semibold">{d.programme ? `${d.programme} · ` : ''}{d.levelName}, {d.intakeYear}</p>
              <p className="caption-5 text-ink-soft">Applied {fmtDate(d.createdAt, { day: 'numeric', month: 'short', year: 'numeric' })} · {STATUS[d.status].label.toLowerCase()} since {fmtDate(d.statusChangedAt)}</p>
            </div>
          </div>

          {d.student ? (
            <Alert tone="ok" title={`Enrolled: admission number ${d.student.admissionNo}`}>
              <Link to={`/app/students/${d.student.id}`} className="font-semibold text-brand hover:underline">Open {d.student.name}’s profile</Link>
            </Alert>
          ) : d.next.length > 0 && (
            <div className="rounded-2xl bg-surface-sunken p-3">
              <p className="caption-3 mb-2 text-ink-soft">Next step</p>
              <div className="flex flex-wrap gap-2">
                {d.next.includes('enrolled') && <Button size="sm" onClick={() => setPanel('enrol')}><Student className="h-4 w-4" /> Enrol</Button>}
                {d.next.includes('interview_scheduled') && <Button size="sm" variant={d.next.includes('enrolled') ? 'secondary' : 'primary'} onClick={() => setPanel('interview')}><CalendarPlus className="h-4 w-4" /> {d.status === 'interview_scheduled' ? 'Reschedule' : 'Schedule interview'}</Button>}
                {d.next.includes('offered') && <Button size="sm" variant="secondary" onClick={() => setPanel('offer')}><Envelope className="h-4 w-4" /> Make offer</Button>}
                {d.next.filter((s) => !['enrolled', 'interview_scheduled', 'offered'].includes(s)).map((s) => (
                  <Button key={s} size="sm" variant={s === 'rejected' || s === 'withdrawn' ? 'ghost' : 'secondary'} loading={busy === s} onClick={() => move(s)}>{ACTION_LABEL[s] ?? STATUS[s].label}</Button>
                ))}
              </div>
              <label className="mt-3 flex items-center gap-2 text-xs text-ink-soft">
                <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand))]" checked={notify && d.canMessage} disabled={!d.canMessage} onChange={(e) => setNotify(e.target.checked)} />
                {d.canMessage ? `Tell ${d.guardian.fullName.split(' ')[0]} by SMS${d.guardian.email ? ' and email' : ''}` : 'The guardian did not agree to SMS updates: call them instead'}
              </label>
            </div>
          )}

          {d.interview && (
            <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
              <CalendarPlus className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
              <div className="min-w-0">
                <p className="body-5 font-semibold text-amber-900">Interview {d.interview.label}</p>
                <p className="caption-5 text-amber-800">{[d.interview.location, d.interview.panel && `Panel: ${d.interview.panel}`].filter(Boolean).join(' · ') || 'No room or panel set'}</p>
              </div>
            </div>
          )}

          {panel === 'interview' && <InterviewForm d={d} onDone={() => { setPanel(null); refresh(); }} onCancel={() => setPanel(null)} />}
          {panel === 'offer' && <OfferForm d={d} onDone={() => { setPanel(null); refresh(); }} onCancel={() => setPanel(null)} />}
          {panel === 'enrol' && <EnrolForm d={d} learner={t.learner} onDone={() => { setPanel(null); refresh(); }} onCancel={() => setPanel(null)} />}
          {panel === 'message' && <MessageForm d={d} onDone={() => { setPanel(null); reload(); }} onCancel={() => setPanel(null)} />}

          <div className="grid gap-4 sm:grid-cols-2">
            <InfoBlock icon={<IdentificationCard />} title={t.Learner}>
              <Dl rows={[
                ['Full name', [d.firstName, d.otherNames, d.lastName].filter(Boolean).join(' ')],
                ['Gender', d.gender === 'female' ? 'Female' : d.gender === 'male' ? 'Male' : '—'],
                ['Date of birth', d.dateOfBirth ? fmtDate(d.dateOfBirth, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'],
                ['Previous school', [d.previousSchool, d.previousLevel].filter(Boolean).join(' · ') || '—'],
              ]} />
            </InfoBlock>
            <InfoBlock icon={<Users />} title={t.Guardian}>
              <Dl rows={[
                ['Name', `${d.guardian.fullName} (${d.guardian.relationship})`],
                ['Phone', <a key="p" href={`tel:${d.guardian.phone}`} className="font-semibold text-brand hover:underline">{d.guardian.phone}</a>],
                ['Email', d.guardian.email ? <a key="e" href={`mailto:${d.guardian.email}`} className="break-all text-brand hover:underline">{d.guardian.email}</a> : '—'],
              ]} />
              {d.canMessage && !d.student && <Button size="sm" variant="secondary" className="mt-3" onClick={() => setPanel('message')}><ChatCircleText className="h-4 w-4" /> Message</Button>}
            </InfoBlock>
          </div>

          <InfoBlock icon={<FileText />} title="Documents and consent">
            {d.documents.length ? (
              <ul className="space-y-1">{d.documents.map((doc, i) => <li key={i}><a href={doc.url} target="_blank" rel="noopener noreferrer nofollow" className="body-6 font-medium text-brand hover:underline">{doc.name}</a></li>)}</ul>
            ) : (
              <p className="body-6 text-ink-soft">No links shared{d.requiredDocuments.length ? `. Ask for: ${d.requiredDocuments.join(', ')}.` : '.'}</p>
            )}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {[['core_records', 'Records'], ['sms_notifications', 'SMS updates'], ['parent_portal', 'Parent portal'], ['photos', 'Photos']].map(([k, l]) => (
                <Badge key={k} tone={d.consents[k] ? 'ok' : 'neutral'}>{d.consents[k] ? '✓' : '✕'} {l}</Badge>
              ))}
            </div>
            {d.note && <p className="body-6 mt-3 rounded-xl bg-surface-sunken p-3 text-ink-soft">“{d.note}”</p>}
          </InfoBlock>

          {d.offerText && (
            <InfoBlock icon={<Envelope />} title="Offer letter" action={<Button size="sm" variant="secondary" onClick={() => printLetter(d)}><Printer className="h-4 w-4" /> Print</Button>}>
              <p className="body-6 line-clamp-4 whitespace-pre-line text-ink-soft">{d.offerText}</p>
              {d.status === 'offered' && <button className="mt-2 text-sm font-semibold text-brand hover:underline" onClick={() => setPanel('offer')}>Edit letter</button>}
            </InfoBlock>
          )}

          <InfoBlock icon={<ChatCircleText />} title="Notes and history">
            <form onSubmit={addNote} className="flex gap-2">
              <Input aria-label="Add a note" placeholder="Add a note for the admissions team" value={note} onChange={(e) => setNote(e.target.value)} />
              <Button type="submit" variant="secondary" loading={busy === 'note'} disabled={!note.trim()}>Add</Button>
            </form>
            <ol className="mt-4 space-y-3">
              {d.events.map((ev) => (
                <li key={ev.id} className="flex gap-3">
                  <span className={clsx('mt-1.5 h-2 w-2 shrink-0 rounded-full', ev.kind === 'note' ? 'bg-sky' : ev.toStatus ? STATUS[ev.toStatus as Status]?.dot ?? 'bg-navy/20' : 'bg-navy/20')} />
                  <div className="min-w-0">
                    <p className={clsx('body-6', ev.kind === 'note' ? 'text-ink' : 'text-ink-soft')}>{ev.body}</p>
                    <p className="caption-5 text-ink-faint">{ev.author ?? (ev.kind === 'status' && !ev.fromStatus ? 'Online form' : 'Owlbrain')} · {timeAgo(ev.createdAt)}</p>
                  </div>
                </li>
              ))}
            </ol>
            {d.messages.length > 0 && (
              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-semibold text-ink-soft hover:text-ink">{d.messages.length} message{d.messages.length === 1 ? '' : 's'} sent to the guardian</summary>
                <ul className="mt-2 space-y-2">
                  {d.messages.map((m) => (
                    <li key={m.id} className="rounded-xl bg-surface-sunken p-3">
                      <p className="caption-4 text-ink-soft">{m.channel.toUpperCase()} · {m.status} · {timeAgo(m.createdAt)}</p>
                      <p className="body-6 mt-1 line-clamp-3 whitespace-pre-line">{m.body}</p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </InfoBlock>
        </div>
      )}
    </Modal>
  );
}

function InfoBlock({ icon, title, action, children }: { icon: ReactNode; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-surface-line p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="title-3 flex items-center gap-2 font-semibold"><span className="text-brand [&>svg]:h-4 [&>svg]:w-4">{icon}</span>{title}</p>
        {action}
      </div>
      {children}
    </div>
  );
}

function Dl({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="space-y-2">
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[6.5rem_1fr] gap-2">
          <dt className="caption-5 text-ink-faint">{k}</dt>
          <dd className="body-6 min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="animate-rise rounded-2xl border-2 border-brand/20 bg-brand-soft/40 p-4">
      <p className="title-2 mb-3 font-semibold">{title}</p>
      {children}
    </div>
  );
}

function InterviewForm({ d, onDone, onCancel }: { d: Detail; onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  const [date, setDate] = useState(d.interview ? d.interview.at.slice(0, 10) : tomorrow);
  const [time, setTime] = useState(d.interview ? new Date(d.interview.at).toTimeString().slice(0, 5) : '09:00');
  const [location, setLocation] = useState(d.interview?.location ?? '');
  const [panel, setPanel] = useState(d.interview?.panel ?? '');
  const [notify, setNotify] = useState(d.canMessage);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ label: string }>(`/admissions/applications/${d.id}/interview`, { at: `${date}T${time}`, location, panel, notify });
      toast(`Interview set for ${r.label}`);
      onDone();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title={d.interview ? 'Move the interview' : 'Schedule an interview'}>
      <form onSubmit={submit} className="space-y-3" noValidate>
        {err instanceof Error && !fieldError(err, 'at') && <Alert tone="bad">{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" error={fieldError(err, 'at')}><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Time"><Input type="time" value={time} step={900} onChange={(e) => setTime(e.target.value)} /></Field>
        </div>
        <Field label="Where"><Input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Principal’s office" /></Field>
        <Field label="Panel (optional)"><Input value={panel} onChange={(e) => setPanel(e.target.value)} placeholder="e.g. Deputy Principal and class teacher" /></Field>
        {d.canMessage && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand))]" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Send the invitation to {d.guardian.fullName.split(' ')[0]}</label>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={busy}>Save interview</Button></div>
      </form>
    </Panel>
  );
}

function OfferForm({ d, onDone, onCancel }: { d: Detail; onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const [text, setText] = useState(d.offerText ?? '');
  const [notify, setNotify] = useState(d.canMessage);
  const [err, setErr] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!d.offerText) api.get<{ text: string }>(`/admissions/applications/${d.id}/offer-draft`).then((r) => setText(r.text)).catch(() => {});
  }, [d.id, d.offerText]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/admissions/applications/${d.id}/offer`, { offerText: text, notify });
      toast(d.status === 'offered' ? 'Offer letter updated' : `Offer made to ${d.firstName}`);
      onDone();
    } catch (e2) {
      setErr(e2 as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title={d.status === 'offered' ? 'Edit the offer letter' : `Offer ${d.firstName} a place`}>
      <form onSubmit={submit} className="space-y-3" noValidate>
        {err && <Alert tone="bad">{err.message}</Alert>}
        {!text ? <Skeleton className="h-64" /> : <textarea aria-label="Offer letter" className="input min-h-[280px] font-[inherit] leading-relaxed" value={text} onChange={(e) => setText(e.target.value)} />}
        {d.canMessage && d.status !== 'offered' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand))]" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Send the good news by SMS{d.guardian.email ? ' and the letter by email' : ''}</label>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button type="button" variant="secondary" disabled={!text} onClick={() => printLetter({ ...d, offerText: text })}><Printer className="h-4 w-4" /> Print</Button>
          <Button type="submit" loading={busy} disabled={text.length < 40}>{d.status === 'offered' ? 'Save letter' : 'Make offer'}</Button>
        </div>
      </form>
    </Panel>
  );
}

function EnrolForm({ d, learner, onDone, onCancel }: { d: Detail; learner: string; onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const matching = d.classes.filter((c) => c.matchesLevel);
  const [classId, setClassId] = useState(matching[0]?.id ?? d.classes[0]?.id ?? '');
  const [admissionNo, setAdmissionNo] = useState('');
  const [invoice, setInvoice] = useState(!!d.feeStructure);
  const [notify, setNotify] = useState(d.canMessage);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ studentId: string; admissionNo: string; className: string; guardianReused: boolean; invoice: { invoiceNo: string; amount: number } | null; invoiceNote: string | null } | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      setResult(await api.post(`/admissions/applications/${d.id}/enrol`, { classId, admissionNo, createInvoice: invoice, notify }));
      toast(`${d.firstName} is enrolled`);
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  if (result)
    return (
      <Panel title={`${d.firstName} is enrolled 🎉`}>
        <ul className="body-6 space-y-1.5">
          <li className="flex gap-2"><CheckCircle2 weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> {fullName(d)} joined {result.className}, admission number <strong>{result.admissionNo}</strong>.</li>
          <li className="flex gap-2"><CheckCircle2 weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> {result.guardianReused ? `${d.guardian.fullName} was already on file (a sibling), so we linked them.` : `${d.guardian.fullName} was added as the primary guardian, with their consent choices.`}</li>
          <li className="flex gap-2"><CheckCircle2 weight="fill" className={clsx('mt-0.5 h-4 w-4 shrink-0', result.invoice ? 'text-growth' : 'text-ink-faint')} /> {result.invoice ? `Invoice ${result.invoice.invoiceNo} for ${fmtMoney(result.invoice.amount)} issued.` : result.invoiceNote ?? 'No invoice created.'}</li>
        </ul>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onDone}>Close</Button>
          <Link to={`/app/students/${result.studentId}`} className="inline-flex h-10 items-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-white">Open profile <ArrowRight className="h-4 w-4" /></Link>
        </div>
      </Panel>
    );
  return (
    <Panel title={`Enrol ${d.firstName}`}>
      <form onSubmit={submit} className="space-y-3" noValidate>
        <p className="body-6 text-ink-soft">Creates the {learner} record, links {d.guardian.fullName.split(' ')[0]} as guardian (re-using the record if a sibling is already here) and copies the consent choices from the form.</p>
        {err instanceof Error && !fieldError(err, 'admissionNo') && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Class">
          <Select value={classId} onChange={(e) => setClassId(e.target.value)}>
            {matching.length > 0 && <optgroup label={`${d.levelName}`}>{matching.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.learners}{c.capacity ? `/${c.capacity}` : ''} {learner}s</option>)}</optgroup>}
            <optgroup label="Other classes">{d.classes.filter((c) => !c.matchesLevel).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
          </Select>
        </Field>
        <Field label="Admission number" hint="Leave blank to use the next number." error={fieldError(err, 'admissionNo')}><Input value={admissionNo} onChange={(e) => setAdmissionNo(e.target.value)} placeholder="Automatic" /></Field>
        <Toggle checked={invoice} onChange={setInvoice} disabled={!d.feeStructure} label="Issue this term’s invoice"
          description={d.feeStructure ? `${d.feeStructure.name}: ${fmtMoney(d.feeStructure.total)}` : 'No fee structure matches this class this term.'} />
        {d.canMessage && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[rgb(var(--brand))]" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Send a welcome SMS with the admission number</label>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={busy} disabled={!classId}>Enrol {d.firstName}</Button></div>
      </form>
    </Panel>
  );
}

function MessageForm({ d, onDone, onCancel }: { d: Detail; onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const [body, setBody] = useState('');
  const [err, setErr] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const prefix = `${d.school.name}: `;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/admissions/applications/${d.id}/message`, { body });
      toast('Message sent');
      onDone();
    } catch (e2) {
      setErr(e2 as Error);
    } finally {
      setBusy(false);
    }
  };
  const len = prefix.length + body.length;
  return (
    <Panel title={`Message ${d.guardian.fullName.split(' ')[0]}`}>
      <form onSubmit={submit} className="space-y-3" noValidate>
        {err && <Alert tone="bad">{err.message}</Alert>}
        <textarea aria-label="Message" className="input min-h-[96px]" maxLength={450} value={body} onChange={(e) => setBody(e.target.value)} placeholder="e.g. Please bring the original birth certificate on Monday." autoFocus />
        <p className="caption-5 text-ink-faint">Sent by SMS{d.guardian.email ? ' and email' : ''}, starting “{prefix.trim()}”. {len} characters · {Math.max(1, Math.ceil(len / 160))} SMS</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={busy} disabled={body.trim().length < 5}><PaperPlaneTilt className="h-4 w-4" /> Send</Button></div>
      </form>
    </Panel>
  );
}

function printLetter(d: Pick<Detail, 'offerText' | 'school' | 'reference'>) {
  const w = window.open('', '_blank', 'width=800,height=900');
  if (!w || !d.offerText) return;
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  const today = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  w.document.write(`<!doctype html><html><head><title>Offer letter ${esc(d.reference)}</title><style>
    body{font:15px/1.65 Manrope,'Segoe UI',Helvetica,Arial,sans-serif;color:#101b2d;max-width:680px;margin:48px auto;padding:0 32px}
    header{border-bottom:2px solid #101b2d;padding-bottom:12px;margin-bottom:28px}h1{font-size:22px;margin:0}
    .meta{font-size:13px;color:#475569}p{margin:0 0 14px;white-space:pre-line}@page{margin:18mm}</style></head><body>
    <header><h1>${esc(d.school.name)}</h1><div class="meta">${[d.school.phone, d.school.email].filter(Boolean).map((x) => esc(x!)).join(' · ')}</div></header>
    <div class="meta" style="margin-bottom:20px">Ref: ${esc(d.reference)} · ${esc(today)}</div>
    ${d.offerText.split(/\n{2,}/).map((p, i) => `<p${i === 1 ? ' style="font-weight:700"' : ''}>${esc(p)}</p>`).join('')}
    </body></html>`);
  w.document.close();
  w.focus();
  w.print();
}

// ════════════════ Settings & walk-in
function SettingsModal({ open, data, onClose, onSaved }: { open: boolean; data: SettingsData; onClose: () => void; onSaved: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const [s, setS] = useState(data.settings);
  const [programmes, setProgrammes] = useState(data.settings.programmes.join('\n'));
  const [docs, setDocs] = useState(data.settings.requiredDocuments.join('\n'));
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setS(data.settings);
      setProgrammes(data.settings.programmes.join('\n'));
      setDocs(data.settings.requiredDocuments.join('\n'));
      setErr(null);
    }
  }, [open, data]);
  const lines = (v: string) => v.split('\n').map((x) => x.trim()).filter(Boolean);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.put('/admissions/settings', { ...s, programmes: lines(programmes), requiredDocuments: lines(docs), closesOn: s.closesOn || null });
      toast(s.isOpen ? 'Admissions are open' : 'Admissions settings saved');
      onSaved();
      onClose();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  const toggleLevel = (id: string) => setS({ ...s, levelIds: s.levelIds.includes(id) ? s.levelIds.filter((x) => x !== id) : [...s.levelIds, id] });
  const year = new Date().getFullYear();
  return (
    <Modal open={open} onClose={onClose} title="Admissions settings" wide>
      <form onSubmit={save} className="space-y-5" noValidate>
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <div className="rounded-2xl bg-surface-sunken p-4">
          <Toggle checked={s.isOpen} onChange={(v) => setS({ ...s, isOpen: v })} label="Accept applications online" description="Families apply from your public link. You can close it at any time." />
          <div className="mt-3"><CopyField value={data.publicUrl} /></div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Intake year">
            <Select value={s.intakeYear} onChange={(e) => setS({ ...s, intakeYear: Number(e.target.value) })}>
              {[year, year + 1, year + 2].map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
          </Field>
          <Field label="Closing date (optional)"><Input type="date" value={s.closesOn ?? ''} onChange={(e) => setS({ ...s, closesOn: e.target.value || null })} /></Field>
        </div>
        <div>
          <span className="label">{t.Level}s open for applications</span>
          <div className="flex flex-wrap gap-2">
            {data.levels.map((l) => (
              <button type="button" key={l.id} aria-pressed={s.levelIds.includes(l.id)} onClick={() => toggleLevel(l.id)}
                className={clsx('h-9 rounded-full px-3 text-sm font-semibold transition duration-300 ease-out', s.levelIds.includes(l.id) ? 'bg-brand text-white' : 'bg-navy/5 text-ink-soft hover:bg-navy/10')}>
                {s.levelIds.includes(l.id) && <CheckCircle2 weight="fill" className="mr-1 inline h-4 w-4 align-[-3px]" />}{l.name}
              </button>
            ))}
          </div>
          {fieldError(err, 'levelIds') && <p className="caption-4 mt-1 text-bad">{fieldError(err, 'levelIds')}</p>}
        </div>
        {(data.programmeSuggestions.length > 0 || s.programmes.length > 0) && (
          <Field label="Programmes or courses (one per line)" hint={data.programmeSuggestions.length ? `From your classes: ${data.programmeSuggestions.join(', ')}` : undefined}>
            <textarea className="input min-h-[96px]" value={programmes} onChange={(e) => setProgrammes(e.target.value)} />
          </Field>
        )}
        <Field label="Documents to bring (one per line)"><textarea className="input min-h-[88px]" value={docs} onChange={(e) => setDocs(e.target.value)} /></Field>
        <Field label="Fees note (optional)" hint="Shown on the form and in offer letters."><Input value={s.feeNote ?? ''} onChange={(e) => setS({ ...s, feeNote: e.target.value })} placeholder="e.g. No application fee. Term 1 fees are due on reporting day." /></Field>
        <Field label="Welcome message (optional)"><textarea className="input min-h-[72px]" value={s.intro ?? ''} maxLength={600} onChange={(e) => setS({ ...s, intro: e.target.value })} /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

function WalkInModal({ open, levels, onClose, onSaved }: { open: boolean; levels: { id: string; name: string }[]; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useTerms();
  const toast = useToast();
  const blank = { levelId: levels[0]?.id ?? '', firstName: '', lastName: '', gender: 'female', guardian: { fullName: '', phone: '', email: '', relationship: 'mother' }, sms: true };
  const [f, setF] = useState(blank);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) { setF(blank); setErr(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const fe = (n: string) => fieldError(err, n);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ id: string; reference: string }>('/admissions/applications', {
        levelId: f.levelId, firstName: f.firstName, lastName: f.lastName, gender: f.gender, guardian: f.guardian,
        consents: { core_records: true, sms_notifications: f.sms, parent_portal: false, photos: false },
      });
      toast(`Recorded as ${r.reference}`);
      onClose();
      onSaved(r.id);
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Record a walk-in application">
      <form onSubmit={save} className="space-y-4" noValidate>
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="First name" error={fe('firstName')}><Input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} error={fe('firstName')} autoFocus /></Field>
          <Field label="Surname" error={fe('lastName')}><Input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} error={fe('lastName')} /></Field>
          <Field label="Gender"><Select value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}><option value="female">Girl</option><option value="male">Boy</option></Select></Field>
          <Field label={t.Level}><Select value={f.levelId} onChange={(e) => setF({ ...f, levelId: e.target.value })}>{levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
        </div>
        <Field label={`${t.Guardian}’s name`} error={fe('guardian.fullName')}><Input value={f.guardian.fullName} onChange={(e) => setF({ ...f, guardian: { ...f.guardian, fullName: e.target.value } })} error={fe('guardian.fullName')} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Mobile" error={fe('guardian.phone')}><Input type="tel" value={f.guardian.phone} onChange={(e) => setF({ ...f, guardian: { ...f.guardian, phone: e.target.value } })} error={fe('guardian.phone')} /></Field>
          <Field label="Relationship"><Select value={f.guardian.relationship} onChange={(e) => setF({ ...f, guardian: { ...f.guardian, relationship: e.target.value } })}>{RELATIONSHIPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        </div>
        <Field label="Email (optional)" error={fe('guardian.email')}><Input type="email" value={f.guardian.email} onChange={(e) => setF({ ...f, guardian: { ...f.guardian, email: e.target.value } })} /></Field>
        <Toggle checked={f.sms} onChange={(v) => setF({ ...f, sms: v })} label="They agree to SMS updates" description="Ask the parent before switching this on." />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Save application</Button></div>
      </form>
    </Modal>
  );
}
