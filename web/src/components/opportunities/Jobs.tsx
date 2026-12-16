import { lazy, Suspense, useState } from 'react';
import { clsx } from 'clsx';
import { ArrowLeft, Briefcase, CheckCircle, EnvelopeSimple, FilePdf, Image as ImageIcon, Phone, Plus } from '@phosphor-icons/react';
import { Alert, Avatar, Badge, Button, Checkbox, CopyField, EmptyState, ErrorState, Field, Input, Modal, Skeleton, Spinner, useToast, type Tone } from '../ui';
import { NotReady } from '../../pages/departments';
import { longDay, pageUrl, ShareButton, shortDay, type T } from './shared';
import { anyError, Chips, LinesEditor, StateBadge } from './forms';
import { useApi } from '../../lib/hooks';
import { api, fieldError } from '../../lib/api';
import { useT, type Key } from '../../lib/i18n';
import { useAuth } from '../../lib/auth';
import { schoolToday } from '../../lib/format';
import { say } from '../../lib/say';

const AddStaffModal = lazy(() => import('../../pages/people').then((m) => ({ default: m.AddStaffModal })));

type Kind = 'permanent' | 'bom' | 'contract' | 'intern' | 'part_time' | 'casual';
interface Job {
  id: string; title: string; isTeaching: boolean; subjects: string[]; employmentType: Kind; about: string; requirements: string[]; askTsc: boolean; pay: string | null; startsOn: string | null; deadline: string | null; places: number; status: string; state: string; listed: boolean; takenDownReason: string | null;
  applicants?: number; newApplicants?: number; hired?: number;
}
type Stage = 'new' | 'shortlist' | 'interview' | 'hired' | 'declined';
interface Applicant { id: string; reference: string; name: string; phone: string; email: string | null; tscNo: string | null; meets: string[]; note: string | null; stage: Stage; notes: { by: string; at: string; text: string }[]; staffId: string | null; createdAt: string; files: { id: string; name: string; mime: string }[] }

export function JobsTab() {
  const t = useT() as T;
  const { me } = useAuth();
  const { data, error, reload } = useApi<{ available: boolean; canManage: boolean; jobs: Job[] }>('/jobs', { live: true });
  const [form, setForm] = useState<Job | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  if (!data.available) return <NotReady what="Jobs" />;
  const manage = data.canManage;
  if (open && manage) return <><Applicants jobId={open} onBack={() => { setOpen(null); reload(); }} onEdit={setForm} key={`${open}:${form ? 1 : 0}`} />{form && <JobForm job={form === 'new' ? null : form} onClose={() => setForm(null)} onSaved={() => { setForm(null); reload(); }} />}</>;
  const add = manage && <Button className="min-h-11" onClick={() => setForm('new')}><Plus className="h-4 w-4" /> Post a job</Button>;
  const share = (j: Job) => t('opp.j.shareText', { title: j.title, school: me?.institution?.name ?? '', url: pageUrl(`/jobs/${j.id}`) });
  return (
    <div>
      {data.jobs.length === 0 ? (
        <div className="card"><EmptyState icon={<Briefcase />} title={manage ? 'No jobs posted yet' : 'No open jobs right now'} description={manage ? 'Post one in a minute. People apply on their phone and you see them all here.' : 'When the school is looking for someone, you will see it here.'} action={add} /></div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p className="body-6 max-w-xl text-ink-soft">{manage ? 'Applying is always free. Never ask anyone for money.' : 'Do you know someone who would be good at this? Share it with them.'}</p>{add}</div>
          <ul className="grid gap-4 md:grid-cols-2">
            {data.jobs.map((j) => (
              <li key={j.id} className="card flex flex-col p-5">
                <div className="flex items-start justify-between gap-2"><p className="title-3 font-semibold">{j.title}</p>{manage && <StateBadge state={j.state} />}</div>
                <p className="body-6 mt-1 text-ink-soft">{[t(`opp.j.t.${j.employmentType}` as Key), j.places > 1 && t('opp.j.places', { count: j.places }), j.deadline && t('opp.until', { date: shortDay(j.deadline) })].filter(Boolean).join(' · ')}</p>
                {!manage && j.requirements.length > 0 && <ul className="body-6 mt-2 list-disc space-y-0.5 pl-5 text-ink-soft">{j.requirements.map((r) => <li key={r}>{r}</li>)}</ul>}
                <div className="mt-auto space-y-2 pt-4">
                  {manage ? (
                    <Button variant={j.newApplicants ? 'primary' : 'secondary'} className="min-h-11 w-full" onClick={() => setOpen(j.id)}>{j.applicants ? `${j.applicants} applied${j.newApplicants ? `, ${j.newApplicants} new` : ''}` : j.state === 'draft' ? 'Open the draft' : 'Nobody has applied yet'}</Button>
                  ) : <ShareButton t={t} text={share(j)} />}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {form && <JobForm job={form === 'new' ? null : form} onClose={() => setForm(null)} onSaved={(id) => { setForm(null); reload(); setOpen(id); }} />}
    </div>
  );
}

// ───── Post a job
interface Role { title: string; teaching?: boolean; type: Kind; tsc?: boolean; needs: string[] }
const GOOD = 'Certificate of good conduct';
const ID = 'National ID';
const ROLES: Role[] = [
  { title: 'Teacher', teaching: true, type: 'bom', tsc: true, needs: ['TSC number', 'Bachelor of Education', GOOD, '2 years’ experience'] },
  { title: 'Student teacher', teaching: true, type: 'intern', tsc: true, needs: ['TSC number', 'Teaching certificate', GOOD] },
  { title: 'Bursar', type: 'permanent', needs: ['CPA or Diploma in Accounting', '2 years’ experience', GOOD] },
  { title: 'School secretary', type: 'permanent', needs: ['Computer skills', 'Certificate in secretarial studies', GOOD] },
  { title: 'School nurse', type: 'contract', needs: ['Nursing Council licence', 'First aid certificate', GOOD] },
  { title: 'Cook', type: 'contract', needs: ['Food handler’s certificate', '1 year’s experience', ID] },
  { title: 'Driver', type: 'contract', needs: ['Driving licence for a school bus', 'PSV badge', GOOD, '3 years’ experience'] },
  { title: 'House parent', type: 'contract', needs: ['Experience caring for children', GOOD, 'Able to live at school'] },
  { title: 'Security guard', type: 'contract', needs: [ID, GOOD, 'Guard training certificate'] },
  { title: 'Cleaner', type: 'casual', needs: [ID, GOOD] },
];
const TOP_ROLES: Role[] = [{ title: 'Lecturer', teaching: true, type: 'contract', needs: ['Master’s degree', 'Teaching experience', 'Professional registration', GOOD] }, { title: 'Tutor', teaching: true, type: 'part_time', needs: ['Bachelor’s degree', 'Teaching experience', GOOD] }, ...ROLES.slice(2)];
const MORE = ['ICT skills', 'Good Kiswahili and English', '2 years’ experience', 'Two referees', GOOD];

function JobForm({ job: j, onClose, onSaved }: { job: Job | null; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useT() as T;
  const toast = useToast();
  const { me } = useAuth();
  const roles = ['university', 'college', 'tvet'].includes(me?.institution?.type ?? '') ? TOP_ROLES : ROLES;
  const [f, setF] = useState({
    title: j?.title ?? '', isTeaching: j?.isTeaching ?? false, subjects: (j?.subjects ?? []).join(', '), employmentType: j?.employmentType ?? ('' as Kind | ''), about: j?.about ?? '', requirements: j?.requirements ?? ([] as string[]), askTsc: j?.askTsc ?? false, pay: j?.pay ?? '', startsOn: j?.startsOn ?? '', deadline: j?.deadline ?? '', places: String(j?.places ?? 1), listed: j?.listed ?? true, tellStaff: !j,
  });
  const [role, setRole] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState('');
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const fe = (k: string) => fieldError(err, k);
  const r = roles.find((x) => x.title === role);
  const open = j?.status === 'open';
  const pick = (title: string) => {
    const x = roles.find((y) => y.title === title)!;
    setRole(title);
    set({ title, isTeaching: !!x.teaching, employmentType: x.type, askTsc: !!x.tsc, requirements: x.needs });
  };
  const save = async (publish: boolean) => {
    setBusy(publish ? 'p' : 'd');
    setErr(null);
    try {
      const body = { ...f, subjects: f.isTeaching ? f.subjects.split(',').map((s) => s.trim()).filter(Boolean) : [], employmentType: f.employmentType || undefined, places: Number(f.places) || 0, publish };
      const out = j ? await api.put<{ id: string }>(`/jobs/${j.id}`, body) : await api.post<{ id: string }>('/jobs', body);
      toast(publish && !open ? 'Published. Now share it.' : 'Saved');
      onSaved(out.id);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal open onClose={onClose} title={j ? 'Change this job' : 'Post a job'} wide>
      <div className="space-y-5">
        {!j && <div><span className="label">Start from</span><Chips label="Start from" value={role} onChange={pick} options={roles.map((x) => ({ value: x.title, label: x.title }))} /></div>}
        <Field label="Job title" error={fe('title')}><Input className="min-h-11" maxLength={120} placeholder="Mathematics teacher" value={f.title} onChange={(e) => set({ title: e.target.value })} error={fe('title')} /></Field>
        <div><span className="label">What kind of job?</span><Chips label="What kind of job?" value={f.employmentType} onChange={(employmentType) => set({ employmentType })} options={(['permanent', 'bom', 'contract', 'intern', 'part_time', 'casual'] as Kind[]).map((k) => ({ value: k, label: t(`opp.j.t.${k}` as Key) }))} />{fe('employmentType') && <p className="caption-4 mt-1 text-bad">Choose one</p>}</div>
        <div className="rounded-xl border border-surface-line p-1"><Checkbox label="This is a teaching job" checked={f.isTeaching} onChange={(isTeaching) => set({ isTeaching, askTsc: isTeaching && f.askTsc })} />{f.isTeaching && <Checkbox label="Ask for the TSC number" checked={f.askTsc} onChange={(askTsc) => set({ askTsc })} />}</div>
        {f.isTeaching && <Field label={say('Learning areas (if you know them)')} error={anyError(err, 'subjects')} hint="Put a comma between them"><Input className="min-h-11" placeholder="Mathematics, Physics" value={f.subjects} onChange={(e) => set({ subjects: e.target.value })} /></Field>}
        <LinesEditor label={t('opp.j.req')} value={f.requirements} onChange={(requirements) => set({ requirements })} suggestions={[...new Set([...(r?.needs ?? []), ...MORE])]} error={anyError(err, 'requirements')} max={15} />
        <Field label="About the job (if you like)" error={fe('about')}><textarea className="input min-h-[4.5rem] py-2" maxLength={1500} value={f.about} onChange={(e) => set({ about: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Last day to apply" error={fe('deadline')} hint="It closes by itself after this day"><Input className="min-h-11" type="date" min={schoolToday()} value={f.deadline} onChange={(e) => set({ deadline: e.target.value })} error={fe('deadline')} /></Field>
          <Field label="Starts (if you know)" error={fe('startsOn')}><Input className="min-h-11" type="date" value={f.startsOn} onChange={(e) => set({ startsOn: e.target.value })} /></Field>
          <Field label="How many people?" error={fe('places')}><Input className="min-h-11" inputMode="numeric" value={f.places} onChange={(e) => set({ places: e.target.value.replace(/\D/g, '') })} error={fe('places')} /></Field>
          <Field label="Pay (if you want to show it)" error={fe('pay')}><Input className="min-h-11" maxLength={120} placeholder="KSh 25,000 a month" value={f.pay} onChange={(e) => set({ pay: e.target.value })} /></Field>
        </div>
        <div className="rounded-xl border border-surface-line p-1"><Checkbox label="Also show it on the Owlbrain jobs page" description="If off, only people with your link or website see it." checked={f.listed} onChange={(listed) => set({ listed })} />{!open && <Checkbox label="Tell our staff" description="They get a note in the app when you publish." checked={f.tellStaff} onChange={(tellStaff) => set({ tellStaff })} />}</div>
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">{open ? <Button className="min-h-11" loading={!!busy} onClick={() => save(false)}>Save</Button> : <><Button variant="secondary" className="min-h-11" loading={busy === 'd'} disabled={!!busy} onClick={() => save(false)}>Save for later</Button><Button className="min-h-11" loading={busy === 'p'} disabled={!!busy} onClick={() => save(true)}>Publish</Button></>}</div>
      </div>
    </Modal>
  );
}

// ───── The people who applied
const STAGES: { key: Stage; label: string; tone: Tone }[] = [
  { key: 'new', label: 'New', tone: 'warn' }, { key: 'shortlist', label: 'Short list', tone: 'brand' }, { key: 'interview', label: 'Interview', tone: 'brand' }, { key: 'hired', label: 'Hired', tone: 'ok' }, { key: 'declined', label: 'Not this time', tone: 'neutral' },
];
/** Staff records know fewer kinds of work than a job post does. */
const STAFF_TYPE: Record<Kind, string> = { permanent: 'permanent', bom: 'bom', contract: 'contract', intern: 'intern', part_time: 'contract', casual: 'contract' };

function Applicants({ jobId, onBack, onEdit }: { jobId: string; onBack: () => void; onEdit: (j: Job) => void }) {
  const t = useT() as T;
  const toast = useToast();
  const { me } = useAuth();
  const { data, error, reload } = useApi<{ job: Job; applicants: Applicant[]; keepMonths: number }>(`/jobs/${jobId}/applicants`, { live: true });
  const [stage, setStage] = useState<Stage | 'all'>('all');
  const [hire, setHire] = useState<Applicant | null>(null);
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const [sure, setSure] = useState<'close' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const back = <button type="button" onClick={onBack} className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> All jobs</button>;
  if (error) return <>{back}<ErrorState error={error} onRetry={reload} /></>;
  if (!data) return <>{back}<Skeleton className="h-48" /></>;
  const { job: j, applicants } = data;
  const act = async (fn: () => Promise<unknown>, said: string) => {
    setBusy(true);
    try { await fn(); toast(said); reload(); return true; } catch (e) { toast((e as Error).message, 'bad'); return false; } finally { setBusy(false); }
  };
  const shown = applicants.filter((a) => stage === 'all' || a.stage === stage);
  return (
    <div>
      {back}
      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><h2 className="heading-6">{j.title}</h2><p className="body-6 mt-1 text-ink-soft">{[t(`opp.j.t.${j.employmentType}` as Key), j.deadline && t('opp.until', { date: longDay(j.deadline) })].filter(Boolean).join(' · ')}</p></div>
          <StateBadge state={j.state} />
        </div>
        {j.takenDownReason && <div className="mt-3"><Alert tone="bad" title="Owlbrain took this post down">{j.takenDownReason}</Alert></div>}
        <div className="mt-4 flex flex-wrap gap-2">
          {j.state === 'open' && <div className="w-full sm:w-auto"><ShareButton t={t} text={t('opp.j.shareText', { title: j.title, school: me?.institution?.name ?? '', url: pageUrl(`/jobs/${j.id}`) })} /></div>}
          {j.state !== 'taken_down' && <Button variant="secondary" className="min-h-12" onClick={() => onEdit(j)}>{j.status === 'draft' ? 'Finish and publish' : j.status === 'closed' ? 'Change or open again' : 'Change'}</Button>}
          {j.status === 'open' && <Button variant="ghost" className="min-h-12" onClick={() => setSure('close')}>Close</Button>}
          {j.status === 'draft' && <Button variant="ghost" className="min-h-12" onClick={() => setSure('delete')}>Delete</Button>}
        </div>
        {sure && <div className="mt-3"><Alert tone="warn">{sure === 'close' ? 'Close this job? Nobody new can apply. The people below stay.' : 'Delete this draft? It cannot be brought back.'}<div className="mt-3 flex gap-2"><Button size="sm" variant="danger" className="min-h-10" loading={busy} onClick={async () => { if (await act(() => (sure === 'close' ? api.post(`/jobs/${j.id}/close`) : api.del(`/jobs/${j.id}`)), sure === 'close' ? 'Closed' : 'Deleted')) { setSure(null); if (sure === 'delete') onBack(); } }}>{sure === 'close' ? 'Close it' : 'Delete'}</Button><Button size="sm" variant="secondary" className="min-h-10" onClick={() => setSure(null)}>No, keep it</Button></div></Alert></div>}
      </div>
      {applicants.length > 0 && (
        <div className="-mx-4 my-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0" role="tablist" aria-label="Stage">
          {[{ key: 'all' as const, label: 'All' }, ...STAGES].map((s) => {
            const n = s.key === 'all' ? applicants.length : applicants.filter((a) => a.stage === s.key).length;
            return <button key={s.key} type="button" role="tab" aria-selected={stage === s.key} onClick={() => setStage(s.key)} className={clsx('min-h-11 shrink-0 rounded-full border px-4 text-sm font-semibold', stage === s.key ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line bg-white text-ink-soft')}>{s.label} {n}</button>;
          })}
        </div>
      )}
      {!applicants.length ? j.status !== 'draft' && <div className="card mt-4"><EmptyState icon={<Briefcase />} title="Nobody has applied yet" description="Share the link in staff and parent groups to reach people faster." /></div> : !shown.length ? <p className="body-6 py-8 text-center text-ink-soft">Nobody here.</p> : (
        <ul className="space-y-3">{shown.map((a) => <li key={a.id}><Person a={a} job={j} act={act} busy={busy} onHire={() => setHire(a)} /></li>)}</ul>
      )}
      {applicants.length > 0 && <p className="caption-5 mt-4 text-ink-soft">These details are deleted by themselves {data.keepMonths} months after each person applied.</p>}
      {hire && (
        <Suspense fallback={null}>
          <AddStaffModal
            open
            initial={{ fullName: hire.name, email: hire.email ?? '', phone: hire.phone, tscNo: hire.tscNo ?? '', jobTitle: j.title, isTeaching: j.isTeaching, employmentType: STAFF_TYPE[j.employmentType] }}
            onClose={() => setHire(null)}
            onCreated={async (r) => {
              if (r.id) await act(() => api.post(`/jobs/applicants/${hire.id}/staff`, { staffId: r.id }), `${hire.name} is now on your staff list`);
              if (r.url && !r.emailed) setLink({ name: r.name, url: r.url });
            }}
          />
        </Suspense>
      )}
      {link && <Modal open onClose={() => setLink(null)} title={`Sign-in link for ${link.name}`}><p className="body-6 mb-3 text-ink-soft">The email could not be sent. Copy this link and send it to them.</p><CopyField value={link.url} /></Modal>}
    </div>
  );
}

function Person({ a, job, act, busy, onHire }: { a: Applicant; job: Job; act: (fn: () => Promise<unknown>, said: string) => Promise<boolean>; busy: boolean; onHire: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [sure, setSure] = useState(false);
  const s = STAGES.find((x) => x.key === a.stage)!;
  return (
    <div className="card">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left">
        <Avatar name={a.name} size={40} />
        <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{a.name}</span><span className="caption-5 block text-ink-soft">{job.requirements.length > 0 && `Has ${a.meets.length} of ${job.requirements.length} · `}{shortDay(a.createdAt)}{a.files.length > 0 && ` · ${a.files.length} ${a.files.length === 1 ? 'paper' : 'papers'}`}</span></span>
        <Badge tone={s.tone}>{s.label}</Badge>
      </button>
      {open && (
        <div className="space-y-4 border-t border-surface-line p-4">
          <div className="flex flex-wrap gap-2">
            <a href={`tel:${a.phone}`} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-surface-line px-3 text-sm font-semibold"><Phone className="h-4 w-4" /> {a.phone}</a>
            {a.email && <a href={`mailto:${a.email}`} className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-surface-line px-3 text-sm font-semibold"><EnvelopeSimple className="h-4 w-4 shrink-0" /> <span className="truncate">{a.email}</span></a>}
            {a.tscNo && <span className="inline-flex min-h-11 items-center text-sm text-ink-soft">TSC {a.tscNo}</span>}
          </div>
          {a.note && <p className="body-5 whitespace-pre-line">{a.note}</p>}
          {job.requirements.length > 0 && <ul className="space-y-1">{job.requirements.map((r) => { const has = a.meets.includes(r); return <li key={r} className={clsx('body-6 flex items-start gap-2', !has && 'text-ink-faint')}><CheckCircle weight={has ? 'fill' : 'regular'} className={clsx('mt-0.5 h-4 w-4 shrink-0', has && 'text-growth')} /> <span>{r}{!has && ' (not ticked)'}</span></li>; })}</ul>}
          {a.files.length > 0 && <ul className="flex flex-wrap gap-2">{a.files.map((x) => <li key={x.id} className="min-w-0"><a href={`/api/jobs/files/${x.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-xl bg-surface-sunken px-3 text-sm font-semibold text-brand">{x.mime === 'application/pdf' ? <FilePdf className="h-4 w-4 shrink-0" /> : <ImageIcon className="h-4 w-4 shrink-0" />}<span className="truncate">{x.name}</span></a></li>)}</ul>}
          <div><span className="label">Move to</span><Chips label="Move to" value={a.stage} onChange={(k) => k !== a.stage && !busy && act(() => api.post(`/jobs/applicants/${a.id}/stage`, { stage: k }), 'Saved')} options={STAGES.map((x) => ({ value: x.key, label: x.label }))} /></div>
          {a.stage === 'hired' && (a.staffId ? <p className="body-6 text-growth">On your staff list.</p> : <Button className="min-h-11" onClick={onHire}><Plus className="h-4 w-4" /> Add to our staff</Button>)}
          <div>
            {a.notes.map((n, i) => <p key={i} className="body-6 mb-2 rounded-lg bg-surface-sunken p-3"><span className="whitespace-pre-line">{n.text}</span><span className="caption-5 mt-1 block text-ink-soft">{n.by}, {shortDay(n.at)}</span></p>)}
            <div className="flex gap-2"><Input className="min-h-11" aria-label="Private note" placeholder="Private note, only for the school" maxLength={800} value={note} onChange={(e) => setNote(e.target.value)} /><Button variant="secondary" className="min-h-11" disabled={busy || !note.trim()} onClick={async () => { if (await act(() => api.post(`/jobs/applicants/${a.id}/note`, { text: note }), 'Note saved')) setNote(''); }}>Add</Button></div>
          </div>
          {sure ? <Alert tone="warn">Delete {a.name}, the papers and your notes? It cannot be undone.<div className="mt-3 flex gap-2"><Button size="sm" variant="danger" className="min-h-10" loading={busy} onClick={() => act(() => api.del(`/jobs/applicants/${a.id}`), 'Deleted')}>Delete</Button><Button size="sm" variant="secondary" className="min-h-10" onClick={() => setSure(false)}>No, keep</Button></div></Alert> : <button type="button" onClick={() => setSure(true)} className="caption-5 min-h-11 text-ink-soft hover:text-bad">Delete this person’s details</button>}
        </div>
      )}
    </div>
  );
}
