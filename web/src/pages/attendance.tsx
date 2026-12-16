import { say } from '../lib/say';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import QRCode from 'qrcode';
import { ArrowLeft, CheckCheck, QrCode, WifiOff, Maximize2 } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtLongDate, fmtTime, pct, schoolToday } from '../lib/format';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Input, PageHeader, Progress, Spinner, useToast } from '../components/ui';
import { TeacherDashboard } from './dashboards/Others';
import { discardQueued, enqueueRegister, flushQueue, onQueueChange, queuedFor, readQueue } from '../pwa/registerQueue';

export function AttendancePage() {
  const { can } = useAuth();
  if (!can('attendance.view')) return <TeacherDashboard />;
  return <AttendanceOverview />;
}

function AttendanceOverview() {
  const today = schoolToday();
  const [date, setDate] = useState(today);
  const { data, error, loading, reload } = useApi<any>(`/attendance/overview?date=${date}`);
  const [tab, setTab] = useState<'learners' | 'staff'>('learners');
  const { can } = useAuth();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const waiting = useQueueCount();
  const totals = data?.classes.reduce((a: any, c: any) => ({ learners: a.learners + c.learners, present: a.present + c.present + c.late, absent: a.absent + c.absent, taken: a.taken + (c.recordedAt ? 1 : 0) }), { learners: 0, present: 0, absent: 0, taken: 0 });
  return (
    <div>
      <PageHeader
        title="Attendance"
        description={fmtLongDate(date)}
        actions={
          <>
            <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value || today)} className="w-auto" />
            {can('attendance.kiosk') && <Link to="/app/attendance/kiosk"><Button variant="secondary"><QrCode className="h-4 w-4" /> Gate kiosk</Button></Link>}
          </>
        }
      />
      {waiting > 0 && <QueueBanner count={waiting} onSynced={reload} />}
      <div className="mb-4 inline-flex rounded-lg border border-surface-line bg-white p-0.5 text-sm" role="tablist">
        {(['learners', 'staff'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={clsx('rounded-md px-4 py-1.5 capitalize', tab === t ? 'bg-brand text-white' : 'text-ink-soft')}>{say(t)}</button>
        ))}
      </div>
      {loading && !data ? <Spinner /> : tab === 'learners' ? (
        <Card title={`${totals.taken} of ${data.classes.filter((c: any) => c.learners).length} registers taken`} subtitle={`${totals.present} present · ${totals.absent} absent`}>
          <div className="overflow-x-auto">
            <table className="w-full md:min-w-[640px]">
              <thead className="border-b border-surface-line bg-surface-sunken/60"><tr><th className="th">{say('Class')}</th><th className="th hidden md:table-cell">{say('Class teacher')}</th><th className="th">Present</th><th className="th hidden sm:table-cell">Absent</th><th className="th hidden sm:table-cell">Late</th><th className="th hidden sm:table-cell">Taken at</th><th className="th" /></tr></thead>
              <tbody className="divide-y divide-surface-line">
                {data.classes.map((c: any) => {
                  const marked = c.present + c.late + c.absent + c.excused;
                  const r = pct(c.present + c.late, marked);
                  return (
                    <tr key={c.id}>
                      <td className="td font-medium">{c.name}{!c.recordedAt && c.learners > 0 && <span className="block text-xs font-normal text-warn sm:hidden">Not taken</span>}</td>
                      <td className="td hidden text-ink-soft md:table-cell">{c.classTeacher ?? <span className="text-warn">Unassigned</span>}</td>
                      <td className="td">{marked ? <div className="flex items-center gap-2"><div className="hidden w-20 sm:block"><Progress value={r ?? 0} tone={r! >= 90 ? 'ok' : r! >= 85 ? 'warn' : 'bad'} /></div><span className="text-xs tabular-nums">{c.present + c.late}/{c.learners}</span></div> : '—'}</td>
                      <td className="td hidden tabular-nums sm:table-cell">{marked ? c.absent : '—'}</td>
                      <td className="td hidden tabular-nums sm:table-cell">{marked ? c.late : '—'}</td>
                      <td className="td hidden text-xs sm:table-cell">{c.recordedAt ? fmtTime(c.recordedAt) : c.learners ? <Badge tone="warn">Not taken</Badge> : <span className="text-ink-faint">{say('No learners')}</span>}</td>
                      <td className="td text-right">{c.learners > 0 && <Link to={`/app/attendance/register/${c.id}?date=${date}`} className="text-xs font-medium text-brand">{c.recordedAt ? 'View' : 'Take'} →</Link>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <Card title={`${data.staff.filter((s: any) => s.clockInAt).length} of ${data.staff.length} staff clocked in`}>
          <div className="overflow-x-auto">
            <table className="w-full md:min-w-[640px]">
              <thead className="border-b border-surface-line bg-surface-sunken/60"><tr><th className="th">Staff</th><th className="th">In</th><th className="th hidden sm:table-cell">Out</th><th className="th">Status</th><th className="th hidden md:table-cell">Method</th></tr></thead>
              <tbody className="divide-y divide-surface-line">
                {data.staff.map((s: any) => (
                  <tr key={s.id}>
                    <td className="td"><div className="flex items-center gap-2.5"><Avatar name={s.fullName} size={28} /><span><span className="font-medium">{s.fullName}</span><span className="block text-xs text-ink-soft">{s.jobTitle}</span></span></div></td>
                    <td className="td tabular-nums">{fmtTime(s.clockInAt)}</td>
                    <td className="td hidden tabular-nums sm:table-cell">{fmtTime(s.clockOutAt)}{s.earlyDeparture && <Badge tone="warn" className="ml-1">Early</Badge>}</td>
                    <td className="td">{s.clockInAt ? <Badge tone={s.status === 'late' ? 'warn' : 'ok'}>{s.status === 'late' ? 'Late' : 'On time'}</Badge> : s.status === 'leave' ? <Badge tone="brand">Leave</Badge> : <Badge tone="bad">Not in</Badge>}</td>
                    <td className="td hidden text-xs text-ink-soft md:table-cell">{s.method ? (s.method === 'qr' ? 'Gate QR' : s.selfReported ? 'Self-reported' : s.method) : '—'}{s.duplicateScans > 0 && <span className="ml-1 text-ink-faint">· {s.duplicateScans} repeat scan{s.duplicateScans > 1 ? 's' : ''}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

type Status = 'present' | 'absent' | 'late' | 'excused';
const STATUSES: { key: Status; label: string; short: string; on: string }[] = [
  { key: 'present', label: 'Present', short: 'P', on: 'bg-growth text-white border-growth' },
  { key: 'late', label: 'Late', short: 'L', on: 'bg-amber-400 text-white border-amber-400' },
  { key: 'absent', label: 'Absent', short: 'A', on: 'bg-red-500 text-white border-red-500' },
  { key: 'excused', label: 'Excused', short: 'E', on: 'bg-sky-500 text-white border-sky-500' },
];

/** Fast, phone-friendly register. Unsaved marks survive a dropped connection and retry safely. */
export function RegisterPage() {
  const { classId } = useParams();
  const date = new URLSearchParams(location.search).get('date') ?? schoolToday();
  const { data, error, reload } = useApi<any>(`/attendance/register?classId=${classId}&date=${date}`);
  const draftKey = `register:${classId}:${date}`;
  const [marks, setMarks] = useState<Record<string, Status>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [saved, setSaved] = useState<any>(null);
  const [queued, setQueued] = useState(() => (classId ? queuedFor(classId, date) : null));
  const toast = useToast();
  const refs = useRef<Record<string, string>>({});

  // Follow the offline queue: when this register syncs in the background, refresh it.
  useEffect(() => {
    if (!classId) return;
    const off = onQueueChange(() => setQueued(queuedFor(classId, date)));
    const synced = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.classId === classId && d?.date === date) {
        toast('Register synced');
        reload();
      }
    };
    window.addEventListener('eduos:register-synced', synced);
    return () => { off(); window.removeEventListener('eduos:register-synced', synced); };
  }, [classId, date, reload, toast]);

  useEffect(() => {
    if (!data) return;
    let draft: any = null;
    try { draft = JSON.parse(localStorage.getItem(draftKey) ?? 'null'); } catch { /* storage unavailable */ }
    const m: Record<string, Status> = {};
    const n: Record<string, string> = {};
    data.entries.forEach((e: any) => { if (e.status) m[e.studentId] = e.status; if (e.note) n[e.studentId] = e.note; });
    // A register saved offline and still waiting wins: it is what the teacher last submitted.
    const q = classId ? queuedFor(classId, date) : null;
    if (q) {
      q.entries.forEach((e) => { m[e.studentId] = e.status as Status; if (e.note) n[e.studentId] = e.note; refs.current[e.studentId] = e.clientRef; });
      setMarks(m);
      setNotes(n);
      return;
    }
    setMarks(draft?.marks ?? m);
    setNotes(draft?.notes ?? n);
    if (draft) setOffline(true);
  }, [data, draftKey]);

  const dirty = useMemo(() => data?.entries.some((e: any) => (marks[e.studentId] ?? null) !== (e.status ?? null) || (notes[e.studentId] ?? '') !== (e.note ?? '')), [data, marks, notes]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;

  const set = (id: string, s: Status) => setMarks((m) => ({ ...m, [id]: s }));
  const unmarked = data.entries.filter((e: any) => !marks[e.studentId]);
  const counts = STATUSES.map((s) => ({ ...s, n: Object.values(marks).filter((v) => v === s.key).length }));

  const save = async () => {
    if (unmarked.length) return toast(say`${unmarked.length} learner(s) still unmarked`, 'bad');
    setBusy(true);
    const entries = data.entries.map((e: any) => {
      // A stable client reference per learner+date makes retries idempotent.
      refs.current[e.studentId] ??= `${date}:${e.studentId}:${Math.random().toString(36).slice(2, 8)}`;
      return { studentId: e.studentId, status: marks[e.studentId], note: notes[e.studentId] || undefined, clientRef: refs.current[e.studentId] };
    });
    const keepOffline = () => {
      enqueueRegister({ classId: classId!, className: data.class.name, date, entries });
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      setOffline(false);
      toast('Saved on this device. It will sync automatically when you are back online.');
    };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      keepOffline();
      setBusy(false);
      return;
    }
    try {
      const r = await api.post<any>('/attendance/register', { classId, date, entries });
      if (classId && queuedFor(classId, date)) discardQueued(`${classId}:${date}`);
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      setOffline(false);
      setSaved(r);
      toast(`Register saved: ${r.absent} absent`);
      reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        keepOffline();
      } else {
        const first = e instanceof ApiError && e.fields ? Object.values(e.fields)[0]?.[0] : undefined;
        toast(first ? `${e instanceof Error ? e.message : 'Error'}: ${first}` : (e as Error).message, 'bad');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl pb-24">
      <Link to="/app/attendance" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Attendance</Link>
      <PageHeader
        title={`${data.class.name} register`}
        description={<>{fmtLongDate(date)}{data.recordedAt && <> · last saved {fmtTime(data.recordedAt)}{data.recordedBy && ` by ${data.recordedBy}`}</>}</>}
        actions={<Button variant="secondary" onClick={() => setMarks((m) => Object.fromEntries(data.entries.map((e: any) => [e.studentId, m[e.studentId] ?? 'present'])))}><CheckCheck className="h-4 w-4" /> Mark rest present</Button>}
      />
      {queued && (
        <div className="mb-3">
          <Alert tone={queued.error ? 'bad' : 'brand'} title={queued.error ? 'This register could not sync' : 'Saved on this device · waiting to sync'}>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="flex min-w-0 items-center gap-1.5"><WifiOff className="h-3.5 w-3.5 shrink-0" /> {queued.error ?? `Saved at ${fmtTime(queued.queuedAt)}. It goes to the server on its own as soon as you are online.`}</span>
              <button className="font-semibold underline underline-offset-2" onClick={async () => { const r = await flushQueue(); if (!r.sent && !navigator.onLine) toast('Still offline. We will keep trying.'); }}>Sync now</button>
              {queued.error && <button className="font-semibold underline underline-offset-2" onClick={() => discardQueued(queued.id)}>Discard offline copy</button>}
            </span>
          </Alert>
        </div>
      )}
      {offline && <div className="mb-3"><Alert tone="warn" title="Unsaved marks on this device"><span className="flex items-center gap-1.5"><WifiOff className="h-3.5 w-3.5" /> These marks haven’t reached the server yet. Save when you’re back online.</span></Alert></div>}
      {saved?.guardianNotifications && (saved.guardianNotifications.queued > 0 || saved.guardianNotifications.skipped > 0) && (
        <div className="mb-3">
          <Alert tone="brand" title={say`${saved.guardianNotifications.queued} guardian SMS alert${saved.guardianNotifications.queued === 1 ? '' : 's'} queued`}>
            {saved.guardianNotifications.provider === 'simulated' ? 'Simulated: recorded in Messages & SMS but not sent until an SMS provider is connected. ' : say('Guardians will receive an SMS shortly. ')}
            {saved.guardianNotifications.skipped > 0 && `${saved.guardianNotifications.skipped} skipped (no SMS consent or already alerted today).`}
          </Alert>
        </div>
      )}
      {data.entries.length === 0 ? <Card><EmptyState title={say('No learners in this class')} /></Card> : (
        <Card>
          <ul className="divide-y divide-surface-line">
            {data.entries.map((e: any) => (
              <li key={e.studentId} className="px-4 py-2.5 sm:px-5">
                <div className="flex items-center gap-3">
                  <Avatar name={`${e.firstName} ${e.lastName}`} size={32} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{e.firstName} {e.lastName}</p>
                    <p className="text-xs text-ink-soft">{e.admissionNo}{e.recentAbsences >= 2 && <span className="text-bad"> · {e.recentAbsences} absences in 10 days</span>}</p>
                  </div>
                  <div className="flex gap-1" role="radiogroup" aria-label={`Attendance for ${e.firstName}`}>
                    {STATUSES.map((s) => (
                      <button key={s.key} role="radio" aria-checked={marks[e.studentId] === s.key} aria-label={s.label} title={s.label} disabled={!data.canEdit} onClick={() => set(e.studentId, s.key)}
                        className={clsx('h-9 w-9 rounded-lg border text-sm font-semibold transition sm:w-auto sm:px-3', marks[e.studentId] === s.key ? s.on : 'border-surface-line bg-white text-ink-soft hover:border-surface-line')}>
                        <span className="sm:hidden">{s.short}</span><span className="hidden sm:inline">{s.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {(marks[e.studentId] === 'absent' || marks[e.studentId] === 'excused') && (
                  <Input className="mt-2 py-1.5 text-sm" placeholder={say('Reason, if known (e.g. unwell, guardian called)')} value={notes[e.studentId] ?? ''} onChange={(ev) => setNotes((n) => ({ ...n, [e.studentId]: ev.target.value }))} maxLength={200} />
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {data.canEdit && data.entries.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-surface-line bg-white/95 backdrop-blur lg:left-64">
          <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
            <div className="flex flex-1 flex-wrap gap-x-3 gap-y-1 text-xs">
              {counts.map((c) => <span key={c.key}><span className="font-semibold tabular-nums">{c.n}</span> {c.label.toLowerCase()}</span>)}
              {unmarked.length > 0 && <span className="text-warn">{unmarked.length} unmarked</span>}
            </div>
            <Button size="lg" loading={busy} onClick={save} disabled={!dirty && !offline && !queued && data.taken}>{data.taken ? 'Save changes' : 'Submit register'}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Full-screen QR for any phone, tablet or computer at the gate (the guard's phone is enough). Token rotates every 30 seconds. */
export function KioskPage() {
  const { me } = useAuth();
  const [state, setState] = useState<{ url: string; secondsLeft: number } | null>(null);
  const [err, setErr] = useState<Error | null>(null);
  const [svg, setSvg] = useState('');
  const [left, setLeft] = useState(0);
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const r = await api.get<any>('/attendance/kiosk');
        setState(r);
        setLeft(r.secondsLeft);
        setSvg(await QRCode.toString(r.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }));
        setErr(null);
        timer = setTimeout(load, r.secondsLeft * 1000 + 300);
      } catch (e) {
        setErr(e as Error);
        timer = setTimeout(load, 5000);
      }
    };
    load();
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    const t = setInterval(() => { setLeft((l) => Math.max(0, l - 1)); setNow(new Date()); }, 1000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-navy p-6 text-white">
      <Link to="/app" className="absolute left-5 top-5 inline-flex items-center gap-1 text-sm text-white/60 hover:text-white"><ArrowLeft className="h-4 w-4" /> Back</Link>
      <button onClick={() => document.documentElement.requestFullscreen?.()} className="absolute right-5 top-5 rounded-lg p-2 text-white/60 hover:text-white" aria-label="Full screen"><Maximize2 className="h-5 w-5" /></button>
      <p className="text-sm font-medium uppercase tracking-widest text-sky">{me?.institution?.name}</p>
      <p className="mt-2 text-5xl font-semibold tabular-nums">{fmtTime(now.toISOString())}</p>
      <div className="mt-8 rounded-3xl bg-white p-5 shadow-2xl">
        {svg ? <div className="h-64 w-64 sm:h-80 sm:w-80 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="flex h-64 w-64 items-center justify-center text-ink-soft sm:h-80 sm:w-80">{err ? 'Reconnecting…' : 'Loading…'}</div>}
      </div>
      <p className="mt-6 text-xl font-medium">Staff: scan with your phone camera to clock in or out</p>
      <div className="mt-4 h-1.5 w-64 overflow-hidden rounded-full bg-white/15"><div className="h-full bg-growth transition-all duration-1000 ease-linear" style={{ width: `${(left / 30) * 100}%` }} /></div>
      <p className="mt-2 text-sm text-white/50">New code in {left}s{state && ' · codes expire quickly so they can’t be shared off-site'}</p>
      {err && <p className="mt-3 text-sm text-red-300">{err.message}</p>}
    </div>
  );
}

// ───── Offline register queue
function useQueueCount() {
  const [n, setN] = useState(() => readQueue().length);
  useEffect(() => onQueueChange(setN), []);
  return n;
}

function QueueBanner({ count, onSynced }: { count: number; onSynced: () => void }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const items = readQueue();
  const failed = items.filter((i) => i.error);
  const sync = async () => {
    setBusy(true);
    const r = await flushQueue();
    setBusy(false);
    if (r.sent) { toast(`${r.sent} register${r.sent === 1 ? '' : 's'} synced`); onSynced(); }
    else if (!navigator.onLine) toast('Still offline. We will keep trying.');
  };
  return (
    <div className="mb-4 flex min-w-0 flex-wrap items-center gap-3 rounded-2xl border border-surface-line bg-white px-4 py-3">
      <WifiOff className="h-5 w-5 shrink-0 text-brand" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{count} register{count === 1 ? '' : 's'} waiting to sync</p>
        <p className="caption-5 truncate text-ink-soft">{items.map((i) => `${i.className} (${i.date})`).join(' · ')}{failed.length > 0 && ` · ${failed.length} need${failed.length === 1 ? 's' : ''} attention`}</p>
      </div>
      <Button size="sm" variant="secondary" className="shrink-0" loading={busy} onClick={sync}>Sync now</Button>
    </div>
  );
}
