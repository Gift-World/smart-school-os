import { say } from '../lib/say';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  Bed, Moon, SunHorizon, BookOpenText, SignOut, SignIn, Warning, CheckCircle, CalendarBlank, Trophy, Plus, HouseLine, FirstAidKit, MagnifyingGlass,
  Phone, Clock, XCircle, UsersThree, ArrowRight, DoorOpen, Coins, CaretRight,
} from '@phosphor-icons/react';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTerms } from '../lib/terms';
import { fmtDate, fmtTime, fmtMoney, schoolToday } from '../lib/format';
import { Alert, Badge, Button, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Progress, Select, Spinner, Toggle, useToast, type Tone } from '../components/ui';

/**
 * Boarding: houses and hostels, beds, roll call on a phone, exeats with gate sign-out to an
 * authorised guardian, visiting days, house points and the duty roster. Plus the dashboard
 * duty card for house parents and the parent portal card.
 */

// ═════════════ Shared bits
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
type Words = { house: string; houses: string; Houses: string; boarder: string; boarders: string; Boarders: string; exeat: string; Exeat: string; exeats: string };
function wordsFor(type?: string | null): Words {
  return type === 'university' || type === 'college' || type === 'tvet'
    ? { house: 'hall', houses: 'halls', Houses: 'Halls of residence', boarder: 'resident', boarders: 'residents', Boarders: 'Residents', exeat: 'leave', Exeat: 'Leave', exeats: 'leave requests' }
    : { house: 'house', houses: 'houses', Houses: 'Houses', boarder: 'boarder', boarders: 'boarders', Boarders: 'Boarders', exeat: 'exeat', Exeat: 'Exeat', exeats: 'exeats' };
}
const KIND: Record<string, string> = { exeat: 'Exeat', leave_out: 'Leave-out', medical: 'Medical', half_term: 'Half term', other: 'Other' };
const SESSION: Record<string, { label: string; icon: ReactNode }> = {
  evening: { label: 'Evening', icon: <Moon weight="fill" /> },
  morning: { label: 'Morning', icon: <SunHorizon weight="fill" /> },
  prep: { label: 'Prep', icon: <BookOpenText weight="fill" /> },
};
const MARK: Record<string, { label: string; tone: string; active: string }> = {
  present: { label: 'In', tone: 'text-growth', active: 'bg-growth text-white border-growth' },
  absent: { label: 'Missing', tone: 'text-bad', active: 'bg-bad text-white border-bad' },
  sick_bay: { label: 'Sick bay', tone: 'text-warn', active: 'bg-amber-500 text-white border-amber-500' },
  exeat: { label: 'Away', tone: 'text-brand', active: 'bg-brand text-white border-brand' },
};
const SICK_OUTCOME: Record<string, string> = { back_to_class: 'Back to class', resting: 'Resting in sick bay', sent_home: 'Sent home', referred: 'Referred' };
const when = (iso: string) => `${fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short' })}, ${fmtTime(iso)}`;

function exeatBadge(e: any): ReactNode {
  if (e.overdue) return <Badge tone="bad"><Warning weight="fill" /> Overdue</Badge>;
  const map: Record<string, [Tone, string]> = { requested: ['warn', 'Waiting for approval'], approved: ['brand', 'Approved'], out: ['brand', 'Out'], returned: ['ok', 'Back'], declined: ['neutral', 'Declined'], cancelled: ['neutral', 'Cancelled'] };
  const [tone, label] = map[e.status] ?? ['neutral', e.status];
  return <Badge tone={tone}>{label}</Badge>;
}

function useTabs(tabs: { key: string; label: string; count?: number; show?: boolean }[]) {
  const [params, setParams] = useSearchParams();
  const visible = tabs.filter((t) => t.show !== false);
  const tab = visible.find((t) => t.key === params.get('tab'))?.key ?? visible[0]?.key;
  const bar = (
    <div className="-mx-4 mb-5 flex gap-1 overflow-x-auto border-b border-surface-line px-4 sm:mx-0 sm:px-0" role="tablist">
      {visible.map((t) => (
        <button
          key={t.key}
          role="tab"
          aria-selected={tab === t.key}
          onClick={() => setParams({ tab: t.key }, { replace: true })}
          className={clsx('-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition', tab === t.key ? 'border-brand text-brand' : 'border-transparent text-ink-soft hover:text-ink')}
        >
          {t.label}
          {!!t.count && <span className="rounded-full bg-amber-100 px-1.5 text-xs text-amber-800">{t.count}</span>}
        </button>
      ))}
    </div>
  );
  return { tab, bar };
}

function useDebounced(v: string, ms = 250) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

/** Search-as-you-type picker over /boarding/candidates (learners) or /boarding/staff. */
function Picker({ kind, label, value, onChange, filter, error }: { kind: 'candidates' | 'staff'; label: string; value: any; onChange: (v: any) => void; filter?: (x: any) => boolean; error?: string }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data, loading } = useApi<any[]>(value ? null : `/boarding/${kind}?q=${encodeURIComponent(dq)}`);
  if (value)
    return (
      <Field label={label}>
        <div className="flex items-center justify-between gap-2 rounded-xl border border-surface-line bg-surface-sunken px-3 py-2">
          <div className="min-w-0">
            <p className="body-5 truncate font-semibold">{value.name}</p>
            <p className="caption-5 text-ink-soft">{value.className ?? value.jobTitle ?? ''}{value.houseName ? ` · ${value.houseName}` : ''}</p>
          </div>
          <Button size="sm" variant="ghost" type="button" onClick={() => onChange(null)}>Change</Button>
        </div>
      </Field>
    );
  const list = (data ?? []).filter(filter ?? (() => true));
  return (
    <Field label={label} error={error}>
      <div className="relative">
        <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
        <Input className="pl-9" placeholder={kind === 'staff' ? 'Staff name' : 'Name or admission number'} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ul className="mt-2 max-h-52 divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
        {loading && !data && <li className="px-3 py-2 text-sm text-ink-soft">Searching…</li>}
        {data && !list.length && <li className="px-3 py-2 text-sm text-ink-soft">Nobody found</li>}
        {list.map((p) => (
          <li key={p.id}>
            <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-surface-sunken" onClick={() => onChange(p)}>
              <span className="body-5 min-w-0 truncate font-medium">{p.name}</span>
              <span className="caption-5 shrink-0 text-ink-soft">{p.className ?? p.jobTitle}{p.houseName ? ` · ${p.houseName}` : ''}</span>
            </button>
          </li>
        ))}
      </ul>
    </Field>
  );
}

// ═════════════ Roll call sheet (used by the page and the duty card)
export function RollCallSheet({ houseId, initialSession, onClose, onSaved }: { houseId: string; initialSession?: string; onClose: () => void; onSaved?: () => void }) {
  const toast = useToast();
  const [session, setSession] = useState(initialSession ?? (new Date().getHours() >= 16 ? 'evening' : 'morning'));
  const { data, error, loading, reload } = useApi<any>(`/boarding/roll-call?houseId=${houseId}&session=${session}`);
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (data) setMarks(Object.fromEntries(data.boarders.map((b: any) => [b.studentId, b.suggested])));
  }, [data]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { present: 0, absent: 0, sick_bay: 0, exeat: 0 };
    for (const v of Object.values(marks)) c[v] = (c[v] ?? 0) + 1;
    return c;
  }, [marks]);

  async function save() {
    setSaving(true);
    try {
      const r = await api.post<any>('/boarding/roll-call', { houseId, session, marks: Object.entries(marks).map(([studentId, status]) => ({ studentId, status })) });
      toast(r.missing ? `Saved. ${r.missing} missing${r.alerted ? `: ${r.alerted} people alerted` : ''}.` : 'Roll call saved. Everyone accounted for.', r.missing ? 'bad' : 'ok');
      onSaved?.();
      onClose();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={data ? `${data.house.name} roll call` : 'Roll call'} wide>
      <div className="mb-4 flex gap-2">
        {Object.entries(SESSION).map(([k, s]) => (
          <button key={k} onClick={() => setSession(k)} className={clsx('flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border text-sm font-semibold transition [&>svg]:h-4 [&>svg]:w-4', session === k ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line text-ink-soft')}>
            {s.icon} {s.label}
          </button>
        ))}
      </div>
      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data.boarders.length ? (
        <EmptyState icon={<Bed />} title="No boarders in this house yet" />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {Object.entries(MARK).map(([k, m]) => (
              <span key={k} className={clsx('caption-4 font-semibold', m.tone)}>{counts[k] ?? 0} {m.label.toLowerCase()}</span>
            ))}
            <span className="flex-1" />
            {data.roll && <span className="caption-5 text-ink-soft">Last saved {fmtTime(data.roll.takenAt)}{data.roll.takenBy ? ` by ${data.roll.takenBy}` : ''}</span>}
          </div>
          <Button variant="secondary" size="sm" className="mb-3 w-full" onClick={() => setMarks(Object.fromEntries(data.boarders.map((b: any) => [b.studentId, b.onExeat ? 'exeat' : b.inSickBay ? 'sick_bay' : 'present'])))}>
            <CheckCircle className="h-4 w-4" /> Everyone here (keep away and sick bay)
          </Button>
          <ul className="-mx-5 divide-y divide-surface-line border-y border-surface-line">
            {data.boarders.map((b: any) => (
              <li key={b.studentId} className={clsx('flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3', marks[b.studentId] === 'absent' && 'bg-red-50/60')}>
                <div className="min-w-0 flex-1 basis-40">
                  <p className="body-5 truncate font-semibold">{b.name}</p>
                  <p className="caption-5 text-ink-soft">{[b.bed, b.className].filter(Boolean).join(' · ')}{b.onExeat ? ' · signed out' : ''}{b.inSickBay ? ' · in sick bay' : ''}</p>
                </div>
                <div className="grid w-full grid-cols-4 gap-1 sm:w-auto" role="radiogroup" aria-label={`Status for ${b.name}`}>
                  {Object.entries(MARK).map(([k, m]) => (
                    <button
                      key={k}
                      role="radio"
                      aria-checked={marks[b.studentId] === k}
                      onClick={() => setMarks((x) => ({ ...x, [b.studentId]: k }))}
                      className={clsx('h-11 min-w-[64px] rounded-xl border px-2 text-xs font-semibold transition active:scale-95', marks[b.studentId] === k ? m.active : 'border-surface-line bg-white text-ink-soft')}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          <div className="sticky bottom-0 -mx-5 -mb-5 border-t border-surface-line bg-white px-5 py-4">
            {counts.absent > 0 && <p className="caption-4 mb-2 text-bad">{counts.absent}{say(' missing: saving alerts the house parent and the boarding master.')}</p>}
            <Button className="w-full" size="lg" loading={saving} onClick={save}>Save {SESSION[session].label.toLowerCase()} roll call</Button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ═════════════ Exeat forms and actions
function ExeatRequestForm({ studentId, words, staff, onDone, onClose }: { studentId?: string; words: Words; staff: boolean; onDone: () => void; onClose: () => void }) {
  const toast = useToast();
  const today = schoolToday();
  const [learner, setLearner] = useState<any>(null);
  const [f, setF] = useState({ kind: 'exeat', reason: '', departDate: today, departTime: '14:00', returnDate: today, returnTime: '17:00', approve: staff });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<any>('/boarding/exeats', { ...f, studentId: studentId ?? learner?.id });
      toast(r.status === 'approved' ? `${words.Exeat} approved. The gate can sign them out.` : 'Request sent. You will see the answer here.');
      onDone();
      onClose();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title={staff ? `New ${words.exeat}` : `Ask for an ${words.exeat}`}>
      <form onSubmit={submit} className="space-y-4">
        {!studentId && <Picker kind="candidates" label={words.Boarders.slice(0, -1)} value={learner} onChange={setLearner} filter={(x) => !!x.houseName} error={fieldError(err, 'studentId')} />}
        <Field label="Type">
          <Select value={f.kind} onChange={(e) => set('kind', e.target.value)}>
            {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Reason" error={fieldError(err, 'reason')}>
          <Input value={f.reason} onChange={(e) => set('reason', e.target.value)} placeholder="e.g. Family wedding in Eldoret" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Leaves on" error={fieldError(err, 'departDate')}><Input type="date" value={f.departDate} min={today} onChange={(e) => set('departDate', e.target.value)} /></Field>
          <Field label="At"><Input type="time" value={f.departTime} onChange={(e) => set('departTime', e.target.value)} /></Field>
          <Field label="Back by" error={fieldError(err, 'returnDate')}><Input type="date" value={f.returnDate} min={f.departDate} onChange={(e) => set('returnDate', e.target.value)} /></Field>
          <Field label="At"><Input type="time" value={f.returnTime} onChange={(e) => set('returnTime', e.target.value)} /></Field>
        </div>
        {staff && <Toggle checked={f.approve} onChange={(v) => set('approve', v)} label="Approve now" description={say('The gate can sign them out straight away, to an authorised guardian.')} />}
        {!staff && <p className="caption-4 text-ink-soft">Only people on the school’s pick-up list can collect. The school texts you when they leave and when they are back.</p>}
        {err && !fieldError(err, 'reason') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <Button type="submit" className="w-full" size="lg" loading={busy}>{staff ? 'Save' : 'Send request'}</Button>
      </form>
    </Modal>
  );
}

export function SignOutSheet({ exeat, onClose, onDone }: { exeat: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { data } = useApi<any>(`/boarding/exeats/${exeat.id}/collectors`);
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  async function go(body: object, key: string) {
    setBusy(key);
    setRefused(null);
    try {
      const r = await api.post<any>(`/boarding/exeats/${exeat.id}/sign-out`, body);
      toast(`${exeat.name} signed out with ${r.collector}.${r.sms?.queued ? say(' Parent texted.') : ''}`);
      onDone();
      onClose();
    } catch (e) {
      setRefused(errText(e));
    } finally {
      setBusy(null);
    }
  }
  return (
    <Modal open onClose={onClose} title={`Sign out ${exeat.name}`}>
      <p className="body-5 mb-4 text-ink-soft">Who is collecting? Check their ID matches.</p>
      {!data ? (
        <Spinner />
      ) : (
        <div className="space-y-2">
          {data.guardians.map((g: any) => (
            <button
              key={g.id}
              disabled={!!busy}
              onClick={() => go({ guardianId: g.id }, g.id)}
              className={clsx('flex w-full items-center gap-3 rounded-2xl border p-4 text-left transition', g.canPickup ? 'border-surface-line hover:border-brand hover:bg-brand-soft' : 'border-red-200 bg-red-50/50')}
            >
              <div className="min-w-0 flex-1">
                <p className="body-5 font-semibold">{g.name}</p>
                <p className="caption-5 text-ink-soft">{g.relationship} · {g.phone}</p>
              </div>
              {g.canPickup ? <Badge tone="ok">Authorised</Badge> : <Badge tone="bad">Not authorised</Badge>}
              {busy === g.id && <span className="caption-5">…</span>}
            </button>
          ))}
          {data.selfAllowed && <Button variant="secondary" className="w-full" loading={busy === 'self'} onClick={() => go({ self: true }, 'self')}>Signing out on their own</Button>}
          {refused && <Alert tone="bad" title="Do not release">{refused}</Alert>}
        </div>
      )}
    </Modal>
  );
}

export function ExeatRow({ e, onChanged, canDecide }: { e: any; onChanged: () => void; canDecide: boolean }) {
  const toast = useToast();
  const [sheet, setSheet] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  async function act(path: string, body: object = {}, msg = 'Saved') {
    setBusy(true);
    try {
      const r = await api.post<any>(`/boarding/exeats/${e.id}/${path}`, body);
      toast(msg + (r?.sms?.queued ? say(' Parent texted.') : ''));
      onChanged();
    } catch (x) {
      toast(errText(x), 'bad');
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className={clsx('px-4 py-3 sm:px-5', e.overdue && 'bg-red-50/50')}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-48">
          <p className="body-5 font-semibold">{e.name} <span className="caption-5 font-normal text-ink-soft">{e.houseName} · {e.className}</span></p>
          <p className="caption-4 text-ink-soft">{KIND[e.kind]}: {e.reason}</p>
          <p className="caption-5 mt-0.5 text-ink-soft">
            {e.status === 'out' || e.status === 'returned' ? `Left ${when(e.signedOutAt)}${e.collectorName ? ` with ${e.collectorName}` : ''}` : `Leaves ${when(e.departAt)}`} · due back {when(e.returnDueAt)}
            {e.signedInAt ? ` · back ${when(e.signedInAt)}` : ''}
            {e.requestedVia === 'portal' ? say(' · asked in the parent app') : ''}
          </p>
          {e.decisionNote && <p className="caption-5 mt-0.5 text-ink-soft">Note: {e.decisionNote}</p>}
        </div>
        {exeatBadge(e)}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {e.status === 'requested' && canDecide && !declining && (
          <>
            <Button size="sm" loading={busy} onClick={() => act('decide', { approve: true }, 'Approved')}><CheckCircle className="h-4 w-4" /> Approve</Button>
            <Button size="sm" variant="secondary" onClick={() => setDeclining(true)}>Decline</Button>
          </>
        )}
        {declining && (
          <div className="flex w-full flex-wrap gap-2">
            <Input className="min-w-0 flex-1" placeholder={say('Why? The parent sees this')} value={note} onChange={(x) => setNote(x.target.value)} autoFocus />
            <Button size="sm" variant="danger" loading={busy} disabled={note.trim().length < 3} onClick={() => act('decide', { approve: false, note }, 'Declined')}>Decline</Button>
          </div>
        )}
        {e.status === 'approved' && <Button size="sm" onClick={() => setSheet(true)}><SignOut className="h-4 w-4" /> Sign out at gate</Button>}
        {e.status === 'out' && <Button size="sm" variant={e.overdue ? 'danger' : 'primary'} loading={busy} onClick={() => act('sign-in', {}, 'Signed back in')}><SignIn className="h-4 w-4" /> Back in school</Button>}
      </div>
      {sheet && <SignOutSheet exeat={e} onClose={() => setSheet(false)} onDone={onChanged} />}
    </li>
  );
}

// ═════════════ Page
export function BoardingPage() {
  const { data, error, loading, reload } = useApi<any>('/boarding');
  const t = useTerms();
  const w = wordsFor(data?.type);
  const [rollFor, setRollFor] = useState<string | null>(null);
  const [newExeat, setNewExeat] = useState(false);
  const [addHouse, setAddHouse] = useState(false);
  const { tab, bar } = useTabs([
    { key: 'tonight', label: 'Tonight' },
    { key: 'exeats', label: w.Exeat === 'Leave' ? 'Leave' : 'Exeats', count: data?.totals.requests },
    { key: 'houses', label: w.Houses },
    { key: 'life', label: 'Visits, points & duty' },
  ]);
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;

  if (!data.enabled)
    return (
      <>
        <PageHeader eyebrow="Boarding" title="Boarding" description={`For schools that take ${w.boarders}: ${w.houses}, beds, roll call and ${w.exeats}.`} />
        <EmptyState
          icon={<Bed />}
          title={`No ${w.houses} yet`}
          description={`This school runs as a day school. If you take ${w.boarders}, add your first ${w.house}, then its beds.`}
          action={data.canManage ? <Button onClick={() => setAddHouse(true)}><Plus className="h-4 w-4" /> Add a {w.house}</Button> : undefined}
        />
        {addHouse && <HouseForm words={w} onClose={() => setAddHouse(false)} onDone={reload} />}
      </>
    );

  const occupancy = data.totals.capacity ? Math.round((100 * data.totals.boarders) / data.totals.capacity) : 0;
  return (
    <>
      <PageHeader
        eyebrow="Boarding"
        title={w.Houses}
        description={`${data.totals.boarders} ${w.boarders} in ${data.totals.houses} ${w.houses}. Roll call, ${w.exeats} and who is where tonight.`}
        actions={<Button onClick={() => setNewExeat(true)}><Plus className="h-4 w-4" /> New {w.exeat}</Button>}
      />

      {(data.missing.length > 0 || data.totals.overdue > 0) && (
        <div className="mb-5 space-y-3">
          {data.missing.length > 0 && (
            <Alert tone="bad" title={`${data.missing.length} missing at roll call today`}>
              {data.missing.map((m: any) => `${m.name} (${data.houses.find((h: any) => h.id === m.houseId)?.name}, ${m.session})`).join(' · ')}
            </Alert>
          )}
          {data.totals.overdue > 0 && (
            <Alert tone="bad" title={`${data.totals.overdue} not back on time`}>
              {data.exeats.filter((e: any) => e.overdue).map((e: any) => `${e.name}, due ${when(e.returnDueAt)}`).join(' · ')}{say('. Call the guardian, then sign them in when they arrive.')}
            </Alert>
          )}
        </div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile icon={<Bed />} label={w.Boarders} value={data.totals.boarders} sub={`${occupancy}% of ${data.totals.capacity} beds`} />
        <StatTile icon={<DoorOpen />} label="Away now" value={data.totals.away} sub={`on ${w.exeat}`} />
        <StatTile icon={<Warning />} label="Overdue" value={data.totals.overdue} tone={data.totals.overdue ? 'bad' : undefined} sub="not back on time" />
        <StatTile icon={<Clock />} label="Requests" value={data.totals.requests} tone={data.totals.requests ? 'warn' : undefined} sub="waiting for you" />
      </div>

      {bar}
      {tab === 'tonight' && <TonightTab data={data} words={w} onRoll={setRollFor} />}
      {tab === 'exeats' && <ExeatsTab data={data} words={w} onChanged={reload} />}
      {tab === 'houses' && <HousesTab data={data} words={w} onChanged={reload} learner={t.learner} />}
      {tab === 'life' && <LifeTab data={data} words={w} onChanged={reload} />}

      {rollFor && <RollCallSheet houseId={rollFor} onClose={() => setRollFor(null)} onSaved={reload} />}
      {newExeat && <ExeatRequestForm words={w} staff onClose={() => setNewExeat(false)} onDone={reload} />}
    </>
  );
}

function StatTile({ icon, label, value, sub, tone }: { icon: ReactNode; label: string; value: ReactNode; sub?: string; tone?: 'bad' | 'warn' }) {
  return (
    <div className="card p-4">
      <div className="flex items-center gap-2 text-ink-soft">
        <span className={clsx('rounded-lg p-1.5 [&>svg]:h-4 [&>svg]:w-4', tone === 'bad' ? 'bg-red-50 text-bad' : tone === 'warn' ? 'bg-amber-50 text-amber-700' : 'bg-sky-soft text-brand')}>{icon}</span>
        <span className="body-5">{label}</span>
      </div>
      <p className={clsx('mt-2 text-3xl font-semibold tabular-nums tracking-tight', tone === 'bad' && value ? 'text-bad' : tone === 'warn' && value ? 'text-amber-700' : '')}>{value}</p>
      {sub && <p className="caption-5 mt-0.5 text-ink-soft">{sub}</p>}
    </div>
  );
}

function rollLine(r: any) {
  if (!r) return null;
  const parts = [`${r.present} in`];
  if (r.absent) parts.push(`${r.absent} missing`);
  if (r.sickBay) parts.push(`${r.sickBay} sick bay`);
  if (r.exeat) parts.push(`${r.exeat} away`);
  return parts.join(' · ');
}

function TonightTab({ data, words, onRoll }: { data: any; words: Words; onRoll: (id: string) => void }) {
  const evening = new Date().getHours() >= 16;
  const houses = data.houses.filter((h: any) => h.active);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {houses.map((h: any) => {
        const now = evening ? h.rolls.evening : h.rolls.morning;
        const other = evening ? h.rolls.morning : null;
        return (
          <section key={h.id} className="card flex flex-col p-5">
            <header className="flex items-start gap-3">
              <span className={clsx('rounded-xl p-2 [&>svg]:h-5 [&>svg]:w-5', h.gender === 'female' ? 'bg-pink-50 text-pink-600' : h.gender === 'male' ? 'bg-sky-soft text-brand' : 'bg-growth-soft text-growth')}><HouseLine weight="fill" /></span>
              <div className="min-w-0 flex-1">
                <h3 className="title-2 font-semibold">{h.name}</h3>
                <p className="caption-4 text-ink-soft">{h.boarders} {words.boarders}{h.away ? ` · ${h.away} away` : ''}{h.houseParent ? ` · ${h.houseParent}` : ''}</p>
              </div>
            </header>
            <div className="mt-4 flex-1 space-y-2">
              <RollStatus label={evening ? 'Evening roll call' : 'Morning roll call'} roll={now} />
              {other && <RollStatus label="Morning roll call" roll={other} muted />}
              {h.rolls.prep && <RollStatus label="Prep" roll={h.rolls.prep} muted />}
              {(data.sickBay ?? []).filter((v: any) => v.houseId === h.id).map((v: any) => (
                <div key={v.id} className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2">
                  <FirstAidKit weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                  <span className="caption-4 min-w-0 flex-1"><span className="font-semibold">{v.name}</span> · sick bay {fmtTime(v.visitedAt)}: {v.complaint}</span>
                  <span className="caption-5 shrink-0 font-semibold text-ink-soft">{SICK_OUTCOME[v.outcome] ?? v.outcome}</span>
                </div>
              ))}
            </div>
            <Button className="mt-4 w-full" size="lg" variant={now ? 'secondary' : 'primary'} onClick={() => onRoll(h.id)}>
              {evening ? <Moon weight="fill" className="h-5 w-5" /> : <SunHorizon weight="fill" className="h-5 w-5" />} {now ? 'Update roll call' : 'Take roll call'}
            </Button>
          </section>
        );
      })}
    </div>
  );
}

function RollStatus({ label, roll, muted }: { label: string; roll: any; muted?: boolean }) {
  return (
    <div className={clsx('flex items-center justify-between gap-2 rounded-xl px-3 py-2', muted ? 'bg-surface-sunken' : roll ? (roll.absent ? 'bg-red-50' : 'bg-growth-soft') : 'bg-amber-50')}>
      <span className="caption-4 font-semibold">{label}</span>
      <span className={clsx('caption-4', roll?.absent ? 'font-semibold text-bad' : 'text-ink-soft')}>{roll ? `${rollLine(roll)} · ${fmtTime(roll.takenAt)}` : 'Not taken yet'}</span>
    </div>
  );
}

function ExeatsTab({ data, words, onChanged }: { data: any; words: Words; onChanged: () => void }) {
  const [history, setHistory] = useState(false);
  const old = useApi<any[]>(history ? '/boarding/exeats?status=history' : null);
  const groups: [string, any[]][] = [
    ['Not back on time', data.exeats.filter((e: any) => e.overdue)],
    ['Waiting for approval', data.exeats.filter((e: any) => e.status === 'requested')],
    ['Approved, not yet left', data.exeats.filter((e: any) => e.status === 'approved')],
    ['Away now', data.exeats.filter((e: any) => e.status === 'out' && !e.overdue)],
    ['Back in the last few days', data.exeats.filter((e: any) => e.status === 'returned')],
  ];
  const canDecide = true; // the API scopes approvals to managers and the boarder's own house parent
  return (
    <div className="space-y-4">
      {groups.every(([, l]) => !l.length) && <EmptyState icon={<DoorOpen />} title={`No open ${words.exeats}`} description={say`Everyone is in school. Parents can ask for an ${words.exeat} in the parent app.`} />}
      {groups.filter(([, l]) => l.length).map(([title, list]) => (
        <section key={title} className="card overflow-hidden">
          <header className="flex items-center justify-between border-b border-surface-line px-5 py-3">
            <h3 className="title-3 font-semibold">{title}</h3>
            <span className="caption-4 text-ink-soft">{list.length}</span>
          </header>
          <ul className="divide-y divide-surface-line">{list.map((e) => <ExeatRow key={e.id} e={e} onChanged={onChanged} canDecide={canDecide} />)}</ul>
        </section>
      ))}
      {!history ? (
        <Button variant="ghost" onClick={() => setHistory(true)}>Show older {words.exeats}</Button>
      ) : old.data ? (
        <section className="card overflow-hidden">
          <header className="border-b border-surface-line px-5 py-3"><h3 className="title-3 font-semibold">History</h3></header>
          <ul className="divide-y divide-surface-line">{old.data.map((e) => <ExeatRow key={e.id} e={e} onChanged={onChanged} canDecide={false} />)}</ul>
        </section>
      ) : (
        <Spinner />
      )}
    </div>
  );
}

function HousesTab({ data, words, onChanged, learner }: { data: any; words: Words; onChanged: () => void; learner: string }) {
  const [open, setOpen] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-4">
      {data.fees && (
        <div className="card flex items-start gap-3 p-4">
          <span className="rounded-lg bg-sky-soft p-2 text-brand"><Coins className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            {data.fees.hasBoardingFee ? (
              <>
                <p className="body-5 font-semibold">Boarding fees are in your fee structures</p>
                <p className="caption-4 text-ink-soft">{data.fees.items.slice(0, 3).map((f: any) => `${f.structure}: ${f.name} ${fmtMoney(f.amount)}`).join(' · ')}</p>
              </>
            ) : (
              <>
                <p className="body-5 font-semibold">No boarding fee line yet</p>
                <p className="caption-4 text-ink-soft">Your fee structures have no boarding or accommodation item. Add one in Finance so {words.boarders} are billed for it.</p>
              </>
            )}
          </div>
          <Link to="/app/finance" className="caption-4 shrink-0 font-semibold text-brand">Finance <ArrowRight className="inline h-3 w-3" /></Link>
        </div>
      )}
      {data.canManage && (
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add a {words.house}</Button>
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {data.houses.map((h: any) => {
          const pct = h.capacity ? Math.round((100 * h.boarders) / h.capacity) : 0;
          return (
            <section key={h.id} className={clsx('card p-5', !h.active && 'opacity-60')}>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <h3 className="title-2 font-semibold">{h.name}</h3>
                  <p className="caption-4 text-ink-soft">{h.gender === 'female' ? 'Girls' : h.gender === 'male' ? 'Boys' : 'Mixed'} · {h.houseParent ?? say('No house parent yet')}{h.assistant ? ` · ${h.assistant}` : ''}</p>
                </div>
                <Badge tone={h.points >= 0 ? 'ok' : 'bad'}><Trophy weight="fill" /> {h.points}</Badge>
              </div>
              <div className="mt-4">
                <div className="mb-1 flex justify-between caption-4"><span>{h.boarders} of {h.capacity} places</span><span className="text-ink-soft">{h.beds} beds</span></div>
                <Progress value={pct} tone={pct >= 100 ? 'bad' : pct > 90 ? 'warn' : 'brand'} />
                {h.withoutBed > 0 && <p className="caption-4 mt-2 text-warn">{h.withoutBed} {h.withoutBed === 1 ? words.boarder : words.boarders} without a bed</p>}
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => setOpen(h)}><UsersThree className="h-4 w-4" /> {words.Boarders} & beds</Button>
                {data.canManage && <Button size="sm" variant="ghost" onClick={() => setEdit(h)}>Edit</Button>}
              </div>
            </section>
          );
        })}
      </div>
      {open && <HouseSheet house={open} words={words} canManage={data.canManage} learner={learner} onClose={() => setOpen(null)} onChanged={onChanged} />}
      {(adding || edit) && <HouseForm words={words} house={edit} onClose={() => (setAdding(false), setEdit(null))} onDone={onChanged} />}
    </div>
  );
}

function HouseForm({ words, house, onClose, onDone }: { words: Words; house?: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: house?.name ?? '', kind: house?.kind ?? (words.house === 'hall' ? 'hostel' : 'house'), gender: house?.gender ?? 'female', capacity: house?.capacity ?? 40, notes: house?.notes ?? '' });
  const [parent, setParent] = useState<any>(house?.houseParentId ? { id: house.houseParentId, name: house.houseParent } : null);
  const [assistant, setAssistant] = useState<any>(house?.assistantId ? { id: house.assistantId, name: house.assistant } : null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload = { ...f, capacity: Number(f.capacity), houseParentId: parent?.id ?? null, assistantId: assistant?.id ?? null };
      if (house) await api.patch(`/boarding/houses/${house.id}`, payload);
      else await api.post('/boarding/houses', payload);
      toast(house ? 'Saved' : `${f.name} added. Add its beds next.`);
      onDone();
      onClose();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title={house ? `Edit ${house.name}` : `Add a ${words.house}`}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name" error={fieldError(err, 'name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Elgon House" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="For">
            <Select value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}><option value="female">Girls / women</option><option value="male">Boys / men</option><option value="mixed">Mixed</option></Select>
          </Field>
          <Field label="Places" error={fieldError(err, 'capacity')}><Input type="number" min={0} value={f.capacity} onChange={(e) => setF({ ...f, capacity: Number(e.target.value) })} /></Field>
        </div>
        <Picker kind="staff" label={say('House parent')} value={parent} onChange={setParent} />
        <Picker kind="staff" label="Matron or assistant (optional)" value={assistant} onChange={setAssistant} />
        <Field label="Notes (optional)"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="e.g. Lights out 22:00" /></Field>
        {err && !fieldError(err, 'name') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <Button type="submit" className="w-full" loading={busy}>Save</Button>
      </form>
    </Modal>
  );
}

function HouseSheet({ house, words, canManage, learner, onClose, onChanged }: { house: any; words: Words; canManage: boolean; learner: string; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { data, reload } = useApi<any>(`/boarding/houses/${house.id}`);
  const [allocating, setAllocating] = useState(false);
  const [pick, setPick] = useState<any>(null);
  const [bed, setBed] = useState('');
  const [beds, setBeds] = useState({ room: '', count: 10 });
  const [busy, setBusy] = useState(false);
  const free = data?.beds.filter((b: any) => !b.studentId) ?? [];
  const refresh = () => (reload(), onChanged());
  async function allocate() {
    setBusy(true);
    try {
      await api.put('/boarding/allocations', { studentId: pick.id, houseId: house.id, bedId: bed || null });
      toast(`${pick.name} is now a ${words.boarder} in ${house.name}`);
      setPick(null);
      setBed('');
      setAllocating(false);
      refresh();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(false);
    }
  }
  async function addBeds() {
    setBusy(true);
    try {
      const r = await api.post<any>(`/boarding/houses/${house.id}/beds`, beds);
      toast(`${r.added} beds added`);
      refresh();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(false);
    }
  }
  async function dayScholar(b: any) {
    if (!confirm(`Make ${b.name} a day ${learner}? Their bed is freed.`)) return;
    try {
      await api.post(`/boarding/allocations/${b.studentId}/remove`);
      toast(`${b.name} is now a day ${learner}`);
      refresh();
    } catch (e) {
      toast(errText(e), 'bad');
    }
  }
  return (
    <Modal open onClose={onClose} title={house.name} wide>
      {!data ? (
        <Spinner />
      ) : (
        <div className="space-y-5">
          {canManage && !allocating && <Button className="w-full" onClick={() => setAllocating(true)}><Plus className="h-4 w-4" /> Add a {words.boarder}</Button>}
          {allocating && (
            <div className="space-y-3 rounded-2xl border border-surface-line p-4">
              <Picker kind="candidates" label={`Which ${learner}?`} value={pick} onChange={setPick} />
              <Field label="Bed" hint={free.length ? undefined : 'No free beds: add beds below, or allocate without one.'}>
                <Select value={bed} onChange={(e) => setBed(e.target.value)}>
                  <option value="">No bed yet</option>
                  {free.map((b: any) => <option key={b.id} value={b.id}>{b.label}</option>)}
                </Select>
              </Field>
              {pick?.houseName && pick.houseName !== house.name && <p className="caption-4 text-warn">Moves them from {pick.houseName}.</p>}
              <div className="flex gap-2">
                <Button disabled={!pick} loading={busy} onClick={allocate}>Allocate</Button>
                <Button variant="ghost" onClick={() => setAllocating(false)}>Cancel</Button>
              </div>
            </div>
          )}
          <ul className="-mx-5 divide-y divide-surface-line border-y border-surface-line">
            {data.boarders.map((b: any) => (
              <li key={b.studentId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="body-5 truncate font-semibold">{b.name}</p>
                  <p className="caption-5 text-ink-soft">{b.className} · {b.admissionNo}</p>
                </div>
                {b.bed ? <Badge>{b.bed}</Badge> : <Badge tone="warn">No bed</Badge>}
                {b.exeatStatus === 'out' && <Badge tone="brand">Away</Badge>}
                {canManage && <button className="caption-4 text-ink-soft hover:text-bad" onClick={() => dayScholar(b)}>Day {learner}</button>}
              </li>
            ))}
            {!data.boarders.length && <li className="px-5 py-6 text-center body-5 text-ink-soft">No {words.boarders} yet</li>}
          </ul>
          <div>
            <p className="eyebrow mb-2 text-ink-soft">Beds: {data.beds.length} · {free.length} free</p>
            {canManage && (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Room or wing" className="min-w-0 flex-1"><Input value={beds.room} onChange={(e) => setBeds({ ...beds, room: e.target.value })} placeholder="e.g. Dorm C" /></Field>
                <Field label="How many" className="w-24"><Input type="number" min={1} max={200} value={beds.count} onChange={(e) => setBeds({ ...beds, count: Number(e.target.value) })} /></Field>
                <Button variant="secondary" loading={busy} onClick={addBeds}>Add beds</Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function LifeTab({ data, words, onChanged }: { data: any; words: Words; onChanged: () => void }) {
  const toast = useToast();
  const [visit, setVisit] = useState({ date: '', startsAt: '10:00', endsAt: '16:00', title: 'Visiting day' });
  const [award, setAward] = useState({ houseId: data.houses[0]?.id ?? '', points: 5, reason: '' });
  const [duty, setDuty] = useState({ date: schoolToday(), shift: 'evening', houseId: '' });
  const [dutyStaff, setDutyStaff] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const run = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key);
    try {
      await fn();
      toast(msg);
      onChanged();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy('');
    }
  };
  const ranked = [...data.houses].filter((h: any) => h.active).sort((a: any, b: any) => b.points - a.points);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="card p-5">
        <h3 className="title-2 mb-3 flex items-center gap-2 font-semibold"><Trophy weight="fill" className="h-5 w-5 text-amber-500" /> House points</h3>
        <ol className="space-y-2">
          {ranked.map((h: any, i: number) => (
            <li key={h.id} className="flex items-center gap-3">
              <span className={clsx('flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold', i === 0 ? 'bg-amber-100 text-amber-800' : 'bg-navy/5 text-ink-soft')}>{i + 1}</span>
              <span className="body-5 flex-1 font-medium">{h.name}</span>
              <span className="body-5 font-semibold tabular-nums">{h.points}</span>
            </li>
          ))}
        </ol>
        <div className="mt-4 space-y-2 border-t border-surface-line pt-4">
          <div className="grid grid-cols-[1fr_5rem] gap-2">
            <Select value={award.houseId} onChange={(e) => setAward({ ...award, houseId: e.target.value })}>{data.houses.map((h: any) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select>
            <Input type="number" min={-100} max={100} value={award.points} onChange={(e) => setAward({ ...award, points: Number(e.target.value) })} aria-label="Points" />
          </div>
          <Input placeholder="What for? e.g. Cleanest dorm" value={award.reason} onChange={(e) => setAward({ ...award, reason: e.target.value })} />
          <Button size="sm" disabled={award.reason.trim().length < 3 || !award.points} loading={busy === 'p'} onClick={() => run('p', () => api.post('/boarding/points', award), 'Points recorded').then(() => setAward({ ...award, reason: '' }))}>Award points</Button>
        </div>
        {data.points.length > 0 && (
          <ul className="mt-4 space-y-1">
            {data.points.slice(0, 6).map((p: any) => <li key={p.id} className="caption-4 text-ink-soft"><span className={clsx('font-semibold', p.points > 0 ? 'text-growth' : 'text-bad')}>{p.points > 0 ? '+' : ''}{p.points}</span> {p.houseName}: {p.reason} · {fmtDate(p.awardedAt)}</li>)}
          </ul>
        )}
      </section>

      <section className="card p-5">
        <h3 className="title-2 mb-3 flex items-center gap-2 font-semibold"><CalendarBlank weight="fill" className="h-5 w-5 text-brand" /> Visiting days</h3>
        {data.visitingDays.length ? (
          <ul className="space-y-2">
            {data.visitingDays.map((v: any) => (
              <li key={v.id} className="flex items-start gap-3 rounded-xl bg-surface-sunken p-3">
                <div className="w-12 shrink-0 text-center"><p className="caption-5 uppercase text-ink-soft">{fmtDate(v.date, { month: 'short' })}</p><p className="heading-6">{fmtDate(v.date, { day: 'numeric' })}</p></div>
                <div className="min-w-0"><p className="body-5 font-semibold">{v.title}</p><p className="caption-4 text-ink-soft">{fmtDate(v.date, { weekday: 'long' })}{v.startsAt ? ` · ${v.startsAt} to ${v.endsAt}` : ''}</p>{v.notes && <p className="caption-5 text-ink-soft">{v.notes}</p>}</div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="body-5 text-ink-soft">No visiting day planned.</p>
        )}
        {data.canManage && (
          <div className="mt-4 space-y-2 border-t border-surface-line pt-4">
            <div className="grid grid-cols-3 gap-2">
              <Input type="date" min={schoolToday()} value={visit.date} onChange={(e) => setVisit({ ...visit, date: e.target.value })} aria-label="Date" className="col-span-3 sm:col-span-1" />
              <Input type="time" value={visit.startsAt} onChange={(e) => setVisit({ ...visit, startsAt: e.target.value })} aria-label="From" className="col-span-3 sm:col-span-1" />
              <Input type="time" value={visit.endsAt} onChange={(e) => setVisit({ ...visit, endsAt: e.target.value })} aria-label="To" className="col-span-3 sm:col-span-1" />
            </div>
            <Button size="sm" disabled={!visit.date} loading={busy === 'v'} onClick={() => run('v', () => api.post('/boarding/visiting-days', visit), 'Visiting day added. Parents see it in their app.')}>Add visiting day</Button>
          </div>
        )}
      </section>

      <section className="card p-5 lg:col-span-2">
        <h3 className="title-2 mb-3 flex items-center gap-2 font-semibold"><Clock weight="fill" className="h-5 w-5 text-brand" /> Duty this week</h3>
        {data.duties.length ? (
          <ul className="divide-y divide-surface-line">
            {data.duties.map((d: any) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-3 py-2">
                <span className="caption-4 w-24 shrink-0 font-semibold">{fmtDate(d.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                <span className="body-5 flex-1">{d.staffName}</span>
                <span className="caption-4 text-ink-soft">{d.shift}{d.houseName ? ` · ${d.houseName}` : ''}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="body-5 text-ink-soft">Nobody on the roster this week.</p>
        )}
        {data.canManage && (
          <div className="mt-4 grid gap-2 border-t border-surface-line pt-4 sm:grid-cols-2">
            <Picker kind="staff" label="Who" value={dutyStaff} onChange={setDutyStaff} />
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <Input type="date" value={duty.date} onChange={(e) => setDuty({ ...duty, date: e.target.value })} aria-label="Date" />
                <Select value={duty.shift} onChange={(e) => setDuty({ ...duty, shift: e.target.value })} aria-label="Shift"><option value="morning">Morning</option><option value="evening">Evening</option><option value="night">Night</option><option value="weekend">Weekend</option></Select>
              </div>
              <Select value={duty.houseId} onChange={(e) => setDuty({ ...duty, houseId: e.target.value })} aria-label={words.house}><option value="">All {words.houses}</option>{data.houses.map((h: any) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select>
              <Button size="sm" disabled={!dutyStaff} loading={busy === 'd'} onClick={() => run('d', () => api.post('/boarding/duties', { ...duty, houseId: duty.houseId || null, staffId: dutyStaff.id }), 'Added to the roster')}>Add to roster</Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

// ═════════════ Dashboard duty card: house parents, matrons and leaders
export function BoardingDutyCard() {
  const { me } = useAuth();
  const staffSide = !!me?.activeRole && !['parent', 'student'].includes(me.activeRole.dashboard);
  const { data, reload } = useApi<any>(staffSide ? '/boarding/duty' : null);
  const [roll, setRoll] = useState<string | null>(null);
  if (!staffSide || !data?.show) return null;
  const w = wordsFor(me?.institution?.type);
  const pending = data.houses.filter((h: any) => !h.takenAt);
  return (
    <section className="card flex flex-col p-5">
      <header className="mb-3 flex items-center gap-2">
        <span className="rounded-xl bg-sky-soft p-2 text-brand [&>svg]:h-5 [&>svg]:w-5">{data.session === 'evening' ? <Moon weight="fill" /> : <SunHorizon weight="fill" />}</span>
        <h2 className="title-2 flex-1 font-semibold">{data.session === 'evening' ? 'Tonight in boarding' : 'This morning in boarding'}</h2>
        {data.requests > 0 && <Badge tone="warn">{data.requests} {data.requests === 1 ? 'request' : 'requests'}</Badge>}
      </header>
      {data.overdue.length > 0 && (
        <div className="mb-3 rounded-xl bg-red-50 p-3">
          <p className="caption-4 font-semibold text-bad"><Warning weight="fill" className="mr-1 inline h-4 w-4" />{data.overdue.length} not back on time</p>
          <ul className="mt-1 space-y-0.5">{data.overdue.map((e: any) => <li key={e.id} className="caption-4">{e.name} <span className="text-ink-soft">· due {when(e.returnDueAt)}</span></li>)}</ul>
        </div>
      )}
      <ul className="space-y-2">
        {data.houses.map((h: any) => (
          <li key={h.id}>
            <button onClick={() => setRoll(h.id)} className="flex w-full items-center gap-3 rounded-xl border border-surface-line p-3 text-left transition hover:border-brand">
              <div className="min-w-0 flex-1">
                <p className="body-5 font-semibold">{h.name}</p>
                <p className={clsx('caption-4', h.absent ? 'font-semibold text-bad' : 'text-ink-soft')}>
                  {h.takenAt ? `${h.present} of ${h.boarders} in${h.absent ? ` · ${h.absent} missing` : ''} · ${fmtTime(h.takenAt)}` : `${h.boarders} ${w.boarders} · roll call not taken`}
                </p>
              </div>
              {h.takenAt ? (h.absent ? <XCircle weight="fill" className="h-6 w-6 text-bad" /> : <CheckCircle weight="fill" className="h-6 w-6 text-growth" />) : <span className="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white">Take</span>}
            </button>
          </li>
        ))}
      </ul>
      {data.outCount > 0 && (
        <div className="mt-3">
          <p className="caption-4 mb-1 font-semibold text-ink-soft">Away on {w.exeat}: {data.outCount}</p>
          <ul className="space-y-0.5">{data.out.filter((e: any) => !e.overdue).slice(0, 4).map((e: any) => <li key={e.id} className="caption-4">{e.name} <span className="text-ink-soft">· back {when(e.returnDueAt)}</span></li>)}</ul>
        </div>
      )}
      {pending.length === 0 && !data.overdue.length && <p className="caption-4 mt-3 text-growth">Everyone accounted for.</p>}
      {data.leader && <Link to="/app/boarding" className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline">Open boarding <CaretRight className="h-3 w-3" /></Link>}
      {roll && <RollCallSheet houseId={roll} initialSession={data.session} onClose={() => setRoll(null)} onSaved={reload} />}
    </section>
  );
}

// ═════════════ Parent portal card
export function ParentBoardingCard({ studentId }: { studentId: string }) {
  const { me } = useAuth();
  const { data, reload } = useApi<any>(`/boarding/learners/${studentId}`);
  const [asking, setAsking] = useState(false);
  const toast = useToast();
  if (!data?.boarder) return null;
  const w = wordsFor(me?.institution?.type);
  const open = data.exeats.find((e: any) => ['requested', 'approved', 'out'].includes(e.status));
  const recent = data.exeats.find((e: any) => !['requested', 'approved', 'out'].includes(e.status));
  const roll = data.lastRoll;
  const rollText = roll ? `${MARK[roll.status]?.label === 'In' ? 'Present' : MARK[roll.status]?.label ?? roll.status} at ${roll.session} roll call · ${fmtDate(roll.date, { weekday: 'short' })} ${fmtTime(roll.takenAt)}` : 'No roll call yet';
  async function cancel() {
    try {
      await api.post(`/boarding/exeats/${open.id}/cancel`);
      toast('Request cancelled');
      reload();
    } catch (e) {
      toast(errText(e), 'bad');
    }
  }
  return (
    <section className="card overflow-hidden">
      <header className="flex items-center gap-3 border-b border-surface-line px-5 py-4">
        <span className="rounded-xl bg-sky-soft p-2 text-brand"><Bed weight="fill" className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="title-2 font-semibold">{data.house}</h2>
          <p className="caption-4 text-ink-soft">{data.bed ?? 'Bed to be allocated'}</p>
        </div>
      </header>
      <ul className="divide-y divide-surface-line">
        <li className="flex items-center gap-3 px-5 py-3">
          {roll?.status === 'present' ? <CheckCircle weight="fill" className="h-5 w-5 text-growth" /> : roll?.status === 'sick_bay' ? <FirstAidKit weight="fill" className="h-5 w-5 text-warn" /> : roll?.status === 'absent' ? <Warning weight="fill" className="h-5 w-5 text-bad" /> : <Moon className="h-5 w-5 text-ink-faint" />}
          <p className="body-5 min-w-0 flex-1">{rollText}</p>
        </li>
        {open && (
          <li className="px-5 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <DoorOpen className="h-5 w-5 text-brand" />
              <p className="body-5 min-w-0 flex-1 font-semibold">{KIND[open.kind]}: {open.reason}</p>
              {exeatBadge(open)}
            </div>
            <p className="caption-4 mt-1 text-ink-soft">
              {open.status === 'out' ? `Left ${when(open.signedOutAt)}${open.collectorName ? ` with ${open.collectorName}` : ''} · due back ${when(open.returnDueAt)}` : `Leaves ${when(open.departAt)} · back by ${when(open.returnDueAt)}`}
            </p>
            {open.status === 'requested' && <button onClick={cancel} className="caption-4 mt-1 font-semibold text-ink-soft hover:text-bad">Cancel request</button>}
          </li>
        )}
        {!open && recent && (
          <li className="flex items-center gap-3 px-5 py-3">
            <DoorOpen className="h-5 w-5 text-ink-faint" />
            <p className="caption-4 min-w-0 flex-1 text-ink-soft">Last {w.exeat}: {recent.reason} · {recent.status === 'returned' ? `back ${when(recent.signedInAt)}` : recent.status}{recent.decisionNote ? ` · “${recent.decisionNote}”` : ''}</p>
          </li>
        )}
        {data.visitingDay && (
          <li className="flex items-center gap-3 px-5 py-3">
            <CalendarBlank className="h-5 w-5 text-brand" />
            <p className="body-5 min-w-0 flex-1">{data.visitingDay.title}: {fmtDate(data.visitingDay.date, { weekday: 'long', day: 'numeric', month: 'long' })}{data.visitingDay.startsAt ? `, ${data.visitingDay.startsAt} to ${data.visitingDay.endsAt}` : ''}</p>
          </li>
        )}
        {data.houseParent && (
          <li className="flex items-center gap-3 px-5 py-3">
            <Phone className="h-5 w-5 text-ink-faint" />
            <p className="caption-4 min-w-0 flex-1 text-ink-soft">{say('House parent: ')}<span className="font-semibold text-ink">{data.houseParent}</span></p>
            {data.houseParentPhone && <a href={`tel:${data.houseParentPhone}`} className="caption-4 font-semibold text-brand">Call</a>}
          </li>
        )}
      </ul>
      {data.canRequest && (
        <div className="border-t border-surface-line p-4">
          <Button variant="secondary" className="w-full" onClick={() => setAsking(true)}><SignOut className="h-4 w-4" /> Ask for an {w.exeat}</Button>
        </div>
      )}
      {asking && <ExeatRequestForm studentId={studentId} words={w} staff={false} onClose={() => setAsking(false)} onDone={reload} />}
    </section>
  );
}
