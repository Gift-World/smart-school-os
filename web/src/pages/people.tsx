import { say } from '../lib/say';
import { TransferOutButton } from '../components/admissions/TransferOut';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Plus, Search, UserPlus, Mail, CalendarCheck2, ShieldCheck, Phone, ArrowLeft, School, GraduationCap, Users } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney } from '../lib/format';
import { useTerms } from '../lib/terms';
import { SectionFilter, useSection } from '../components/SectionFilter';
import { ReportCardView } from './assessments';
import { LearnerCampusPanel, StaffCampusPanel } from './campus';
import { PersonCalendarPanel } from './calendar';
import { TitleRequests } from './colleagues';
import { BulkImportModal } from '../components/BulkImport';
import { Alert, Avatar, Badge, Button, Card, Checkbox, CopyField, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Progress, Select, Skeleton, Spinner, useToast } from '../components/ui';

// ═════════════ Staff
export function StaffPage() {
  const { can } = useAuth();
  const { data, error, loading, reload } = useApi<any[]>('/staff');
  const [adding, setAdding] = useState(false);
  const [invite, setInvite] = useState<InviteResult | null>(null);
  const [q, setQ] = useState('');
  const [importing, setImporting] = useState(false);
  const rows = (data ?? []).filter((s) => !q || `${s.fullName} ${s.staffNo} ${s.jobTitle}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <PageHeader
        title="Staff"
        description={say('Teachers and support staff.')}
        actions={(can('staff.manage') || can('users.invite')) && (
          <div className="flex flex-wrap gap-2">
            {can('users.invite') && <PendingInvitesButton onSent={reload} />}
            {can('staff.manage') && <Button variant="secondary" onClick={() => setImporting(true)}>Import</Button>}
            {can('staff.manage') && <Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add staff</Button>}
          </div>
        )}
      />
      <TitleRequests />
      <Card>
        <div className="border-b border-surface-line p-3">
          <div className="relative max-w-xs">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search staff" className="pl-9" />
          </div>
        </div>
        {error ? (
          <div className="p-4"><ErrorState error={error} onRetry={reload} /></div>
        ) : loading && !data ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <EmptyState icon={<Users className="h-5 w-5" />} title={q ? 'No staff match your search' : 'No staff yet'} description={say('Add teachers and support staff, then invite them to sign in.')} action={can('staff.manage') && !q && <Button onClick={() => setAdding(true)}>Add staff</Button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full md:min-w-[720px]">
              <thead className="border-b border-surface-line bg-surface-sunken/60">
                <tr><th className="th">Name</th><th className="th hidden sm:table-cell">Role</th><th className="th hidden md:table-cell">Allocation</th><th className="th">Account</th><th className="th hidden md:table-cell">Contact</th></tr>
              </thead>
              <tbody className="divide-y divide-surface-line">
                {rows.map((s) => (
                  <tr key={s.id} className="hover:bg-surface-sunken/50">
                    <td className="td">
                      <div className="flex items-center gap-3">
                        <Avatar name={s.fullName} />
                        <div><Link to={`/app/staff/${s.id}`} className="font-medium hover:text-brand hover:underline">{s.fullName}</Link><p className="text-xs text-ink-soft">{s.staffNo}{s.tscNo && ` · TSC ${s.tscNo}`}</p><p className="text-xs text-ink-soft sm:hidden">{s.jobTitle}</p></div>
                      </div>
                    </td>
                    <td className="td hidden sm:table-cell"><p>{s.jobTitle}</p><p className="text-xs text-ink-soft">{s.department ?? '—'}</p></td>
                    <td className="td hidden text-ink-soft md:table-cell">{s.isTeaching ? <>{s.classTeacherOf ? <Badge tone="brand">{say('Class teacher')}</Badge> : null} <span className="text-xs">{s.subjectAssignments}{say(' learning area')}{s.subjectAssignments === 1 ? '' : 's'}</span></> : <span className="text-xs">Non-teaching</span>}</td>
                    <td className="td">
                      {s.hasAccount ? <Badge tone="ok">Active</Badge> : s.invitePending ? <Badge tone="warn">Invite pending</Badge> : can('users.invite') && s.email ? <ResendInvite staff={s} onInvite={(r) => { reload(); setInvite(r); }} /> : <Badge>No account</Badge>}
                    </td>
                    <td className="td hidden text-xs text-ink-soft md:table-cell">{s.email ?? '—'}<br />{s.phone ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <BulkImportModal kind="staff" open={importing} onClose={() => setImporting(false)} onDone={reload} />
      <AddStaffModal open={adding} onClose={() => setAdding(false)} onCreated={(r) => { reload(); if (r.url) setInvite(r); }} />
      <Modal open={!!invite} onClose={() => setInvite(null)} title="Invitation link ready">
        {invite && <InviteLinkBody name={invite.name} url={invite.url!} emailed={invite.emailed} email={invite.email} />}
      </Modal>
    </div>
  );
}

type InviteResult = { name: string; url: string | null; emailed?: boolean; email?: string };

/** Re-sends every invitation still waiting (staff and parents) with a fresh link, at most 200 per click. */
function PendingInvitesButton({ onSent }: { onSent: () => void }) {
  const toast = useToast();
  const { data, reload } = useApi<{ total: number; staff: number; guardians: number; maxPerCall: number }>('/invitations/pending');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  if (!data?.total && !result) return null;
  const send = async () => {
    setBusy(true);
    try {
      const r = await api.post<any>('/invitations/resend-pending', { scope: 'all' });
      setResult(r);
      reload();
      onSent();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const close = () => { setOpen(false); setResult(null); };
  const batch = data ? Math.min(data.total, data.maxPerCall) : 0;
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><Mail className="h-4 w-4" /> Send pending invitations ({data?.total ?? 0})</Button>
      <Modal open={open} onClose={close} title="Send pending invitations">
        {result ? (
          <div className="space-y-3">
            <Alert tone={result.failed ? 'warn' : 'ok'} title={`${result.sent + result.simulated} of ${result.renewed} sent`}>
              {result.staff} staff and {result.guardians}{say(' parents got a fresh link (the old links no longer work).')}
              {result.simulated ? ` ${result.simulated} were not emailed because email is not set up on this server; share their links from each profile instead.` : ''}
              {result.failed ? ` ${result.failed} could not be emailed: ${result.failedTo.map((f: any) => f.email).join(', ')}.` : ''}
            </Alert>
            {result.remaining > 0 && <p className="text-sm text-ink-soft">{result.remaining} more still waiting. Send the next batch later or tomorrow: Gmail allows about 500 emails a day.</p>}
            <div className="flex justify-end gap-2">
              {result.remaining > 0 && <Button variant="secondary" loading={busy} onClick={send}>Send next {Math.min(result.remaining, data?.maxPerCall ?? 200)}</Button>}
              <Button onClick={close}>Done</Button>
            </div>
          </div>
        ) : data ? (
          <div className="space-y-4">
            <p className="text-sm">{data.staff} staff and {data.guardians}{say(' parents have not accepted their invitation yet. Each gets a new email with a fresh link that works for 14 days; earlier links stop working.')}</p>
            {data.total > data.maxPerCall && <Alert tone="warn">This sends the first {data.maxPerCall} now. Gmail allows about 500 emails a day, so send the rest later.</Alert>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={close}>Cancel</Button>
              <Button loading={busy} onClick={send}><Mail className="h-4 w-4" /> Send {batch} {batch === 1 ? 'invitation' : 'invitations'}</Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </>
  );
}

/** Staff roles the inviter chooses from. Each decides the dashboard and what the person can do. */
const STAFF_ROLES: { key: string; name: string; what: string; leadership?: boolean }[] = [
  { key: 'teacher', name: 'Teacher', what: 'Registers, marks, homework and their classes' },
  { key: 'deputy', name: 'Deputy principal', what: 'Runs the school day: attendance, cover, discipline', leadership: true },
  { key: 'principal', name: 'Principal / Head', what: 'Everything except billing and ownership', leadership: true },
  { key: 'finance', name: 'Finance / Bursar', what: 'Fees, payments, expenses and payroll' },
  { key: 'hr', name: 'HR officer', what: 'Staff records, leave and payroll' },
  { key: 'registrar', name: 'Registrar / Admissions', what: 'Admissions, learner records and unit registration' },
  { key: 'driver', name: 'Bus driver', what: 'Their route, pick-ups and drop-offs' },
  { key: 'cook', name: 'Cook / Catering', what: 'Menus, meal counts and allergies' },
  { key: 'security', name: 'Security / Gate', what: 'Gate log, visitors and pick-up checks' },
  { key: 'nurse', name: 'School nurse', what: 'Sick bay visits and medical alerts' },
  { key: 'librarian', name: 'Librarian', what: 'Books, loans and returns' },
  { key: 'house_parent', name: 'House parent / Matron', what: 'Roll call, exeats and sick bay for their boarding house' },
  { key: 'storekeeper', name: 'Storekeeper', what: 'Stock, issues, requisitions and deliveries' },
];

/** Guess a sensible role from a job title, so "School Bus Driver" defaults to the driver role. */
function roleFromTitle(title: string | null | undefined): string {
  const t = (title ?? '').toLowerCase();
  if (/driver|transport/.test(t)) return 'driver';
  if (/cook|chef|catering|kitchen/.test(t)) return 'cook';
  if (/security|guard|gate|watchman/.test(t)) return 'security';
  if (/matron|house ?(parent|mother|father|master|mistress)|\bdean\b|boarding/.test(t)) return 'house_parent';
  if (/\bstores?\b|store ?keeper|storeman/.test(t)) return 'storekeeper';
  if (/nurse|clinic|health/.test(t)) return 'nurse';
  if (/librar/.test(t)) return 'librarian';
  if (/bursar|account|finance|cashier/.test(t)) return 'finance';
  if (/\bhr\b|human resource/.test(t)) return 'hr';
  if (/registrar|admission|secretary/.test(t)) return 'registrar';
  if (/deputy/.test(t)) return 'deputy';
  return 'teacher';
}

/** Built-in staff roles plus any custom roles the school has made (visible to people who manage roles). */
function RoleSelect({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  const { can } = useAuth();
  const custom = useApi<any>(can('roles.manage') ? '/roles' : null);
  const builtIn = new Set(STAFF_ROLES.map((r) => r.key).concat(['owner', 'parent', 'student']));
  const extra = (custom.data?.roles ?? []).filter((r: any) => !builtIn.has(r.key));
  const options = STAFF_ROLES.filter((r) => !r.leadership || can('roles.manage'));
  const picked = STAFF_ROLES.find((r) => r.key === value);
  return (
    <Field label="Role" hint={picked ? picked.what : 'Custom role set up by your school'}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}
        {extra.length > 0 && (
          <optgroup label="Your school’s roles">
            {extra.map((r: any) => <option key={r.key} value={r.key}>{r.name}</option>)}
          </optgroup>
        )}
      </Select>
    </Field>
  );
}

function InviteLinkBody({ name, url, emailed, email }: { name: string; url: string; emailed?: boolean; email?: string }) {
  return (
    <div className="space-y-4">
      {emailed ? (
        <Alert tone="ok" title="Invitation emailed">{name} will get an email{email ? ` at ${email}` : ''} with a link to join. They choose a password and confirm a 6-digit code.</Alert>
      ) : (
        <Alert tone="brand" title="Share this link">Email isn’t connected yet, so send this link to {name} by WhatsApp or SMS. They choose a password and confirm a 6-digit code.</Alert>
      )}
      <p className="text-sm text-ink-soft">Single-use link for <span className="font-medium text-ink">{name}</span>. It expires in 14 days.</p>
      <CopyField value={url} />
    </div>
  );
}

function ResendInvite({ staff, onInvite }: { staff: any; onInvite: (v: InviteResult) => void }) {
  const [open, setOpen] = useState(false);
  const [roleKey, setRoleKey] = useState(() => roleFromTitle(staff.jobTitle));
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const send = async () => {
    setBusy(true);
    try {
      const r = await api.post<any>(`/staff/${staff.id}/invite`, { roleKey });
      setOpen(false);
      onInvite({ name: staff.fullName, url: r.inviteUrl, emailed: r.emailed, email: staff.email });
    } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Mail className="h-3.5 w-3.5" /> Invite
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Invite ${staff.fullName}`}>
        <div className="space-y-4">
          <p className="text-sm text-ink-soft">They’ll get a link at <span className="font-medium text-ink">{staff.email}</span> to set a password. The role decides their dashboard and what they can see.</p>
          <RoleSelect value={roleKey} onChange={setRoleKey} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={busy} onClick={send}><Mail className="h-4 w-4" /> Send invitation</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/** `initial` fills the form in, for example from a job application. */
export function AddStaffModal({ open, onClose, onCreated, initial }: { open: boolean; onClose: () => void; onCreated: (r: InviteResult & { id?: string }) => void; initial?: Partial<Record<'fullName' | 'email' | 'phone' | 'tscNo' | 'jobTitle' | 'employmentType', string>> & { isTeaching?: boolean } }) {
  const empty = { fullName: '', email: '', phone: '', tscNo: '', jobTitle: 'Teacher', isTeaching: true, roleKey: 'teacher', invite: true, departmentId: '', ...initial, ...(initial?.jobTitle ? { roleKey: initial.isTeaching ? 'teacher' : roleFromTitle(initial.jobTitle), invite: !!initial.isTeaching || roleFromTitle(initial.jobTitle) !== 'teacher' } : {}) };
  const [f, setF] = useState(empty);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const acad = useApi<any>(open ? '/academics' : null);
  const { can } = useAuth();
  const toast = useToast();
  useEffect(() => { if (open) { setF(empty); setErr(null); } }, [open]); // eslint-disable-line
  const fe = (k: string) => fieldError(err, k);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api.post<any>('/staff', { ...f, email: f.email || undefined, phone: f.phone || undefined, tscNo: f.tscNo || undefined, departmentId: f.departmentId || undefined, invite: f.invite && !!f.email });
      toast(`${f.fullName} added as ${r.staffNo}`);
      onClose();
      onCreated({ id: r.id, name: f.fullName, url: r.inviteUrl, emailed: r.emailed, email: f.email });
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Add staff member">
      <div className="space-y-4">
        {err instanceof Error && !Object.keys((err as any).fields ?? {}).length && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Full name" error={fe('fullName')}><Input value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} autoFocus /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Email" error={fe('email')} hint="Needed to invite them to sign in"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Mobile" error={fe('phone')}><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="0712 345 678" inputMode="tel" /></Field>
          <Field label="Job title" error={fe('jobTitle')}><Input value={f.jobTitle} onChange={(e) => { const jobTitle = e.target.value; const roleKey = roleFromTitle(jobTitle); setF({ ...f, jobTitle, roleKey, isTeaching: roleKey === 'teacher' || roleKey === 'deputy' ? f.isTeaching : false }); }} /></Field>
          <Field label="TSC number (optional)"><Input value={f.tscNo} onChange={(e) => setF({ ...f, tscNo: e.target.value })} /></Field>
          <Field label={say('Department')}>
            <Select value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}>
              <option value="">—</option>
              {acad.data?.departments.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <RoleSelect value={f.roleKey} onChange={(roleKey) => setF({ ...f, roleKey })} />
        </div>
        <div className="rounded-lg border border-surface-line">
          <Checkbox label="Teaching staff" description={say('Can be allocated classes and learning areas')} checked={f.isTeaching} onChange={(v) => setF({ ...f, isTeaching: v })} />
          <Checkbox label="Invite them to sign in" description="We email them a sign-in link" checked={f.invite && !!f.email} disabled={!f.email} onChange={(v) => setF({ ...f, invite: v })} />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={submit}>Add staff member</Button>
        </div>
      </div>
    </Modal>
  );
}

// ═════════════ Classes
export function ClassesPage() {
  const { can } = useAuth();
  const section = useSection();
  const { data, error, loading, reload } = useApi<any[]>('/classes');
  const [adding, setAdding] = useState(false);
  return (
    <div>
      <PageHeader title={say('Classes')} description={say('Streams, class teachers and subjects.')} actions={can('classes.manage') && <Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" />{say(' New class')}</Button>} />
      <SectionFilter s={section} />
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : data!.length === 0 ? (
        <Card><EmptyState icon={<School className="h-5 w-5" />} title={say('No classes yet')} description={say('Create a class for each stream, e.g. Grade 4 East.')} action={can('classes.manage') && <Button onClick={() => setAdding(true)}>{say('Create first class')}</Button>} /></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {data!.filter((c) => !section.value || c.section === section.value).map((c) => (
            <Link key={c.id} to={`/app/classes/${c.id}`} className="card group p-4 transition hover:border-brand/40">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-semibold group-hover:text-brand">{c.name}</p>
                  <p className="text-xs text-ink-soft">{c.room ?? 'No room'} · {c.learners}{say(' learner')}{c.learners === 1 ? '' : 's'}</p>
                </div>
                {c.registerTaken ? <Badge tone="ok"><CalendarCheck2 className="h-3 w-3" /> Register in</Badge> : c.learners > 0 ? <Badge tone="warn">No register</Badge> : null}
              </div>
              <div className="mt-4 flex items-center gap-2 text-sm">
                {c.classTeacher ? <><Avatar name={c.classTeacher} size={24} /><span>{c.classTeacher}</span></> : <span className="text-warn">{say('No class teacher')}</span>}
              </div>
              <p className="mt-2 text-xs text-ink-soft">{c.subjects}{say(' learning areas')}{c.unassignedSubjects ? <span className="text-warn"> · {c.unassignedSubjects}{say(' without a teacher')}</span> : ''}</p>
            </Link>
          ))}
        </div>
      )}
      <NewClassModal open={adding} onClose={() => setAdding(false)} onCreated={reload} />
    </div>
  );
}

function NewClassModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const acad = useApi<any>(open ? '/academics' : null);
  const staff = useApi<any[]>(open ? '/staff' : null);
  const [f, setF] = useState({ levelId: '', stream: '', room: '', classTeacherId: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (open) { setF({ levelId: '', stream: '', room: '', classTeacherId: '' }); setErr(null); } }, [open]);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api.post<any>('/classes', { levelId: f.levelId, stream: f.stream || undefined, room: f.room || undefined, classTeacherId: f.classTeacherId || undefined });
      toast(say`${r.name} created with its learning areas`);
      onCreated(); onClose();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const level = acad.data?.levels.find((l: any) => l.id === f.levelId);
  return (
    <Modal open={open} onClose={onClose} title={say('New class')}>
      {acad.data && acad.data.levels.length === 0 ? (
        <EmptyState title="Set up your academic structure first" action={<Link to="/app/setup/academics"><Button>Set up levels</Button></Link>} />
      ) : (
        <div className="space-y-4">
          {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Level" error={fieldError(err, 'levelId')}>
              <Select value={f.levelId} onChange={(e) => setF({ ...f, levelId: e.target.value })}>
                <option value="">Choose…</option>
                {acad.data?.levels.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
            <Field label="Stream" error={fieldError(err, 'stream')} hint="e.g. East, Blue, A"><Input value={f.stream} onChange={(e) => setF({ ...f, stream: e.target.value })} /></Field>
            <Field label="Room (optional)"><Input value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} /></Field>
            <Field label={say('Class teacher')}>
              <Select value={f.classTeacherId} onChange={(e) => setF({ ...f, classTeacherId: e.target.value })}>
                <option value="">Assign later</option>
                {staff.data?.filter((s) => s.isTeaching && s.status === 'active').map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
              </Select>
            </Field>
          </div>
          {level && <p className="text-xs text-ink-soft">{say('Class name: ')}<span className="font-medium text-ink">{[level.name, f.stream].filter(Boolean).join(' ')}</span>{say('. Learning areas for this level are attached automatically.')}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button loading={busy} disabled={!f.levelId} onClick={submit}>{say('Create class')}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function ClassDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data, error, reload } = useApi<any>(`/classes/${id}`);
  const staff = useApi<any[]>(can('classes.manage') ? '/staff' : null);
  const toast = useToast();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const teachers = (staff.data ?? []).filter((s) => s.isTeaching && s.status === 'active');
  const save = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); toast(msg); reload(); } catch (e) { toast((e as Error).message, 'bad'); }
  };
  return (
    <div>
      <Link to="/app/classes" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" />{say(' Classes')}</Link>
      <PageHeader
        title={data.name}
        description={`${data.level}${data.room ? ` · ${data.room}` : ''}${data.students ? say` · ${data.students.length} learners` : ''}`}
        actions={(can('attendance.record.any') || data.isAssigned) && <Link to={`/app/attendance/register/${data.id}`}><Button><CalendarCheck2 className="h-4 w-4" /> Take register</Button></Link>}
      />
      <div className="grid gap-4 lg:grid-cols-5">
        <div className="space-y-4 lg:col-span-3">
          <Card title={say('Class teacher')}>
            <div className="flex items-center gap-3 p-5">
              {can('classes.manage') ? (
                <Select className="max-w-xs" value={data.classTeacherId ?? ''} onChange={(e) => save(() => api.patch(`/classes/${data.id}`, { classTeacherId: e.target.value || null }), 'Class teacher updated')}>
                  <option value="">Not assigned</option>
                  {teachers.map((t) => <option key={t.id} value={t.id}>{t.fullName}</option>)}
                </Select>
              ) : <p className="text-sm">{data.classTeacher ?? 'Not assigned'}</p>}
            </div>
          </Card>
          <Card title={say('Learning areas and teachers')} subtitle={say('Who teaches what in this class')}>
            <ul className="divide-y divide-surface-line">
              {data.subjects.map((s: any) => (
                <li key={s.subjectId} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
                  <span className="text-sm font-medium">{s.name}</span>
                  {can('classes.manage') ? (
                    <Select className={clsx('max-w-[220px] py-1.5 text-sm', !s.teacherId && 'border-amber-300')} value={s.teacherId ?? ''} onChange={(e) => save(() => api.put(`/classes/${data.id}/subjects/${s.subjectId}`, { teacherId: e.target.value || null }), `${s.name} teacher updated`)}>
                      <option value="">{say('No teacher')}</option>
                      {teachers.map((t) => <option key={t.id} value={t.id}>{t.fullName}</option>)}
                    </Select>
                  ) : <span className="text-sm text-ink-soft">{s.teacher ?? '—'}</span>}
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <Card className="lg:col-span-2" title={say('Learners')} action={can('students.manage') && <Link to={`/app/students?new=1&classId=${data.id}`} className="text-xs font-medium text-brand">{say('+ Register learner')}</Link>}>
          {data.students === null ? <EmptyState title={say('Learner list hidden')} description={say('You can see learners only in classes you teach.')} /> : data.students.length === 0 ? <EmptyState title={say('No learners yet')} /> : (
            <ul className="max-h-[560px] divide-y divide-surface-line overflow-y-auto">
              {data.students.map((s: any) => (
                <li key={s.id}><Link to={`/app/students/${s.id}`} className="flex items-center gap-3 px-5 py-2 text-sm hover:bg-surface-sunken"><Avatar name={`${s.firstName} ${s.lastName}`} size={26} /><span className="flex-1">{s.firstName} {s.lastName}</span><span className="text-xs text-ink-faint">{s.admissionNo}</span></Link></li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

// ═════════════ Learners
export function StudentsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const classId = params.get('classId') ?? '';
  const classes = useApi<any[]>('/classes');
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 220); return () => clearTimeout(t); }, [q]);
  const section = useSection();
  const qs = new URLSearchParams({ ...(classId && { classId }), ...(section.value && { section: section.value }), ...(debounced && { q: debounced }) }).toString();
  const { data, error, loading, reload } = useApi<any[]>(`/students${qs ? `?${qs}` : ''}`);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const adding = params.get('new') === '1';
  const setAdding = (v: boolean) => { const p = new URLSearchParams(params); v ? p.set('new', '1') : p.delete('new'); setParams(p, { replace: true }); };

  return (
    <div>
      <PageHeader title={say('Learners')} description={can('students.view') ? say('All active learners') : say('Learners in the classes you teach')} actions={can('students.manage') && (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setImporting(true)}>Import</Button>
          <Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" />{say(' Register learner')}</Button>
        </div>
      )} />
      <BulkImportModal kind="students" open={importing} onClose={() => setImporting(false)} onDone={reload} />
      <SectionFilter s={section} />
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-surface-line p-3">
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or admission number" className="pl-9" />
          </div>
          <Select className="w-auto" value={classId} onChange={(e) => { const p = new URLSearchParams(params); e.target.value ? p.set('classId', e.target.value) : p.delete('classId'); setParams(p); }}>
            <option value="">{say('All classes')}</option>
            {classes.data?.filter((c) => !section.value || c.section === section.value).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          {data && <span className="ml-auto self-center text-xs text-ink-soft">{data.length}{say(' learner')}{data.length === 1 ? '' : 's'}</span>}
        </div>
        {error ? <div className="p-4"><ErrorState error={error} onRetry={reload} /></div> : loading && !data ? <Spinner /> : data!.length === 0 ? (
          <EmptyState icon={<GraduationCap className="h-5 w-5" />} title={q || classId ? say('No learners match these filters') : say('No learners yet')} action={can('students.manage') && !q && <Button onClick={() => setAdding(true)}>{say('Register a learner')}</Button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full md:min-w-[680px]">
              <thead className="border-b border-surface-line bg-surface-sunken/60"><tr><th className="th">{say('Learner')}</th><th className="th hidden sm:table-cell">{say('Class')}</th><th className="th hidden md:table-cell">{say('Guardian')}</th><th className="th w-28 sm:w-44">Attendance (4 wks)</th></tr></thead>
              <tbody className="divide-y divide-surface-line">
                {data!.map((s) => (
                  <tr key={s.id} className="cursor-pointer hover:bg-surface-sunken/50">
                    <td className="td"><Link to={`/app/students/${s.id}`} className="flex items-center gap-3"><Avatar name={`${s.firstName} ${s.lastName}`} /><span><span className="font-medium">{s.firstName} {s.lastName}</span><span className="block text-xs text-ink-soft">Adm. {s.admissionNo}<span className="sm:hidden"> · {s.className ?? '—'}</span></span></span></Link></td>
                    <td className="td hidden sm:table-cell">{s.className ?? '—'}</td>
                    <td className="td hidden text-xs md:table-cell"><span className="text-ink">{s.guardianName ?? '—'}</span><br /><span className="text-ink-soft">{s.guardianPhone ?? ''}</span></td>
                    <td className="td">{s.attendanceRate == null ? <span className="text-xs text-ink-faint">No records</span> : <div className="flex items-center gap-2"><Progress value={s.attendanceRate} tone={s.attendanceRate >= 90 ? 'ok' : s.attendanceRate >= 80 ? 'warn' : 'bad'} /><span className="w-9 text-right text-xs tabular-nums">{s.attendanceRate}%</span></div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <RegisterStudentModal open={adding} defaultClassId={classId || params.get('classId') || ''} classes={classes.data ?? []} onClose={() => setAdding(false)} onCreated={(url) => { reload(); if (url) setInviteUrl(url); }} />
      <Modal open={!!inviteUrl} onClose={() => setInviteUrl(null)} title={say('Parent portal invitation')}>{inviteUrl && <InviteLinkBody name="the guardian" url={inviteUrl} />}</Modal>
    </div>
  );
}

function RegisterStudentModal({ open, onClose, onCreated, classes, defaultClassId }: { open: boolean; onClose: () => void; onCreated: (inviteUrl: string | null) => void; classes: any[]; defaultClassId: string }) {
  const blank = () => ({
    firstName: '', lastName: '', otherNames: '', gender: '', dateOfBirth: '', classId: defaultClassId, admissionNo: '', upi: '',
    guardian: { fullName: '', phone: '', email: '', relationship: 'mother' },
    consents: { core_records: false, parent_portal: true, sms_notifications: true, photos: false },
    inviteGuardian: false,
  });
  const [f, setF] = useState(blank);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [another, setAnother] = useState(false);
  const toast = useToast();
  useEffect(() => { if (open) { setF(blank()); setErr(null); } }, [open, defaultClassId]); // eslint-disable-line
  const fe = (k: string) => fieldError(err, k);
  const g = (patch: Partial<typeof f.guardian>) => setF({ ...f, guardian: { ...f.guardian, ...patch } });
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api.post<any>('/students', { ...f, gender: f.gender || undefined, otherNames: f.otherNames || undefined, upi: f.upi || undefined, guardian: { ...f.guardian, email: f.guardian.email || undefined }, inviteGuardian: f.inviteGuardian && !!f.guardian.email });
      toast(`${f.firstName} ${f.lastName} registered (Adm. ${r.admissionNo})`);
      onCreated(r.inviteUrl);
      if (another) setF({ ...blank(), classId: f.classId }); else onClose();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={say('Register learner')} wide>
      <div className="space-y-5">
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <section>
          <h3 className="mb-3 text-sm font-semibold">{say('Learner')}</h3>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="First name" error={fe('firstName')}><Input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} autoFocus /></Field>
            <Field label="Last name" error={fe('lastName')}><Input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field>
            <Field label="Other names"><Input value={f.otherNames} onChange={(e) => setF({ ...f, otherNames: e.target.value })} /></Field>
            <Field label="Gender" error={fe('gender')}>
              <Select value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}><option value="">Choose…</option><option value="female">Female</option><option value="male">Male</option></Select>
            </Field>
            <Field label="Date of birth" error={fe('dateOfBirth')}><Input type="date" value={f.dateOfBirth} onChange={(e) => setF({ ...f, dateOfBirth: e.target.value })} /></Field>
            <Field label={say('Class')} error={fe('classId')}>
              <Select value={f.classId} onChange={(e) => setF({ ...f, classId: e.target.value })}><option value="">Choose…</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
            </Field>
            <Field label="Admission no." hint="Leave blank to auto-number" error={fe('admissionNo')}><Input value={f.admissionNo} onChange={(e) => setF({ ...f, admissionNo: e.target.value })} /></Field>
            <Field label="UPI / assessment no." hint="From KEMIS/NEMIS, if available"><Input value={f.upi} onChange={(e) => setF({ ...f, upi: e.target.value })} /></Field>
          </div>
        </section>
        <section>
          <h3 className="mb-3 text-sm font-semibold">{say('Primary guardian')}</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name" error={fe('guardian.fullName')}><Input value={f.guardian.fullName} onChange={(e) => g({ fullName: e.target.value })} /></Field>
            <Field label="Relationship">
              <Select value={f.guardian.relationship} onChange={(e) => g({ relationship: e.target.value })}>{['mother', 'father', 'guardian', 'grandparent', 'sponsor', 'other'].map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}</Select>
            </Field>
            <Field label="Mobile number" error={fe('guardian.phone')}><Input value={f.guardian.phone} onChange={(e) => g({ phone: e.target.value })} placeholder="0712 345 678" inputMode="tel" /></Field>
            <Field label="Email (optional)" error={fe('guardian.email')}><Input type="email" value={f.guardian.email} onChange={(e) => g({ email: e.target.value })} /></Field>
          </div>
        </section>
        <section className="rounded-xl border border-surface-line p-3">
          <h3 className="mb-1 flex items-center gap-1.5 px-2 text-sm font-semibold"><ShieldCheck className="h-4 w-4 text-brand" />{say(' Guardian consent (Data Protection Act, 2019)')}</h3>
          <p className="mb-2 px-2 text-xs text-ink-soft">{say('Record what the guardian has agreed to. Consent can be changed later and every change is kept.')}</p>
          <Checkbox label={say('Keep school records for this learner (required)')} checked={f.consents.core_records} onChange={(v) => setF({ ...f, consents: { ...f.consents, core_records: v } })} />
          <Checkbox label={say('Parent portal access')} checked={f.consents.parent_portal} onChange={(v) => setF({ ...f, consents: { ...f.consents, parent_portal: v } })} />
          <Checkbox label="SMS notifications (e.g. absence alerts)" checked={f.consents.sms_notifications} onChange={(v) => setF({ ...f, consents: { ...f.consents, sms_notifications: v } })} />
          <Checkbox label="Photos for school records and events" checked={f.consents.photos} onChange={(v) => setF({ ...f, consents: { ...f.consents, photos: v } })} />
          {fe('consents.core_records') && <p className="px-2 text-xs text-bad">{fe('consents.core_records')}</p>}
          <div className="mt-1 border-t border-surface-line pt-1">
            <Checkbox label={say('Invite the guardian to the parent portal')} description={f.guardian.email ? say('Creates a sign-up link for the guardian') : say('Add the guardian’s email to invite them')} disabled={!f.guardian.email || !f.consents.parent_portal} checked={f.inviteGuardian && !!f.guardian.email} onChange={(v) => setF({ ...f, inviteGuardian: v })} />
          </div>
        </section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-ink-soft"><input type="checkbox" className="h-4 w-4 rounded border-surface-line text-brand" checked={another} onChange={(e) => setAnother(e.target.checked)} /> Register another after saving</label>
          <div className="flex gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={submit}>{say('Register learner')}</Button></div>
        </div>
      </div>
    </Modal>
  );
}

const LearnerProgress = lazy(() => import('./progress'));

export function StudentDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const t = useTerms();
  const toast = useToast();
  const { data, error, reload } = useApi<any>(`/students/${id}`);
  const may = data?.access; // what this person’s job lets them see about this learner
  const fees = useApi<any>(may?.fees ? `/finance/learners/${id}` : null);
  const [tab, setTab] = useState<'overview' | 'attendance' | 'academics' | 'fees' | 'campus' | 'calendar'>('overview');
  const summary = useMemo(() => {
    if (!data) return null;
    const c = { present: 0, late: 0, absent: 0, excused: 0 } as Record<string, number>;
    data.attendance.forEach((a: any) => c[a.status]++);
    return c;
  }, [data]);
  const updateGuardian = async (guardianId: string, patch: object) => {
    try {
      await api.patch(`/students/${id}/guardians/${guardianId}`, patch);
      reload();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const PURPOSE: Record<string, string> = { core_records: 'School records', parent_portal: 'Parent portal', sms_notifications: 'SMS notifications', photos: 'Photos', location_attendance: 'Location attendance', ai_assistance: 'AI assistance' };
  const age = data.dateOfBirth ? Math.floor((Date.now() - new Date(data.dateOfBirth).getTime()) / (365.25 * 86400000)) : null;
  const termRate = data.term?.marked ? Math.round((100 * data.term.present) / data.term.marked) : null;
  const balance = fees.data?.balance ?? fees.data?.summary?.balance;
  const seesResults = !!may.results;
  const someResults = Array.isArray(may.results);
  const tabs = [
    ['overview', 'Overview'],
    ...(may.attendance ? [['attendance', 'Attendance']] : []),
    ...(seesResults ? [['academics', 'Progress & results']] : []),
    ...(may.fees ? [['fees', 'Fees']] : []),
    ...(may.transport || may.health || may.healthAlerts || may.library ? [['campus', may.transport && may.health ? 'Transport & health' : may.health || may.healthAlerts ? 'Health' : may.transport ? 'Transport' : 'Library']] : []),
    ...(may.attendance || seesResults ? [['calendar', 'Calendar']] : []),
  ] as [typeof tab, string][];
  const facts: [string, string][] = [
    ['Admission no.', data.admissionNo],
    ...(may.personal ? [['UPI / assessment no.', data.upi ?? '—'] as [string, string]] : []),
    [t.Class, data.className ?? 'Not placed'],
    [t.Level, data.levelName ?? '—'],
    ['Room', data.room ?? '—'],
    ...(may.personal ? ([['Gender', data.gender ? data.gender[0].toUpperCase() + data.gender.slice(1) : '—'],
      ['Date of birth', data.dateOfBirth ? `${fmtDate(data.dateOfBirth, { day: 'numeric', month: 'short', year: 'numeric' })}${age != null ? ` (${age} yrs)` : ''}` : '—'],
      ['Admitted', data.admittedOn ? fmtDate(data.admittedOn, { day: 'numeric', month: 'short', year: 'numeric' }) : '—']] as [string, string][]) : []),
    ['Status', data.status[0].toUpperCase() + data.status.slice(1)],
    ['Owlbrain account', data.hasAccount ? 'Yes, signs in' : 'No'],
  ];
  return (
    <div>
      <button onClick={() => navigate(-1)} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back</button>
      <div className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar name={`${data.firstName} ${data.lastName}`} size={56} />
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{data.firstName} {data.otherNames ? `${data.otherNames} ` : ''}{data.lastName}</h1>
            <p className="text-sm text-ink-soft">Adm. {data.admissionNo} · {data.className ?? `No ${t.klass}`}{age != null && ` · ${age} yrs`}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Badge tone={data.status === 'active' ? 'ok' : 'neutral'}>{data.status}</Badge>
              {termRate != null && <Badge tone={termRate >= 90 ? 'ok' : termRate >= 80 ? 'warn' : 'bad'}>{termRate}% attendance this {t.period}</Badge>}
              {typeof balance === 'number' && <Badge tone={balance > 0 ? 'warn' : 'ok'}>{balance > 0 ? `${fmtMoney(balance)} fees due` : 'Fees cleared'}</Badge>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.guardians[0]?.phone && <a href={`tel:${data.guardians[0].phone}`}><Button variant="secondary"><Phone className="h-4 w-4" /> Call {t.guardian}</Button></a>}
          {seesResults && <Link to={`/app/report-cards/${data.id}`}><Button variant="secondary">{t.ReportCard}</Button></Link>}
          {may.fees && <Link to={`/app/finance/learners/${data.id}`}><Button variant="secondary">Fee statement</Button></Link>}
          {can('students.manage') && <TransferOutButton studentId={data.id} firstName={data.firstName} onChanged={reload} />}
        </div>
      </div>

      <div className="mb-4 -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <div className="flex w-max gap-1 rounded-xl bg-surface-sunken p-1">
          {tabs.map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)} className={clsx('whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition', tab === k ? 'bg-white text-ink shadow-sm' : 'text-ink-soft hover:text-ink')}>{label}</button>
          ))}
        </div>
      </div>

      {!may.everything && <p className="caption-5 mb-4 flex items-start gap-1.5 text-ink-soft"><ShieldCheck className="mt-px h-4 w-4 shrink-0" /> You see what your job needs{someResults ? say(', including results in your learning areas only') : ''}. Ask the school office for anything else.</p>}

      {tab === 'overview' && (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            {seesResults && <Suspense fallback={<Skeleton className="h-72" />}><LearnerProgress studentId={data.id} /></Suspense>}
            <Card title="Personal details">
              <dl className="grid divide-y divide-surface-line text-sm sm:grid-cols-2 sm:divide-y-0">
                {facts.map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3 border-surface-line px-5 py-2.5 sm:border-b"><dt className="text-ink-soft">{k}</dt><dd className="truncate text-right font-medium">{v}</dd></div>
                ))}
              </dl>
            </Card>
            {may.family && <Card title={`${t.Guardian}s & emergency contacts`} subtitle="Who to call, who may pick up, who gets SMS">
              <ul className="divide-y divide-surface-line">
                {data.guardians.map((g: any) => (
                  <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{g.fullName} {g.isPrimary && <Badge tone="brand">Primary</Badge>}</p>
                      <p className="text-xs capitalize text-ink-soft">{g.relationship} · {g.phone}{g.email && ` · ${g.email}`}</p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {can('students.manage') ? (
                          <>
                            <GuardianToggle on={g.canPickup} label={g.canPickup ? 'May pick up' : 'Not authorised to pick up'} onChange={(v) => updateGuardian(g.id, { canPickup: v })} />
                            <GuardianToggle on={g.receivesNotifications} label={g.receivesNotifications ? 'Gets alerts' : 'No alerts'} onChange={(v) => updateGuardian(g.id, { receivesNotifications: v })} />
                            {!g.isPrimary && <button onClick={() => updateGuardian(g.id, { isPrimary: true })} className="rounded-full px-2 py-0.5 text-xs font-semibold text-brand hover:bg-brand-soft">Make primary</button>}
                          </>
                        ) : (
                          <>
                            <Badge tone={g.canPickup ? 'ok' : 'bad'}>{g.canPickup ? 'May pick up' : 'Not authorised to pick up'}</Badge>
                            {g.receivesNotifications && <Badge>Gets alerts</Badge>}
                          </>
                        )}
                        {g.hasPortal && <Badge tone="brand">{say('Uses parent portal')}</Badge>}
                      </div>
                    </div>
                    <a href={`tel:${g.phone}`} className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label={`Call ${g.fullName}`}><Phone className="h-4 w-4" /></a>
                  </li>
                ))}
              </ul>
            </Card>}
          </div>
          <div className="space-y-4">
            <Card title={`${t.Class} ${t.teacher}`}>
              <div className="flex items-center justify-between gap-3 px-5 py-3">
                {data.classTeacherId ? <Link to={`/app/staff/${data.classTeacherId}`} className="text-sm font-medium hover:text-brand">{data.classTeacher}</Link> : <span className="text-sm text-ink-soft">Not yet assigned</span>}
                {data.classTeacherPhone && <a href={`tel:${data.classTeacherPhone}`} className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label={say('Call class teacher')}><Phone className="h-4 w-4" /></a>}
              </div>
            </Card>
            {data.siblings.length > 0 && (
              <Card title="Siblings in this school">
                <ul className="divide-y divide-surface-line">
                  {data.siblings.map((s: any) => (
                    <li key={s.id}><Link to={`/app/students/${s.id}`} className="flex items-center justify-between px-5 py-2.5 text-sm hover:bg-surface-sunken"><span className="font-medium">{s.name}</span><span className="text-xs text-ink-soft">{s.className}</span></Link></li>
                  ))}
                </ul>
              </Card>
            )}
            {may.consents && <Card title="Consent on record" subtitle="Kenya Data Protection Act 2019">
              <ul className="divide-y divide-surface-line">
                {data.consents.map((c: any) => (
                  <li key={c.purpose} className="flex items-center justify-between px-5 py-2 text-sm"><span>{PURPOSE[c.purpose] ?? c.purpose}</span><Badge tone={c.granted ? 'ok' : 'neutral'}>{c.granted ? 'Granted' : 'Declined'}</Badge></li>
                ))}
              </ul>
            </Card>}
          </div>
        </div>
      )}

      {tab === 'attendance' && (
        <Card title="Attendance" subtitle={data.term ? `${data.term.name}: ${data.term.present} of ${data.term.marked} days present · ${data.term.absent} absent · ${data.term.late} late` : 'Last 30 recorded days'}>
          <div className="grid grid-cols-4 gap-3 border-b border-surface-line p-5 text-center">
            {(['present', 'late', 'absent', 'excused'] as const).map((k) => <div key={k}><p className={clsx('text-xl font-semibold', k === 'absent' && summary![k] >= 3 && 'text-bad')}>{summary![k]}</p><p className="text-xs capitalize text-ink-soft">{k}</p></div>)}
          </div>
          <div className="flex flex-wrap gap-1.5 p-5">
            {[...data.attendance].reverse().map((a: any) => (
              <span key={a.date} title={`${fmtDate(a.date)}: ${a.status}${a.note ? ` (${a.note})` : ''}`} className={clsx('h-6 w-6 rounded', { present: 'bg-growth', late: 'bg-amber-400', absent: 'bg-red-500', excused: 'bg-sky-400' }[a.status as string])} />
            ))}
            {data.attendance.length === 0 && <p className="text-sm text-ink-soft">No attendance recorded yet.</p>}
          </div>
          {data.attendance.some((a: any) => a.note) && (
            <ul className="divide-y divide-surface-line border-t border-surface-line">
              {data.attendance.filter((a: any) => a.note).slice(0, 6).map((a: any) => (
                <li key={a.date} className="flex justify-between gap-3 px-5 py-2 text-sm"><span>{fmtDate(a.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span><span className="text-ink-soft">{a.note}</span></li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === 'academics' && (
        <div className="space-y-4">
          {seesResults && <Suspense fallback={<Skeleton className="h-72" />}><LearnerProgress studentId={data.id} /></Suspense>}
          {!someResults && <ReportCardView studentId={data.id} compact />}
        </div>
      )}

      {tab === 'fees' && (
        <Card title="Fees" action={<Link to={`/app/finance/learners/${data.id}`} className="text-xs font-medium text-brand">Full statement →</Link>}>
          {fees.error ? <p className="px-5 py-6 text-sm text-ink-soft">Fee details are not available.</p> : !fees.data ? <div className="p-5"><Spinner /></div> : (
            <div className="grid grid-cols-3 gap-3 p-5 text-center">
              <div><p className="text-xs text-ink-soft">Billed</p><p className="text-lg font-semibold">{fmtMoney(fees.data.billed ?? fees.data.summary?.billed ?? 0)}</p></div>
              <div><p className="text-xs text-ink-soft">Paid</p><p className="text-lg font-semibold text-growth">{fmtMoney(fees.data.paid ?? fees.data.summary?.paid ?? 0)}</p></div>
              <div><p className="text-xs text-ink-soft">Balance</p><p className={clsx('text-lg font-semibold', (balance ?? 0) > 0 && 'text-bad')}>{fmtMoney(balance ?? 0)}</p></div>
            </div>
          )}
        </Card>
      )}

      {tab === 'campus' && <LearnerCampusPanel studentId={data.id} />}
      {tab === 'calendar' && <PersonCalendarPanel studentId={data.id} />}
    </div>
  );
}

// ═════════════ Staff profile
const EMPLOYMENT: Record<string, string> = { permanent: 'Permanent (TSC)', contract: 'Contract', bom: 'BOM', intern: 'Intern', volunteer: 'Volunteer' };
const hhmm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—');

export function StaffDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, reload } = useApi<any>(`/staff/${id}`);
  const [editing, setEditing] = useState(false);
  const [invite, setInvite] = useState<InviteResult | null>(null);
  const summary = useMemo(() => {
    if (!data) return null;
    const a = data.attendance as any[];
    const present = a.filter((r) => r.clockInAt).length;
    const late = a.filter((r) => r.status === 'late').length;
    return { onTime: present ? Math.round((100 * (present - late)) / present) : null };
  }, [data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const subjectsByClass = (data.teaching as any[]).reduce<Record<string, { id: string; subjects: string[] }>>((m, t) => {
    (m[t.className] ??= { id: t.classId, subjects: [] }).subjects.push(t.subject);
    return m;
  }, {});
  const facts: [string, string][] = [
    ['Phone', data.phone ?? '—'],
    ['Email', data.email ?? '—'],
    ['Staff number', data.staffNo],
    ['TSC number', data.tscNo ?? '—'],
    ['Employment', EMPLOYMENT[data.employmentType] ?? data.employmentType],
    ['Department', data.department ?? '—'],
    ['On Owlbrain since', fmtDate(data.joinedAt, { day: 'numeric', month: 'short', year: 'numeric' })],
    ['Last signed in', data.lastLoginAt ? fmtDate(data.lastLoginAt, { day: 'numeric', month: 'short', year: 'numeric' }) : data.userId ? 'Not yet' : 'No account'],
  ];
  return (
    <div>
      <button onClick={() => navigate(-1)} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back</button>
      <Modal open={!!invite} onClose={() => setInvite(null)} title="Invitation sent">
        {invite?.url && <InviteLinkBody name={invite.name} url={invite.url} emailed={invite.emailed} email={invite.email} />}
      </Modal>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          <Avatar name={data.fullName} size={56} />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{data.fullName}</h1>
            <p className="text-sm text-ink-soft">
              {data.jobTitle}{data.department && ` · ${data.department}`} · {data.staffNo}{data.tscNo && ` · TSC ${data.tscNo}`}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Badge tone={data.status === 'active' ? 'ok' : data.status === 'on_leave' ? 'warn' : 'neutral'}>{data.status === 'on_leave' ? 'On leave' : data.status === 'exited' ? 'Left the school' : 'Active'}</Badge>
              <Badge>{EMPLOYMENT[data.employmentType] ?? data.employmentType}</Badge>
              {data.roles.map((r: any) => <Badge key={r.id} tone="brand">{r.name}</Badge>)}
              {!data.userId && <Badge tone={data.invitePending ? 'warn' : 'neutral'}>{data.invitePending ? 'Invite pending' : 'No account'}</Badge>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.userId && <Link to={`/app/people/${data.userId}`}><Button variant="secondary">Profile</Button></Link>}
          {data.phone && <a href={`tel:${data.phone}`}><Button variant="secondary"><Phone className="h-4 w-4" /> Call</Button></a>}
          {data.email && <a href={`mailto:${data.email}`}><Button variant="secondary"><Mail className="h-4 w-4" /> Email</Button></a>}
          {can('payroll.manage') && <Link to={`/app/payroll?tab=people&staff=${data.id}`}><Button variant="secondary">Employment &amp; pay</Button></Link>}
          {!data.userId && data.email && can('users.invite') && <ResendInvite staff={data} onInvite={(r) => { reload(); setInvite(r); }} />}
          {data.canEdit && <Button onClick={() => setEditing(true)}>Edit details</Button>}
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card p-4"><p className="text-xs text-ink-soft">{say('Class teacher of')}</p><p className="mt-1 text-2xl font-semibold">{data.classTeacherOf.length}</p></div>
        <div className="card p-4"><p className="text-xs text-ink-soft">{say('Learning areas taught')}</p><p className="mt-1 text-2xl font-semibold">{data.teaching.length}</p></div>
        <div className="card p-4"><p className="text-xs text-ink-soft">{say('Learners taught · lessons/week')}</p><p className="mt-1 text-2xl font-semibold">{data.learnersTaught} <span className="text-base font-normal text-ink-soft">· {data.lessonsPerWeek ?? 0}</span></p></div>
        <div className="card p-4"><p className="text-xs text-ink-soft">On time (last 30 days)</p><p className={clsx('mt-1 text-2xl font-semibold', summary?.onTime != null && summary.onTime < 80 && 'text-bad')}>{summary?.onTime != null ? `${summary.onTime}%` : '—'}</p></div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Teaching" subtitle={data.isTeaching ? say('Classes and learning areas this term') : 'Non-teaching staff'}>
            {Object.keys(subjectsByClass).length === 0 && data.classTeacherOf.length === 0 ? (
              <p className="px-5 py-6 text-sm text-ink-soft">{data.isTeaching ? say('No classes allocated yet. Allocate learning areas from a class page.') : 'This person does not teach.'}</p>
            ) : (
              <ul className="divide-y divide-surface-line">
                {data.classTeacherOf.map((c: any) => (
                  <li key={c.id}>
                    <Link to={`/app/classes/${c.id}`} className="flex items-center justify-between px-5 py-3 hover:bg-surface-sunken">
                      <span className="text-sm font-medium">{c.name}</span>
                      <span className="flex items-center gap-2 text-xs text-ink-soft"><Badge tone="brand">{say('Class teacher')}</Badge>{c.learners}{say(' learners')}</span>
                    </Link>
                  </li>
                ))}
                {Object.entries(subjectsByClass).map(([cls, v]) => (
                  <li key={cls}>
                    <Link to={`/app/classes/${v.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-surface-sunken">
                      <span className="text-sm font-medium">{cls}</span>
                      <span className="text-right text-xs text-ink-soft">{v.subjects.join(', ')}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <PersonCalendarPanel staffId={data.id} />
          <Card title="Clock-in history" subtitle="Last 30 recorded days">
            {data.attendance.length === 0 ? (
              <p className="px-5 py-6 text-sm text-ink-soft">No clock-ins recorded yet.</p>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5 border-b border-surface-line p-5">
                  {[...data.attendance].reverse().map((a: any) => (
                    <span key={a.date} title={`${fmtDate(a.date)}: ${a.status === 'late' ? 'late' : a.clockInAt ? 'on time' : a.status}`} className={clsx('h-6 w-6 rounded', a.status === 'late' ? 'bg-amber-400' : a.status === 'leave' ? 'bg-sky-400' : a.clockInAt ? 'bg-growth' : 'bg-red-500')} />
                  ))}
                </div>
                <ul className="divide-y divide-surface-line">
                  {data.attendance.slice(0, 8).map((a: any) => (
                    <li key={a.date} className="flex items-center justify-between px-5 py-2 text-sm">
                      <span>{fmtDate(a.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                      <span className="flex items-center gap-2 text-xs text-ink-soft">
                        {hhmm(a.clockInAt)} → {hhmm(a.clockOutAt)}
                        <Badge tone={a.status === 'late' ? 'warn' : a.status === 'leave' ? 'brand' : 'ok'}>{a.status === 'late' ? 'Late' : a.status === 'leave' ? 'On leave' : 'On time'}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Leave this year" subtitle={data.leaveUsed?.length ? data.leaveUsed.map((l: any) => `${l.kind}: ${l.days} day${l.days === 1 ? '' : 's'}`).join(' · ') : 'No leave taken this year'}>
            {data.leave?.length ? (
              <ul className="divide-y divide-surface-line">
                {data.leave.slice(0, 5).map((l: any) => (
                  <li key={l.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                    <span className="min-w-0"><span className="font-medium capitalize">{l.kind}</span><span className="block truncate text-xs text-ink-soft">{fmtDate(l.startsOn)} – {fmtDate(l.endsOn)} · {l.days} day{l.days === 1 ? '' : 's'}</span></span>
                    <Badge tone={l.status === 'approved' ? 'ok' : l.status === 'pending' ? 'warn' : 'neutral'}>{l.status}</Badge>
                  </li>
                ))}
              </ul>
            ) : <p className="px-5 py-4 text-sm text-ink-soft">No leave requests.</p>}
          </Card>
          <StaffCampusPanel staffId={data.id} />
          <Card title="Contact & employment">
            <dl className="divide-y divide-surface-line text-sm">
              {facts.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 px-5 py-2.5"><dt className="text-ink-soft">{k}</dt><dd className="truncate text-right font-medium">{v}</dd></div>
              ))}
            </dl>
          </Card>
          {(can('timetable.view', 'timetable.manage') || can('leave.manage') || (can('roles.manage') && data.userId)) && (
            <Card title="Quick links">
              <div className="flex flex-col p-2 text-sm">
                {can('timetable.view', 'timetable.manage') && data.isTeaching && <Link to={`/app/timetable?teacherId=${data.id}`} className="rounded-lg px-3 py-2 hover:bg-surface-sunken">View timetable</Link>}
                {can('leave.manage') && <Link to="/app/leave" className="rounded-lg px-3 py-2 hover:bg-surface-sunken">Leave requests</Link>}
                {can('roles.manage') && data.userId && <Link to="/app/roles" className="rounded-lg px-3 py-2 hover:bg-surface-sunken">Roles & permissions</Link>}
              </div>
            </Card>
          )}
        </div>
      </div>
      {editing && (
        <EditStaff
          staff={data}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            toast('Staff details saved');
            reload();
          }}
        />
      )}
    </div>
  );
}

function EditStaff({ staff, onClose, onSaved }: { staff: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ fullName: staff.fullName, email: staff.email ?? '', phone: staff.phone ?? '', tscNo: staff.tscNo ?? '', jobTitle: staff.jobTitle, employmentType: staff.employmentType, status: staff.status, isTeaching: staff.isTeaching });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.patch(`/staff/${staff.id}`, f);
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Edit ${staff.fullName.split(' ')[0]}’s details`}>
      <div className="space-y-4">
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Full name" error={fieldError(err, 'fullName')}><Input value={f.fullName} onChange={(e) => set('fullName', e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone" error={fieldError(err, 'phone')}><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="07…" /></Field>
          <Field label="Email" error={fieldError(err, 'email')}><Input value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
          <Field label="Job title" error={fieldError(err, 'jobTitle')}><Input value={f.jobTitle} onChange={(e) => set('jobTitle', e.target.value)} /></Field>
          <Field label="TSC number"><Input value={f.tscNo} onChange={(e) => set('tscNo', e.target.value)} /></Field>
          <Field label="Employment">
            <Select value={f.employmentType} onChange={(e) => set('employmentType', e.target.value)}>
              {Object.entries(EMPLOYMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={f.status} onChange={(e) => set('status', e.target.value)}>
              <option value="active">Active</option>
              <option value="on_leave">On leave</option>
              <option value="exited">Left the school</option>
            </Select>
          </Field>
        </div>
        <Checkbox label={say('Teaches classes')} checked={f.isTeaching} onChange={(v) => set('isTeaching', v)} />
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save changes</Button></div>
      </div>
    </Modal>
  );
}

/** Small pill switch used for guardian permissions on the learner profile. */
function GuardianToggle({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={clsx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold transition', on ? 'bg-growth-soft text-growth' : 'bg-red-50 text-red-700')}
    >
      <span className={clsx('h-2 w-2 rounded-full', on ? 'bg-growth' : 'bg-red-500')} />
      {label}
    </button>
  );
}
