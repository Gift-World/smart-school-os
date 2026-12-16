import { say } from '../lib/say';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  Bus, ForkKnife, DoorOpen, FirstAidKit, Books, CheckCircle, Warning, Plus, MapPin, Play, FlagCheckered, XCircle, ArrowLeft, SignOut, Thermometer,
  ShieldWarning, Package, BookOpen, ArrowCounterClockwise, PencilSimple, Trash, Users, MagnifyingGlass, Clock, IdentificationCard, SteeringWheel,
} from '@phosphor-icons/react';
import { useApi } from '../lib/hooks';
import { ExeatRow } from './boarding';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTerms } from '../lib/terms';
import { fmtDate, fmtTime, fmtNum } from '../lib/format';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Spinner, Stat, Toggle, useToast, type Tone } from '../components/ui';

/**
 * Campus operations: transport, meals & kitchen, gate & visitors, sick bay and library,
 * plus the dashboard duty cards and profile panels. Phone first: lists, not wide tables.
 */

// ═════════════ Shared bits
async function apiDelete(path: string) {
  const res = await fetch(`/api${path}`, { method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json' } });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Could not delete');
}

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

function smsNote(sms?: { queued: boolean; reason?: string; to?: string }) {
  if (!sms) return '';
  if (sms.queued) return ` SMS sent to ${sms.to ?? 'the parent'}.`;
  const why: Record<string, string> = { no_consent: 'the parent has not agreed to SMS', no_guardian_phone: 'no parent phone on file', not_in_plan: 'SMS is not in your plan', already_sent: 'already texted' };
  return sms.reason && why[sms.reason] ? ` No SMS: ${why[sms.reason]}.` : '';
}

function useTabs(tabs: { key: string; label: string; show?: boolean }[]): { tab: string; bar: ReactNode } {
  const [params, setParams] = useSearchParams();
  const visible = tabs.filter((t) => t.show !== false);
  const tab = visible.find((t) => t.key === params.get('tab'))?.key ?? visible[0]?.key;
  const bar =
    visible.length > 1 ? (
      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-surface-line" role="tablist">
        {visible.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setParams({ tab: t.key }, { replace: true })}
            className={clsx('-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition', tab === t.key ? 'border-brand text-brand' : 'border-transparent text-ink-soft hover:text-ink')}
          >
            {t.label}
          </button>
        ))}
      </div>
    ) : null;
  return { tab, bar };
}

/** A row that reads as a card on phones and a list row on wider screens. */
function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <li className={clsx('flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5', className)}>{children}</li>;
}

function useDebounced(v: string, ms = 250) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

type Person = { id: string; name: string; className?: string | null; admissionNo?: string; jobTitle?: string; isDriver?: boolean };

/** Search-as-you-type picker for learners (/campus/learners) or staff (/campus/staff). */
function PersonPicker({ kind, value, onChange, error, label }: { kind: 'learners' | 'staff'; value: Person | null; onChange: (p: Person | null) => void; error?: string; label?: string }) {
  const t = useTerms();
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data, loading } = useApi<Person[]>(value ? null : `/campus/${kind}?q=${encodeURIComponent(dq)}`);
  const title = label ?? (kind === 'learners' ? t.Learner : 'Staff member');
  if (value)
    return (
      <Field label={title}>
        <div className="flex items-center justify-between gap-2 rounded-xl border border-surface-line bg-surface-sunken px-3 py-2">
          <div>
            <p className="body-5 font-semibold">{value.name}</p>
            <p className="caption-5 text-ink-soft">{value.className ?? value.jobTitle ?? ''}{value.admissionNo ? ` · ${value.admissionNo}` : ''}</p>
          </div>
          <Button size="sm" variant="ghost" type="button" onClick={() => onChange(null)}>Change</Button>
        </div>
      </Field>
    );
  return (
    <Field label={title} error={error}>
      <div className="relative">
        <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
        <Input className="pl-9" placeholder={kind === 'learners' ? `Name or admission number` : 'Name'} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      <ul className="mt-2 max-h-56 divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
        {loading && !data && <li className="px-3 py-2 text-sm text-ink-soft">Searching…</li>}
        {data?.length === 0 && <li className="px-3 py-2 text-sm text-ink-soft">Nobody found</li>}
        {data?.map((p) => (
          <li key={p.id}>
            <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-surface-sunken" onClick={() => onChange(p)}>
              <span className="body-5 font-medium">{p.name}</span>
              <span className="caption-5 text-ink-soft">{p.className ?? p.jobTitle}{p.isDriver ? ' · driver' : ''}</span>
            </button>
          </li>
        ))}
      </ul>
    </Field>
  );
}

function Loading() {
  return <Spinner />;
}

// ═════════════ Transport
const DIRECTION = { morning: 'Morning', evening: 'Evening' } as const;

function tripBadge(trip: any, expected: number) {
  if (!trip) return <Badge>Not started</Badge>;
  if (trip.status === 'completed') return <Badge tone="ok"><CheckCircle weight="fill" /> Done · {trip.boarded}/{trip.expected ?? expected}</Badge>;
  return <Badge tone="brand"><Bus weight="fill" /> On the road · {trip.boarded}/{trip.expected ?? expected} on board</Badge>;
}

export function TransportPage() {
  const { can } = useAuth();
  const canManage = can('transport.manage');
  const canOperate = can('transport.operate');
  const { tab, bar } = useTabs([
    { key: 'my', label: 'My trips', show: canOperate },
    { key: 'today', label: 'Today', show: canManage || !canOperate },
    { key: 'routes', label: 'Routes & riders', show: canManage || !canOperate },
    { key: 'vehicles', label: 'Vehicles', show: canManage },
  ]);
  return (
    <div>
      <PageHeader eyebrow="Campus" title="Transport" description={canOperate && !canManage ? say('Your route for today. Start the trip, tick each learner, finish the trip.') : 'Bus routes, riders and today’s trips, live.'} />
      {bar}
      {tab === 'my' && <DriverView />}
      {tab === 'today' && <TransportToday />}
      {tab === 'routes' && <RoutesTab />}
      {tab === 'vehicles' && <VehiclesTab />}
    </div>
  );
}

function DriverView() {
  const { data, error, loading, reload } = useApi<any>('/transport/my');
  const [tripId, setTripId] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const toast = useToast();
  if (tripId) return <TripSheet id={tripId} onBack={() => { setTripId(null); reload(); }} />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  if (!data.routes.length) return <Card><EmptyState icon={<Bus />} title="No route assigned to you" description="Ask the transport manager to set you as the driver of a vehicle on a route." /></Card>;
  const start = async (routeId: string, direction: string) => {
    setStarting(routeId + direction);
    try {
      const t = await api.post<any>('/transport/trips', { routeId, direction });
      setTripId(t.id);
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setStarting(null);
    }
  };
  return (
    <div className="space-y-4">
      {data.routes.map((r: any) => (
        <Card key={r.id} title={r.name} subtitle={`${r.regNo ?? 'No vehicle'} · ${fmtDate(data.today, { weekday: 'long', day: 'numeric', month: 'short' })}`}>
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            {(['morning', 'evening'] as const).map((dir) => {
              const trip = r[dir];
              const riders = dir === 'morning' ? r.morningRiders : r.eveningRiders;
              const startAt = dir === 'morning' ? r.morningStart : r.eveningStart;
              return (
                <div key={dir} className="rounded-2xl border border-surface-line p-4">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <p className="title-3 font-semibold">{DIRECTION[dir]} trip</p>
                    {tripBadge(trip, riders)}
                  </div>
                  <p className="caption-4 mb-3 text-ink-soft">{riders} riders{startAt ? ` · first stop ${startAt}` : ''}</p>
                  {trip ? (
                    <Button size="lg" className="w-full" variant={trip.status === 'completed' ? 'secondary' : 'primary'} onClick={() => setTripId(trip.id)}>
                      {trip.status === 'completed' ? 'View trip' : 'Continue trip'}
                    </Button>
                  ) : (
                    <Button size="lg" className="w-full" loading={starting === r.id + dir} onClick={() => start(r.id, dir)}>
                      <Play weight="fill" className="h-5 w-5" /> Start {dir} trip
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      ))}
    </div>
  );
}

function TripSheet({ id, onBack }: { id: string; onBack: () => void }) {
  const { data, error, loading, reload, setData } = useApi<any>(`/transport/trips/${id}`);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const toast = useToast();
  const t = useTerms();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  const { trip, riders, canMark } = data;
  const done = trip.status === 'completed';
  const evening = trip.direction === 'evening';
  const mark = async (studentId: string, status: string) => {
    setBusy(studentId + status);
    try {
      const r = await api.post<any>(`/transport/trips/${id}/marks`, { studentId, status, notify });
      setData({ ...data, riders: riders.map((x: any) => (x.studentId === studentId ? { ...x, boardedAt: r.boardedAt, droppedAt: r.droppedAt, absent: r.absent } : x)) });
      if (r.sms?.queued) toast(say(`Parent texted.`));
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setBusy(null);
    }
  };
  const finish = async () => {
    setFinishing(true);
    try {
      const r = await api.post<any>(`/transport/trips/${id}/finish`);
      toast(r.unaccounted ? `Trip finished. ${r.unaccounted} ${r.unaccounted === 1 ? t.learner : t.learners} not ticked off.` : 'Trip finished. Everyone accounted for.', r.unaccounted ? 'bad' : 'ok');
      onBack();
    } catch (e) {
      toast(errText(e), 'bad');
      setFinishing(false);
    }
  };
  const boarded = riders.filter((r: any) => r.boardedAt).length;
  const dropped = riders.filter((r: any) => r.droppedAt).length;
  const absent = riders.filter((r: any) => r.absent).length;
  const stops: { key: string; name: string; time: string | null; riders: any[] }[] = [];
  for (const r of riders) {
    const key = r.stopId ?? 'none';
    let g = stops.find((s) => s.key === key);
    if (!g) stops.push((g = { key, name: r.stopName ?? 'No stop set', time: r.stopTime, riders: [] }));
    g.riders.push(r);
  }
  return (
    <div className="pb-4">
      <button onClick={onBack} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back</button>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="heading-6">{trip.routeName}</h2>
          <p className="caption-4 text-ink-soft">{DIRECTION[trip.direction as 'morning']} trip · {trip.regNo ?? 'no vehicle'} · started {fmtTime(trip.startedAt)}{trip.driverName ? ` · ${trip.driverName}` : ''}</p>
        </div>
        {done ? <Badge tone="ok">Finished {fmtTime(trip.finishedAt)}</Badge> : <Badge tone="brand">In progress</Badge>}
      </div>
      {canMark && !done && (
        <div className="card mb-4 p-4">
          <Toggle checked={notify} onChange={setNotify} label={say('Text parents')} description={say`An SMS when their child ${evening ? 'boards and is dropped off' : 'boards and arrives'}. Only parents who agreed to SMS.`} />
        </div>
      )}
      {!riders.length && <Card><EmptyState icon={<Users />} title="No riders on this trip" /></Card>}
      <div className="space-y-4">
        {stops.map((s) => (
          <Card key={s.key} title={<span className="inline-flex items-center gap-2"><MapPin className="h-4 w-4 text-brand" />{s.name}</span>} subtitle={s.time ? `Due ${s.time}` : undefined}>
            <ul className="divide-y divide-surface-line">
              {s.riders.map((r: any) => (
                <li key={r.studentId} className="px-4 py-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div>
                      <p className="body-4 font-semibold">{r.name}</p>
                      <p className="caption-5 text-ink-soft">{r.className}</p>
                    </div>
                    {r.absent ? <Badge tone="warn">Absent</Badge> : r.droppedAt ? <Badge tone="ok">Dropped {fmtTime(r.droppedAt)}</Badge> : r.boardedAt ? <Badge tone="brand">On board {fmtTime(r.boardedAt)}</Badge> : <Badge>Waiting</Badge>}
                  </div>
                  {canMark && !done && (
                    <div className="grid grid-cols-3 gap-2">
                      <Button size="lg" className="px-2" variant={r.boardedAt ? 'secondary' : 'primary'} disabled={!!r.boardedAt} loading={busy === r.studentId + 'boarded'} onClick={() => mark(r.studentId, 'boarded')}>Boarded</Button>
                      <Button size="lg" className="px-2" variant={r.droppedAt ? 'secondary' : r.boardedAt ? 'primary' : 'secondary'} disabled={!!r.droppedAt || r.absent} loading={busy === r.studentId + 'dropped'} onClick={() => mark(r.studentId, 'dropped')}>{evening ? 'Dropped' : 'At school'}</Button>
                      {r.absent || r.boardedAt ? (
                        <Button size="lg" className="px-2" variant="ghost" loading={busy === r.studentId + 'clear'} onClick={() => mark(r.studentId, 'clear')}>Undo</Button>
                      ) : (
                        <Button size="lg" className="px-2" variant="secondary" loading={busy === r.studentId + 'absent'} onClick={() => mark(r.studentId, 'absent')}>Absent</Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
      <div className="sticky bottom-0 z-20 mt-4 rounded-2xl border border-surface-line bg-white/95 px-4 py-3 shadow-pop backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <p className="caption-4 text-ink-soft">
            <span className="font-semibold text-ink">{boarded}</span> boarded · <span className="font-semibold text-ink">{dropped}</span> {evening ? 'dropped' : 'at school'} · {absent} absent · {riders.length} riders
          </p>
          {canMark && !done && <Button size="lg" loading={finishing} onClick={finish}><FlagCheckered className="h-5 w-5" /> Finish trip</Button>}
        </div>
      </div>
    </div>
  );
}

function TransportToday() {
  const { data, error, loading, reload } = useApi<any>('/transport');
  const [tripId, setTripId] = useState<string | null>(null);
  const t = useTerms();
  if (tripId) return <TripSheet id={tripId} onBack={() => { setTripId(null); reload(); }} />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  if (!data.routes.length) return <Card><EmptyState icon={<Bus />} title="No bus routes yet" description={data.canManage ? 'Add your vehicles, then a route with its stops.' : 'The transport manager has not set up routes yet.'} /></Card>;
  const riders = data.routes.reduce((a: number, r: any) => a + r.riders, 0);
  const live = data.trips.filter((x: any) => x.status === 'in_progress').length;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Routes" value={data.routes.length} icon={<MapPin />} />
        <Stat label={`${t.Learners} riding`} value={fmtNum(riders)} icon={<Users />} />
        <Stat label="Buses on the road" value={live} icon={<Bus />} tone={live ? 'ok' : undefined} />
        <Stat label="Need attention" value={data.capacityWarnings.length + data.withoutStop.length} tone={data.capacityWarnings.length + data.withoutStop.length ? 'warn' : undefined} icon={<Warning />} />
      </div>
      {data.capacityWarnings.map((w: any) => (
        <Alert key={w.routeId} tone="bad" title={`${w.name} is over capacity`}>{w.riders} riders for {w.capacity} seats on {w.regNo}. Move some riders or use a bigger vehicle.</Alert>
      ))}
      {data.withoutStop.length > 0 && (
        <Alert title={`${data.withoutStop.length} ${data.withoutStop.length === 1 ? t.learner : t.learners} without a stop`}>
          {data.withoutStop.slice(0, 6).map((w: any) => `${w.name} (${w.routeName})`).join(', ')}{data.withoutStop.length > 6 ? '…' : ''}. Set their stop under Routes & riders.
        </Alert>
      )}
      <Card title="Today’s trips" subtitle={fmtDate(data.today, { weekday: 'long', day: 'numeric', month: 'long' })}>
        <ul className="divide-y divide-surface-line">
          {data.routes.map((r: any) => (
            <Row key={r.id}>
              <div className="min-w-0 flex-1">
                <p className="body-4 font-semibold">{r.name}</p>
                <p className="caption-5 text-ink-soft">{r.regNo ?? 'No vehicle'} · {r.driverName ?? 'no driver'} · {r.riders} riders</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(['morning', 'evening'] as const).map((dir) => {
                  const trip = data.trips.find((x: any) => x.routeId === r.id && x.direction === dir);
                  return (
                    <button key={dir} disabled={!trip} onClick={() => trip && setTripId(trip.id)} className="flex items-center gap-1.5 rounded-xl border border-surface-line px-2.5 py-1.5 text-left text-xs disabled:cursor-default enabled:hover:bg-surface-sunken">
                      <span className="font-semibold">{DIRECTION[dir]}</span>
                      {tripBadge(trip, dir === 'morning' ? r.morningRiders : r.eveningRiders)}
                    </button>
                  );
                })}
              </div>
            </Row>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function RoutesTab() {
  const { data, error, loading, reload } = useApi<any>('/transport');
  const [edit, setEdit] = useState<any | null>(null);
  const [riders, setRiders] = useState<any | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  return (
    <div className="space-y-4">
      {data.canManage && <div className="flex justify-end"><Button onClick={() => setEdit({})}><Plus className="h-4 w-4" /> Add route</Button></div>}
      {!data.routes.length && <Card><EmptyState icon={<MapPin />} title="No routes yet" /></Card>}
      <div className="grid gap-4 lg:grid-cols-2">
        {data.routes.map((r: any) => (
          <Card
            key={r.id}
            title={r.name}
            subtitle={`${r.regNo ?? 'No vehicle'}${r.capacity ? ` · ${r.capacity} seats` : ''} · ${r.driverName ?? 'no driver'}`}
            action={data.canManage ? <Button size="sm" variant="ghost" onClick={() => setEdit(r)} aria-label="Edit route"><PencilSimple className="h-4 w-4" /></Button> : undefined}
          >
            <ol className="space-y-2 px-5 py-4">
              {r.stops.map((s: any, i: number) => (
                <li key={s.id} className="flex items-center gap-3 text-sm">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sky-soft text-xs font-semibold text-brand">{i + 1}</span>
                  <span className="flex-1">{s.name}</span>
                  <span className="caption-5 tabular-nums text-ink-soft">{s.morningAt ?? '—'} / {s.eveningAt ?? '—'}</span>
                </li>
              ))}
              {!r.stops.length && <li className="caption-4 text-ink-soft">No stops yet</li>}
            </ol>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-line px-5 py-3">
              <span className="caption-4 text-ink-soft">
                {r.riders} riders{r.withoutStop ? ` · ${r.withoutStop} without a stop` : ''}
                {r.capacity && Math.max(r.morningRiders, r.eveningRiders) > r.capacity && <Badge tone="bad" className="ml-2">Over capacity</Badge>}
              </span>
              <Button size="sm" variant="secondary" onClick={() => setRiders(r)}><Users className="h-4 w-4" /> Riders</Button>
            </div>
          </Card>
        ))}
      </div>
      {edit && <RouteForm route={edit} vehicles={data.vehicles} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {riders && <RidersModal route={riders} canManage={data.canManage} onClose={() => { setRiders(null); reload(); }} />}
    </div>
  );
}

function RouteForm({ route, vehicles, onClose, onSaved }: { route: any; vehicles: any[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(route.name ?? '');
  const [vehicleId, setVehicleId] = useState(route.vehicleId ?? '');
  const [stops, setStops] = useState<any[]>(route.stops?.map((s: any) => ({ ...s })) ?? [{ name: '', morningAt: '', eveningAt: '' }]);
  const [err, setErr] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const set = (i: number, k: string, v: string) => setStops(stops.map((s, j) => (j === i ? { ...s, [k]: v } : s)));
  const save = async () => {
    setSaving(true);
    setErr(null);
    const payload = { name, vehicleId: vehicleId || null, stops: stops.filter((s) => s.name.trim()).map((s) => ({ id: s.id, name: s.name, morningAt: s.morningAt || null, eveningAt: s.eveningAt || null })) };
    try {
      if (route.id) await api.put(`/transport/routes/${route.id}`, payload);
      else await api.post('/transport/routes', payload);
      onSaved();
    } catch (e) {
      setErr(e);
      setSaving(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={route.id ? 'Edit route' : 'Add a route'} wide>
      <div className="space-y-4">
        <Field label="Route name" error={fieldError(err, 'name')}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Route A · Kahawa West" /></Field>
        <Field label="Vehicle">
          <Select value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
            <option value="">No vehicle yet</option>
            {vehicles.map((v) => <option key={v.id} value={v.id}>{v.regNo} · {v.capacity} seats{v.driverName ? ` · ${v.driverName}` : ''}</option>)}
          </Select>
        </Field>
        <div>
          <p className="label">Stops in order (pick-up / drop-off time)</p>
          <div className="space-y-2">
            {stops.map((s, i) => (
              <div key={s.id ?? i} className="grid grid-cols-[1fr_auto] gap-2 rounded-xl border border-surface-line p-2 sm:grid-cols-[1fr_7rem_7rem_auto]">
                <Input value={s.name} onChange={(e) => set(i, 'name', e.target.value)} placeholder={`Stop ${i + 1}, e.g. Githurai 45`} className="col-span-1" />
                <Button variant="ghost" size="sm" className="sm:order-last" type="button" onClick={() => setStops(stops.filter((_, j) => j !== i))} aria-label="Remove stop"><Trash className="h-4 w-4" /></Button>
                <Input type="time" value={s.morningAt ?? ''} onChange={(e) => set(i, 'morningAt', e.target.value)} aria-label="Morning pick-up" />
                <Input type="time" value={s.eveningAt ?? ''} onChange={(e) => set(i, 'eveningAt', e.target.value)} aria-label="Evening drop-off" />
              </div>
            ))}
          </div>
          <Button variant="secondary" size="sm" className="mt-2" type="button" onClick={() => setStops([...stops, { name: '', morningAt: '', eveningAt: '' }])}><Plus className="h-4 w-4" /> Add stop</Button>
        </div>
        {err && !fieldError(err, 'name') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={saving} onClick={save}>Save route</Button></div>
      </div>
    </Modal>
  );
}

function RidersModal({ route, canManage, onClose }: { route: any; canManage: boolean; onClose: () => void }) {
  const t = useTerms();
  const { data, error, loading, reload } = useApi<any[]>(`/transport/routes/${route.id}/riders`);
  const [adding, setAdding] = useState<Person | null>(null);
  const [stopId, setStopId] = useState('');
  const toast = useToast();
  const assign = async (studentId: string, sid: string | null, extra: object = {}) => {
    try {
      await api.put('/transport/riders', { studentId, routeId: route.id, stopId: sid || null, ...extra });
      reload();
    } catch (e) {
      toast(errText(e), 'bad');
    }
  };
  return (
    <Modal open onClose={onClose} title={`Riders · ${route.name}`} wide>
      {canManage && (
        <div className="mb-4 space-y-3 rounded-2xl bg-surface-sunken p-3">
          <PersonPicker kind="learners" value={adding} onChange={setAdding} label={`Add a ${t.learner}`} />
          {adding && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Stop" className="min-w-0 flex-1">
                <Select value={stopId} onChange={(e) => setStopId(e.target.value)}>
                  <option value="">Choose a stop</option>
                  {route.stops.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </Field>
              <Button onClick={async () => { await assign(adding.id, stopId); setAdding(null); setStopId(''); }}>Add rider</Button>
            </div>
          )}
        </div>
      )}
      {error && <ErrorState error={error} onRetry={reload} />}
      {loading && !data && <Skeleton className="h-40" />}
      {data && !data.length && <EmptyState icon={<Users />} title="Nobody rides this route yet" />}
      <ul className="divide-y divide-surface-line">
        {data?.map((r) => (
          <li key={r.studentId} className="flex flex-wrap items-center gap-2 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="body-5 font-semibold">{r.name}</p>
              <p className="caption-5 text-ink-soft">{r.className}{!r.morning ? ' · evening only' : !r.evening ? ' · morning only' : ''}</p>
            </div>
            {canManage ? (
              <>
                <Select className={clsx('w-auto min-w-[9rem]', !r.stopId && 'border-amber-300')} value={r.stopId ?? ''} onChange={(e) => assign(r.studentId, e.target.value, { morning: r.morning, evening: r.evening })}>
                  <option value="">No stop</option>
                  {route.stops.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
                <Button size="sm" variant="ghost" aria-label="Remove rider" onClick={async () => { await apiDelete(`/transport/riders/${r.studentId}`); reload(); }}><Trash className="h-4 w-4" /></Button>
              </>
            ) : (
              <Badge tone={r.stopName ? 'neutral' : 'warn'}>{r.stopName ?? 'No stop'}</Badge>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function VehiclesTab() {
  const { data, error, loading, reload } = useApi<any>('/transport');
  const [edit, setEdit] = useState<any | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button onClick={() => setEdit({})}><Plus className="h-4 w-4" /> Add vehicle</Button></div>
      <Card>
        {!data.vehicles.length ? (
          <EmptyState icon={<Bus />} title="No vehicles yet" description="Add each bus or van with its seats and driver." />
        ) : (
          <ul className="divide-y divide-surface-line">
            {data.vehicles.map((v: any) => (
              <Row key={v.id}>
                <span className="rounded-xl bg-sky-soft p-2 text-brand"><Bus className="h-5 w-5" /></span>
                <div className="min-w-0 flex-1">
                  <p className="body-4 font-semibold">{v.regNo} {!v.active && <Badge>Not in use</Badge>}</p>
                  <p className="caption-5 text-ink-soft">{v.name ? `${v.name} · ` : ''}{v.capacity} seats</p>
                </div>
                <span className="caption-4 inline-flex items-center gap-1 text-ink-soft"><SteeringWheel className="h-4 w-4" /> {v.driverName ?? <Badge tone="warn">No driver</Badge>}</span>
                <Button size="sm" variant="ghost" onClick={() => setEdit(v)} aria-label="Edit vehicle"><PencilSimple className="h-4 w-4" /></Button>
              </Row>
            ))}
          </ul>
        )}
      </Card>
      {edit && <VehicleForm vehicle={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

function VehicleForm({ vehicle, onClose, onSaved }: { vehicle: any; onClose: () => void; onSaved: () => void }) {
  const staff = useApi<Person[]>('/campus/staff');
  const [f, setF] = useState({ regNo: vehicle.regNo ?? '', name: vehicle.name ?? '', capacity: String(vehicle.capacity ?? ''), driverStaffId: vehicle.driverStaffId ?? '', active: vehicle.active ?? true });
  const [err, setErr] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const payload = { ...f, driverStaffId: f.driverStaffId || null };
    try {
      if (vehicle.id) await api.patch(`/transport/vehicles/${vehicle.id}`, payload);
      else await api.post('/transport/vehicles', payload);
      onSaved();
    } catch (e) {
      setErr(e);
      setSaving(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={vehicle.id ? `Edit ${vehicle.regNo}` : 'Add a vehicle'}>
      <div className="space-y-4">
        <Field label="Registration number" error={fieldError(err, 'regNo')}><Input value={f.regNo} onChange={(e) => setF({ ...f, regNo: e.target.value })} placeholder="KDA 214M" /></Field>
        <Field label="Description (optional)"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Isuzu bus" /></Field>
        <Field label="Seats" error={fieldError(err, 'capacity')}><Input type="number" inputMode="numeric" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} /></Field>
        <Field label="Driver">
          <Select value={f.driverStaffId} onChange={(e) => setF({ ...f, driverStaffId: e.target.value })}>
            <option value="">No driver yet</option>
            {staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isDriver ? ' (driver)' : ` · ${s.jobTitle}`}</option>)}
          </Select>
        </Field>
        {vehicle.id && <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="In use" />}
        {err && !fieldError(err, 'regNo') && !fieldError(err, 'capacity') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={saving} onClick={save}>Save</Button></div>
      </div>
    </Modal>
  );
}

// ═════════════ Meals & kitchen
const MEAL_LABEL: Record<string, string> = { breakfast: 'Breakfast', tea: 'Break tea', lunch: 'Lunch', supper: 'Supper' };
const DIET_LABEL: Record<string, string> = { none: 'No special diet', vegetarian: 'Vegetarian', vegan: 'Vegan', halal: 'Halal', no_pork: 'No pork', gluten_free: 'Gluten free', lactose_free: 'No milk (lactose)', other: 'Other diet' };
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function allergySummary(counts: { allergy: string; count: number }[]) {
  return counts.map((a) => `${a.count} ${a.allergy}`).join(', ');
}

export function MealsPage() {
  const { can } = useAuth();
  const { tab, bar } = useTabs([
    { key: 'today', label: 'Today' },
    { key: 'menu', label: 'Weekly menu' },
    { key: 'diets', label: 'Allergies & diets' },
    { key: 'stock', label: 'Stock' },
  ]);
  return (
    <div>
      <PageHeader eyebrow="Campus" title="Meals & kitchen" description="Today’s numbers, special diets and low stock." />
      {bar}
      {tab === 'today' && <MealsToday />}
      {tab === 'menu' && <MenuTab canManage={can('meals.manage')} />}
      {tab === 'diets' && <HealthNotesList canEdit={can('meals.manage', 'health.manage')} showConditions={can('health.manage')} />}
      {tab === 'stock' && <StockTab canManage={can('meals.manage')} />}
    </div>
  );
}

function MealsToday() {
  const t = useTerms();
  const { data, error, loading, reload } = useApi<any>('/meals/today', { live: true });
  const [meal, setMeal] = useState('lunch');
  const [served, setServed] = useState('');
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  const veg = data.diets.find((d: any) => d.diet === 'vegetarian')?.count ?? 0;
  const lunch = data.menu.find((m: any) => m.meal === 'lunch');
  const log = async () => {
    setSaving(true);
    try {
      await api.post('/meals/served', { meal, served: Number(served) });
      toast(`${MEAL_LABEL[meal]} logged: ${served} served.`);
      setServed('');
      reload();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-5">
      <section className="rounded-3xl bg-navy p-5 text-white sm:p-6">
        <p className="eyebrow text-sky">Today · {fmtDate(data.today, { weekday: 'long', day: 'numeric', month: 'short' })}</p>
        <p className="heading-4 mt-2">{fmtNum(data.expected)} lunches</p>
        <p className="body-5 mt-1 text-white/75">
          {fmtNum(data.learnersExpected)} {t.learners} + {data.staffIn} staff
          {veg ? ` · ${veg} vegetarian` : ''}
          {data.allergyCounts.length ? ` · ${allergySummary(data.allergyCounts)} allergies` : ''}
        </p>
        {lunch && <p className="body-5 mt-3 inline-flex items-center gap-2 rounded-xl bg-white/10 px-3 py-1.5"><ForkKnife className="h-4 w-4" /> {lunch.dish}</p>}
        {data.registersMissing > 0 && <p className="caption-4 mt-3 text-amber-200">{data.registersMissing} {data.registersMissing === 1 ? `${t.klass} has` : `${t.classes} have`} not taken the {t.register} yet, so the whole {t.klass} is counted.</p>}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Allergies eating today" subtitle="Keep these plates separate">
          {!data.allergies.length ? (
            <EmptyState icon={<CheckCircle />} title="No allergies today" />
          ) : (
            <ul className="divide-y divide-surface-line">
              {data.allergies.map((a: any) => (
                <Row key={a.studentId}>
                  <div className="min-w-0 flex-1">
                    <p className="body-5 font-semibold">{a.name} {a.severe && <Badge tone="bad">Severe</Badge>}</p>
                    <p className="caption-5 text-ink-soft">{a.className}{a.dietNotes ? ` · ${a.dietNotes}` : ''}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">{a.allergies.map((x: string) => <Badge key={x} tone="warn">{x}</Badge>)}</div>
                </Row>
              ))}
            </ul>
          )}
        </Card>
        <div className="space-y-5">
          {data.diets.length > 0 && (
            <Card title="Special diets today">
              <div className="flex flex-wrap gap-2 p-4">{data.diets.map((d: any) => <Badge key={d.diet} tone="brand">{d.count} {DIET_LABEL[d.diet]?.toLowerCase()}</Badge>)}</div>
            </Card>
          )}
          {data.lowStock.length > 0 && (
            <Alert tone="bad" title={`${data.lowStock.length} ${data.lowStock.length === 1 ? 'item is' : 'items are'} running low`}>
              {data.lowStock.map((s: any) => `${s.name} (${s.quantity} ${s.unit})`).join(', ')}
            </Alert>
          )}
          {data.canManage && (
            <Card title="Log meals served">
              <div className="flex flex-wrap items-end gap-2 p-4">
                <Field label="Meal" className="min-w-[8rem] flex-1">
                  <Select value={meal} onChange={(e) => setMeal(e.target.value)}>{Object.entries(MEAL_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
                </Field>
                <Field label="Plates served" className="min-w-[8rem] flex-1"><Input type="number" inputMode="numeric" value={served} onChange={(e) => setServed(e.target.value)} placeholder={String(data.expected)} /></Field>
                <Button loading={saving} disabled={!served} onClick={log}>Save</Button>
              </div>
              {data.served.length > 0 && <p className="caption-4 px-4 pb-4 text-ink-soft">Logged today: {data.served.map((s: any) => `${MEAL_LABEL[s.meal]} ${s.served}`).join(' · ')}</p>}
            </Card>
          )}
        </div>
      </div>

      <Card title={`Numbers by ${t.klass}`}>
        <ul className="grid divide-y divide-surface-line sm:grid-cols-2 sm:divide-y-0">
          {data.byClass.map((c: any) => (
            <Row key={c.id} className="sm:border-b sm:border-surface-line">
              <span className="body-5 flex-1 font-medium">{c.name}</span>
              <span className="caption-4 text-ink-soft">{c.registerTaken ? `${c.expected} of ${c.enrolled} present` : <Badge tone="warn">{c.enrolled} · {t.register} not in</Badge>}</span>
            </Row>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function MenuTab({ canManage }: { canManage: boolean }) {
  const { data, error, loading, reload } = useApi<any[]>('/meals/menu');
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const map = useMemo(() => Object.fromEntries((data ?? []).map((m) => [`${m.weekday}|${m.meal}`, m.dish])), [data]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  const days = [1, 2, 3, 4, 5, ...(data.some((m) => m.weekday > 5) ? [6, 7] : [])];
  const meals = ['breakfast', 'tea', 'lunch', ...(data.some((m) => m.meal === 'supper') ? ['supper'] : [])];
  const editing = draft !== null;
  const save = async () => {
    setSaving(true);
    try {
      await api.put('/meals/menu', { items: Object.entries(draft!).map(([k, dish]) => ({ weekday: Number(k.split('|')[0]), meal: k.split('|')[1], dish })) });
      toast('Menu saved.');
      setDraft(null);
      reload();
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-4">
      {canManage && (
        <div className="flex justify-end gap-2">
          {editing ? (<><Button variant="secondary" onClick={() => setDraft(null)}>Cancel</Button><Button loading={saving} onClick={save}>Save menu</Button></>) : <Button onClick={() => setDraft({ ...map })}><PencilSimple className="h-4 w-4" /> Edit menu</Button>}
        </div>
      )}
      {!data.length && !editing && <Card><EmptyState icon={<ForkKnife />} title="No menu yet" description={canManage ? 'Plan the week once; it repeats every week.' : undefined} /></Card>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {(data.length || editing ? days : []).map((d) => (
          <Card key={d} title={WEEKDAYS[d - 1]}>
            <dl className="space-y-3 p-4">
              {meals.map((m) => (
                <div key={m}>
                  <dt className="eyebrow text-ink-faint">{MEAL_LABEL[m]}</dt>
                  {editing ? <Input className="mt-1" value={draft![`${d}|${m}`] ?? ''} onChange={(e) => setDraft({ ...draft!, [`${d}|${m}`]: e.target.value })} /> : <dd className="body-5 mt-0.5">{map[`${d}|${m}`] ?? '—'}</dd>}
                </div>
              ))}
            </dl>
          </Card>
        ))}
      </div>
    </div>
  );
}

function StockTab({ canManage }: { canManage: boolean }) {
  const { data, error, loading, reload } = useApi<any[]>('/meals/stock');
  const [adding, setAdding] = useState(false);
  const [adjust, setAdjust] = useState<any | null>(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  return (
    <div className="space-y-4">
      {canManage && <div className="flex justify-end"><Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add item</Button></div>}
      <Card>
        {!data.length ? (
          <EmptyState icon={<Package />} title="No stock items yet" />
        ) : (
          <ul className="divide-y divide-surface-line">
            {data.map((s) => (
              <Row key={s.id}>
                <div className="min-w-0 flex-1">
                  <p className="body-5 font-semibold">{s.name} {s.low && <Badge tone="bad">Low</Badge>}</p>
                  <p className="caption-5 text-ink-soft">Reorder at {s.reorderLevel} {s.unit}</p>
                </div>
                <span className={clsx('body-4 font-semibold tabular-nums', s.low && 'text-bad')}>{s.quantity} {s.unit}</span>
                {canManage && <Button size="sm" variant="secondary" onClick={() => setAdjust(s)}>Update</Button>}
              </Row>
            ))}
          </ul>
        )}
      </Card>
      {adding && <StockForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); }} />}
      {adjust && <StockAdjust item={adjust} onClose={() => setAdjust(null)} onSaved={() => { setAdjust(null); reload(); }} />}
    </div>
  );
}

function StockForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: '', unit: 'kg', quantity: '', reorderLevel: '' });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal open onClose={onClose} title="Add a stock item">
      <div className="space-y-4">
        <Field label="Item" error={fieldError(err, 'name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Maize flour" /></Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="Unit"><Input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
          <Field label="In store"><Input type="number" inputMode="decimal" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></Field>
          <Field label="Reorder at"><Input type="number" inputMode="decimal" value={f.reorderLevel} onChange={(e) => setF({ ...f, reorderLevel: e.target.value })} /></Field>
        </div>
        {err && !fieldError(err, 'name') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={async () => { try { await api.post('/meals/stock', { ...f, quantity: Number(f.quantity || 0), reorderLevel: Number(f.reorderLevel || 0) }); onSaved(); } catch (e) { setErr(e); } }}>Add</Button>
        </div>
      </div>
    </Modal>
  );
}

function StockAdjust({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved: () => void }) {
  const [qty, setQty] = useState('');
  const [mode, setMode] = useState<'used' | 'received' | 'count'>('used');
  const toast = useToast();
  const save = async () => {
    const n = Number(qty);
    try {
      await api.patch(`/meals/stock/${item.id}`, mode === 'count' ? { quantity: n } : { adjust: mode === 'used' ? -n : n });
      onSaved();
    } catch (e) {
      toast(errText(e), 'bad');
    }
  };
  return (
    <Modal open onClose={onClose} title={item.name}>
      <div className="space-y-4">
        <p className="body-5 text-ink-soft">In store now: <span className="font-semibold text-ink">{item.quantity} {item.unit}</span></p>
        <div className="grid grid-cols-3 gap-2">
          {(['used', 'received', 'count'] as const).map((m) => (
            <Button key={m} variant={mode === m ? 'primary' : 'secondary'} onClick={() => setMode(m)}>{{ used: 'Used', received: 'Received', count: 'Count' }[m]}</Button>
          ))}
        </div>
        <Field label={mode === 'count' ? `Counted (${item.unit})` : `How much (${item.unit})`}><Input type="number" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus /></Field>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!qty} onClick={save}>Save</Button></div>
      </div>
    </Modal>
  );
}

/** Allergies, diets and (for the nurse) conditions per learner. Used by the kitchen and the sick bay. */
function HealthNotesList({ canEdit, showConditions }: { canEdit: boolean; showConditions: boolean }) {
  const t = useTerms();
  const { data, error, loading, reload } = useApi<any[]>('/health/notes');
  const [edit, setEdit] = useState<any | null>(null);
  const [q, setQ] = useState('');
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  const list = data.filter((n) => !q || n.name.toLowerCase().includes(q.toLowerCase()) || (n.className ?? '').toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Input className="min-w-0 flex-1" placeholder={`Search ${t.learners} or ${t.classes}`} value={q} onChange={(e) => setQ(e.target.value)} />
        {canEdit && <Button onClick={() => setEdit({})}><Plus className="h-4 w-4" /> Add notes</Button>}
      </div>
      <Card>
        {!list.length ? (
          <EmptyState icon={<FirstAidKit />} title="No health notes" description={`Allergies and diets recorded for ${t.learners} appear here for the nurse and the kitchen.`} />
        ) : (
          <ul className="divide-y divide-surface-line">
            {list.map((n) => (
              <Row key={n.studentId}>
                <div className="min-w-0 flex-1">
                  <p className="body-5 font-semibold">{n.name} {n.severe && <Badge tone="bad">Severe</Badge>}</p>
                  <p className="caption-5 text-ink-soft">{n.className}{n.diet !== 'none' ? ` · ${DIET_LABEL[n.diet]}` : ''}{n.dietNotes ? ` · ${n.dietNotes}` : ''}</p>
                  {showConditions && n.conditions && <p className="caption-5 mt-0.5 text-ink">{n.conditions}</p>}
                </div>
                <div className="flex flex-wrap gap-1">{n.allergies.map((a: string) => <Badge key={a} tone="warn">{a}</Badge>)}</div>
                {canEdit && <Button size="sm" variant="ghost" aria-label="Edit notes" onClick={() => setEdit(n)}><PencilSimple className="h-4 w-4" /></Button>}
              </Row>
            ))}
          </ul>
        )}
      </Card>
      {edit && <HealthNoteForm note={edit} showConditions={showConditions} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

function HealthNoteForm({ note, showConditions, onClose, onSaved }: { note: any; showConditions: boolean; onClose: () => void; onSaved: () => void }) {
  const [who, setWho] = useState<Person | null>(note.studentId ? { id: note.studentId, name: note.name, className: note.className } : null);
  const [f, setF] = useState({ allergies: (note.allergies ?? []).join(', '), diet: note.diet ?? 'none', dietNotes: note.dietNotes ?? '', severe: !!note.severe, conditions: note.conditions ?? '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    if (!who) return;
    try {
      await api.put(`/health/notes/${who.id}`, { ...f, allergies: f.allergies.split(',').map((a: string) => a.trim()).filter(Boolean), conditions: showConditions ? f.conditions : undefined });
      onSaved();
    } catch (e) {
      setErr(e);
    }
  };
  return (
    <Modal open onClose={onClose} title="Health notes">
      <div className="space-y-4">
        <PersonPicker kind="learners" value={who} onChange={setWho} />
        <Field label="Allergies (comma separated)" hint="e.g. peanuts, milk, eggs"><Input value={f.allergies} onChange={(e) => setF({ ...f, allergies: e.target.value })} /></Field>
        <Toggle checked={f.severe} onChange={(v) => setF({ ...f, severe: v })} label="Severe reaction" description="Shows a red warning to the kitchen and the nurse." />
        <Field label="Diet"><Select value={f.diet} onChange={(e) => setF({ ...f, diet: e.target.value })}>{Object.entries(DIET_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Note for the kitchen"><Input value={f.dietNotes} onChange={(e) => setF({ ...f, dietNotes: e.target.value })} placeholder="No groundnuts or peanut butter" /></Field>
        {showConditions && <Field label="Medical conditions (nurse only)"><Input value={f.conditions} onChange={(e) => setF({ ...f, conditions: e.target.value })} placeholder="Asthma: inhaler in bag" /></Field>}
        {err ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!who} onClick={save}>Save</Button></div>
      </div>
    </Modal>
  );
}

// ═════════════ Gate & visitors
export function GatePage() {
  const { data, error, loading, reload } = useApi<any>('/gate/today', { live: true });
  const [modal, setModal] = useState<null | 'visitor' | 'pickup'>(null);
  const toast = useToast();
  const t = useTerms();
  const signOut = async (id: string) => {
    try {
      await api.post(`/gate/visitors/${id}/out`);
      reload();
    } catch (e) {
      toast(errText(e), 'bad');
    }
  };
  return (
    <div>
      <PageHeader eyebrow="Campus" title="Gate & visitors" description={`Who is on site now, and who collects which ${t.learner}.`} />
      <div className="mb-5 grid grid-cols-2 gap-3">
        <Button size="lg" className="h-16" onClick={() => setModal('visitor')}><IdentificationCard className="h-5 w-5" /> Sign in visitor</Button>
        <Button size="lg" variant="secondary" className="h-16" onClick={() => setModal('pickup')}><DoorOpen className="h-5 w-5" /> Early pick-up</Button>
      </div>
      {error && <ErrorState error={error} onRetry={reload} />}
      {loading && !data && <Loading />}
      {data && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title={`On site now · ${data.onSite.length}`}>
            {!data.onSite.length ? (
              <EmptyState icon={<CheckCircle />} title="No visitors on site" />
            ) : (
              <ul className="divide-y divide-surface-line">
                {data.onSite.map((v: any) => (
                  <Row key={v.id}>
                    <div className="min-w-0 flex-1">
                      <p className="body-5 font-semibold">{v.name}</p>
                      <p className="caption-5 text-ink-soft">{v.purpose}{v.host ? ` · to see ${v.host}` : ''} · in {fmtTime(v.signedInAt)}{v.vehicleReg ? ` · ${v.vehicleReg}` : ''}</p>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => signOut(v.id)}><SignOut className="h-4 w-4" /> Sign out</Button>
                  </Row>
                ))}
              </ul>
            )}
          </Card>
          <Card title={`Pick-ups today · ${data.pickups.length}`} subtitle={data.refused ? `${data.refused} refused` : undefined}>
            {!data.pickups.length ? (
              <EmptyState icon={<DoorOpen />} title="No early pick-ups today" />
            ) : (
              <ul className="divide-y divide-surface-line">
                {data.pickups.map((p: any) => (
                  <Row key={p.id} className={clsx(!p.authorised && 'bg-red-50/60')}>
                    <div className="min-w-0 flex-1">
                      <p className="body-5 font-semibold">{p.learner} <span className="caption-5 font-normal text-ink-soft">{p.className}</span></p>
                      <p className="caption-5 text-ink-soft">{fmtTime(p.recordedAt)} · {p.collectorName}{p.reason ? ` · ${p.reason}` : ''}</p>
                      {p.overrideNote && <p className="caption-5 text-bad">Override: {p.overrideNote}</p>}
                    </div>
                    {p.released ? (p.authorised ? <Badge tone="ok">Released</Badge> : <Badge tone="warn">Released on override</Badge>) : <Badge tone="bad">Refused</Badge>}
                  </Row>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Visitors today" className="lg:col-span-2">
            {!data.visitors.length ? (
              <EmptyState title="No visitors yet today" />
            ) : (
              <ul className="divide-y divide-surface-line">
                {data.visitors.map((v: any) => (
                  <Row key={v.id}>
                    <div className="min-w-0 flex-1">
                      <p className="body-5 font-semibold">{v.name}{v.idLast4 ? <span className="caption-5 font-normal text-ink-soft"> · ID …{v.idLast4}</span> : null}</p>
                      <p className="caption-5 text-ink-soft">{v.purpose}{v.host ? ` · ${v.host}` : ''}</p>
                    </div>
                    <span className="caption-4 tabular-nums text-ink-soft">{fmtTime(v.signedInAt)} – {v.signedOutAt ? fmtTime(v.signedOutAt) : 'on site'}</span>
                  </Row>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
      <GateBoarders />
      {modal === 'visitor' && <VisitorForm onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); toast('Visitor signed in.'); }} />}
      {modal === 'pickup' && <PickupFlow onClose={() => { setModal(null); reload(); }} />}
    </div>
  );
}

/** Boarders on exeat: who may leave today (sign out to an authorised collector) and who is out (sign back in). Hidden for day schools. */
function GateBoarders() {
  const { data, error, reload } = useApi<any>('/boarding/gate');
  if (error || !data?.boarding) return null;
  return (
    <div className="mt-5 grid gap-5 lg:grid-cols-2">
      {data.overdue > 0 && (
        <div className="lg:col-span-2">
          <Alert tone="bad" title={`${data.overdue} boarder${data.overdue === 1 ? '' : 's'} not back on time`}>{say('Tell the boarding master or house parent. Sign them in as soon as they arrive.')}</Alert>
        </div>
      )}
      <Card title={`Boarders leaving today · ${data.leaving.length}`} subtitle="Approved exeats. Check the collector is on the pick-up list.">
        {!data.leaving.length ? (
          <EmptyState icon={<DoorOpen />} title="No boarders due to leave today" />
        ) : (
          <ul className="divide-y divide-surface-line">{data.leaving.map((e: any) => <ExeatRow key={e.id} e={e} canDecide={false} onChanged={reload} />)}</ul>
        )}
      </Card>
      <Card title={`Boarders out · ${data.out.length}`} subtitle={data.overdue ? `${data.overdue} overdue` : 'Sign them back in when they return.'}>
        {!data.out.length ? (
          <EmptyState icon={<CheckCircle />} title="No boarders out" />
        ) : (
          <ul className="divide-y divide-surface-line">{data.out.map((e: any) => <ExeatRow key={e.id} e={e} canDecide={false} onChanged={reload} />)}</ul>
        )}
      </Card>
    </div>
  );
}

function VisitorForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ fullName: '', phone: '', idLast4: '', purpose: '', vehicleReg: '' });
  const [host, setHost] = useState<Person | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await api.post('/gate/visitors', { ...f, hostStaffId: host?.id ?? null });
      onSaved();
    } catch (e) {
      setErr(e);
      setSaving(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Sign in a visitor">
      <div className="space-y-4">
        <Field label="Full name" error={fieldError(err, 'fullName')}><Input value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} autoFocus /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Phone"><Input type="tel" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="ID: last 4 digits" error={fieldError(err, 'idLast4')} hint="Never the full number"><Input inputMode="numeric" maxLength={4} value={f.idLast4} onChange={(e) => setF({ ...f, idLast4: e.target.value })} /></Field>
        </div>
        <Field label="Purpose of visit" error={fieldError(err, 'purpose')}><Input value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} placeholder={say('Meeting the class teacher')} /></Field>
        <PersonPicker kind="staff" value={host} onChange={setHost} label="Visiting (optional)" />
        <Field label="Vehicle registration (optional)"><Input value={f.vehicleReg} onChange={(e) => setF({ ...f, vehicleReg: e.target.value })} /></Field>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={saving} onClick={save}>Sign in</Button></div>
      </div>
    </Modal>
  );
}

function PickupFlow({ onClose }: { onClose: () => void }) {
  const t = useTerms();
  const [learner, setLearner] = useState<Person | null>(null);
  const info = useApi<any>(learner ? `/gate/pickup/${learner.id}` : null);
  const [choice, setChoice] = useState<string>('');
  const [other, setOther] = useState({ collectorName: '', collectorPhone: '', idLast4: '' });
  const [reason, setReason] = useState('');
  const [override, setOverride] = useState('');
  const [result, setResult] = useState<any | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const chosen = info.data?.guardians.find((g: any) => g.id === choice);
  const notAuthorised = choice === 'other' || (chosen && !chosen.canPickup);
  const submit = async (overrideNote?: string) => {
    setSaving(true);
    setErr(null);
    try {
      const body = { studentId: learner!.id, reason, overrideNote, ...(choice === 'other' ? other : chosen?.canPickup ? { guardianId: choice } : { guardianId: choice, collectorName: chosen?.name }) };
      setResult(await api.post('/gate/pickups', body));
    } catch (e) {
      setErr(e);
    } finally {
      setSaving(false);
    }
  };
  if (result)
    return (
      <Modal open onClose={onClose} title="Early pick-up">
        <div className={clsx('rounded-2xl p-5 text-center', result.released ? (result.authorised ? 'bg-growth-soft' : 'bg-amber-50') : 'bg-red-50')}>
          {result.released ? <CheckCircle weight="fill" className={clsx('mx-auto h-12 w-12', result.authorised ? 'text-growth' : 'text-warn')} /> : <XCircle weight="fill" className="mx-auto h-12 w-12 text-bad" />}
          <p className="heading-6 mt-2">{result.released ? (result.authorised ? `Release ${learner!.name}` : 'Released on override') : 'NOT authorised. Do not release.'}</p>
          {result.warning && <p className="body-5 mt-2 text-ink">{result.warning}</p>}
          <p className="caption-4 mt-2 text-ink-soft">{smsNote(result.sms).trim()}</p>
        </div>
        {!result.released && (
          <div className="mt-4 space-y-3">
            <Field label="Release anyway? Say who approved it" error={fieldError(err, 'overrideNote')} hint={say('Only with a phone call to the parent or the principal’s approval.')}><Input value={override} onChange={(e) => setOverride(e.target.value)} placeholder="Principal phoned the mother at 11:05, she confirmed" /></Field>
            <Button variant="danger" className="w-full" loading={saving} disabled={override.length < 10} onClick={async () => { setResult(null); await submit(override); }}>Release on override</Button>
          </div>
        )}
        <Button className="mt-4 w-full" variant="secondary" onClick={onClose}>Done</Button>
      </Modal>
    );
  return (
    <Modal open onClose={onClose} title="Early pick-up">
      <div className="space-y-4">
        <PersonPicker kind="learners" value={learner} onChange={(p) => { setLearner(p); setChoice(''); }} />
        {info.data && (
          <div>
            <p className="label">Who is collecting?</p>
            <div className="space-y-2">
              {info.data.guardians.map((g: any) => (
                <button key={g.id} type="button" onClick={() => setChoice(g.id)} className={clsx('flex w-full items-center justify-between gap-2 rounded-xl border-2 px-3 py-3 text-left', choice === g.id ? 'border-brand' : 'border-surface-line')}>
                  <span>
                    <span className="body-5 block font-semibold">{g.name}</span>
                    <span className="caption-5 text-ink-soft">{g.relationship} · {g.phone}</span>
                  </span>
                  {g.canPickup ? <Badge tone="ok"><CheckCircle weight="fill" /> Allowed</Badge> : <Badge tone="bad"><ShieldWarning weight="fill" /> NOT allowed</Badge>}
                </button>
              ))}
              <button type="button" onClick={() => setChoice('other')} className={clsx('w-full rounded-xl border-2 px-3 py-3 text-left body-5 font-semibold', choice === 'other' ? 'border-brand' : 'border-surface-line')}>Someone else</button>
            </div>
          </div>
        )}
        {choice === 'other' && (
          <div className="space-y-2">
            <Field label="Their name" error={fieldError(err, 'collectorName')}><Input value={other.collectorName} onChange={(e) => setOther({ ...other, collectorName: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Phone"><Input type="tel" value={other.collectorPhone} onChange={(e) => setOther({ ...other, collectorPhone: e.target.value })} /></Field>
              <Field label="ID: last 4" error={fieldError(err, 'idLast4')}><Input maxLength={4} inputMode="numeric" value={other.idLast4} onChange={(e) => setOther({ ...other, idLast4: e.target.value })} /></Field>
            </div>
          </div>
        )}
        {notAuthorised && <Alert tone="bad" title="NOT authorised">This person is not on the {t.guardian}’s pick-up list. Do not release the {t.learner} without approval.</Alert>}
        {choice && <Field label="Reason (optional)"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Clinic appointment" /></Field>}
        {err && !fieldError(err, 'collectorName') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={saving} disabled={!learner || !choice} onClick={() => submit()}>Check and record</Button>
        </div>
      </div>
    </Modal>
  );
}

// ═════════════ Sick bay
const OUTCOME: Record<string, { label: string; tone: Tone }> = {
  back_to_class: { label: 'Back to class', tone: 'ok' },
  resting: { label: 'Resting', tone: 'brand' },
  sent_home: { label: 'Sent home', tone: 'warn' },
  referred: { label: 'Referred', tone: 'bad' },
};

export function HealthPage() {
  const { tab, bar } = useTabs([
    { key: 'visits', label: 'Sick bay' },
    { key: 'notes', label: 'Health notes' },
  ]);
  return (
    <div>
      <PageHeader eyebrow="Campus" title="Sick bay" description="Visits, who went home, and allergies." />
      {bar}
      {tab === 'visits' && <SickBay />}
      {tab === 'notes' && <HealthNotesList canEdit showConditions />}
    </div>
  );
}

function SickBay() {
  const t = useTerms();
  const { data, error, loading, reload } = useApi<any>('/health/today', { live: true });
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const update = async (id: string, outcome: string) => {
    try {
      const r = await api.patch<any>(`/health/visits/${id}`, { outcome });
      toast(`Updated.${smsNote(r.sms)}`);
      reload();
    } catch (e) {
      toast(errText(e), 'bad');
    }
  };
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !data) return <Loading />;
  return (
    <div className="space-y-5">
      <Button size="lg" className="w-full sm:w-auto" onClick={() => setOpen(true)}><Plus className="h-5 w-5" /> Record a visit</Button>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Visits today" value={data.todayCount} icon={<FirstAidKit />} />
        <Stat label="Sent home today" value={data.sentHomeToday} tone={data.sentHomeToday ? 'warn' : undefined} />
        <Stat label="Resting now" value={data.restingNow} />
        <Stat label="This week" value={data.weekCount} />
      </div>
      {data.frequent.length > 0 && (
        <Card title="Frequent visitors" subtitle={`${data.frequentRule.visits} or more visits in ${data.frequentRule.days} days. Worth a call home.`}>
          <ul className="divide-y divide-surface-line">
            {data.frequent.map((f: any) => (
              <Row key={f.studentId}>
                <div className="min-w-0 flex-1"><p className="body-5 font-semibold">{f.name}</p><p className="caption-5 text-ink-soft">{f.className} · last {fmtDate(f.lastVisit)}</p></div>
                <Badge tone="warn">{f.visits} visits</Badge>
              </Row>
            ))}
          </ul>
        </Card>
      )}
      <Card title="Visits this week">
        {!data.visits.length ? (
          <EmptyState icon={<FirstAidKit />} title="No visits this week" />
        ) : (
          <ul className="divide-y divide-surface-line">
            {data.visits.map((v: any) => (
              <Row key={v.id}>
                <div className="min-w-0 flex-1">
                  <p className="body-5 font-semibold">{v.name} <span className="caption-5 font-normal text-ink-soft">{v.className}</span> {v.recentVisits >= data.frequentRule.visits && <Badge tone="warn">Frequent</Badge>}</p>
                  <p className="caption-5 text-ink-soft">
                    {v.date === data.today ? `Today ${fmtTime(v.visitedAt)}` : `${fmtDate(v.visitedAt, { weekday: 'short' })} ${fmtTime(v.visitedAt)}`} · {v.complaint}
                    {v.temperature ? ` · ${v.temperature}°C` : ''}{v.action ? ` · ${v.action}` : ''}
                  </p>
                </div>
                <Badge tone={OUTCOME[v.outcome].tone}>{OUTCOME[v.outcome].label}</Badge>
                {v.date === data.today && v.outcome === 'resting' && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="secondary" onClick={() => update(v.id, 'back_to_class')}>{say('Back to class')}</Button>
                    <Button size="sm" variant="secondary" onClick={() => update(v.id, 'sent_home')}>Send home</Button>
                  </div>
                )}
              </Row>
            ))}
          </ul>
        )}
      </Card>
      {open && <VisitForm onClose={() => setOpen(false)} onSaved={(msg) => { setOpen(false); toast(msg); reload(); }} learnerWord={t.learner} />}
    </div>
  );
}

function VisitForm({ onClose, onSaved, learnerWord }: { onClose: () => void; onSaved: (msg: string) => void; learnerWord: string }) {
  const [who, setWho] = useState<Person | null>(null);
  const profile = useApi<any>(who ? `/campus/learners/${who.id}` : null);
  const [f, setF] = useState({ complaint: '', temperature: '', action: '', outcome: 'back_to_class', notify: true });
  const [err, setErr] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.post<any>('/health/visits', { studentId: who!.id, complaint: f.complaint, temperature: f.temperature ? Number(f.temperature) : null, action: f.action, outcome: f.outcome, notify: f.notify });
      onSaved(`Visit recorded.${smsNote(r.sms)}${r.frequent ? ` ${r.recentVisits} visits in two weeks: consider calling home.` : ''}`);
    } catch (e) {
      setErr(e);
      setSaving(false);
    }
  };
  const h = profile.data?.health;
  return (
    <Modal open onClose={onClose} title="Record a sick-bay visit">
      <div className="space-y-4">
        <PersonPicker kind="learners" value={who} onChange={setWho} />
        {h && (
          <Alert tone={h.severe ? 'bad' : 'warn'} title="Health notes">
            {[h.conditions, h.allergies?.length ? `Allergies: ${h.allergies.join(', ')}` : null].filter(Boolean).join(' · ')}
          </Alert>
        )}
        {profile.data?.visits?.length > 0 && <p className="caption-4 text-ink-soft">{profile.data.visits.length} visit{profile.data.visits.length === 1 ? '' : 's'} in the last 30 days.</p>}
        <Field label="What is wrong?" error={fieldError(err, 'complaint')}><Input value={f.complaint} onChange={(e) => setF({ ...f, complaint: e.target.value })} placeholder="Headache" /></Field>
        <Field label="Temperature °C (optional)" error={fieldError(err, 'temperature')}>
          <div className="relative"><Thermometer className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" /><Input className="pl-9" type="number" step="0.1" inputMode="decimal" value={f.temperature} onChange={(e) => setF({ ...f, temperature: e.target.value })} /></div>
        </Field>
        <Field label="What you did"><Input value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} placeholder="Paracetamol, rested 30 minutes" /></Field>
        <div>
          <p className="label">Outcome</p>
          <div className="grid grid-cols-2 gap-2">
            {Object.entries(OUTCOME).map(([k, o]) => (
              <Button key={k} type="button" variant={f.outcome === k ? 'primary' : 'secondary'} onClick={() => setF({ ...f, outcome: k })}>{o.label}</Button>
            ))}
          </div>
        </div>
        {(f.outcome === 'sent_home' || f.outcome === 'referred') && <Toggle checked={f.notify} onChange={(v) => setF({ ...f, notify: v })} label={say('Text the parent')} description={say`Only if the parent agreed to SMS from the school about this ${learnerWord}.`} />}
        {err && !fieldError(err, 'complaint') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={saving} disabled={!who} onClick={save}>Save visit</Button></div>
      </div>
    </Modal>
  );
}

// ═════════════ Library
export function LibraryPage() {
  const { data, reload } = useApi<any>('/library');
  const [issue, setIssue] = useState(false);
  const [version, setVersion] = useState(0);
  const { tab, bar } = useTabs([
    { key: 'loans', label: 'On loan' },
    { key: 'overdue', label: 'Overdue' },
    { key: 'books', label: 'Catalogue' },
  ]);
  const refresh = () => { reload(); setVersion((v) => v + 1); };
  return (
    <div>
      <PageHeader eyebrow="Campus" title="Library" description="Books, who has them, and what is overdue." actions={<Button onClick={() => setIssue(true)}><BookOpen className="h-4 w-4" /> Issue a book</Button>} />
      {data && (
        <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Titles" value={fmtNum(data.titles)} sub={`${fmtNum(data.copies)} copies`} icon={<Books />} />
          <Stat label="On loan" value={fmtNum(data.onLoan)} />
          <Stat label="Overdue" value={fmtNum(data.overdue)} tone={data.overdue ? 'bad' : undefined} />
          <Stat label="Today" value={`${data.issuedToday} out`} sub={`${data.returnedToday} returned`} />
        </div>
      )}
      {bar}
      <div key={version}>
        {(tab === 'loans' || tab === 'overdue') && <LoansList status={tab === 'loans' ? 'open' : 'overdue'} onChange={refresh} />}
        {tab === 'books' && <Catalogue onChange={refresh} />}
      </div>
      {issue && <IssueForm loanDays={data?.loanDays ?? 14} onClose={() => setIssue(false)} onSaved={() => { setIssue(false); refresh(); }} />}
    </div>
  );
}

function LoansList({ status, onChange }: { status: 'open' | 'overdue'; onChange: () => void }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data, error, loading, reload } = useApi<any[]>(`/library/loans?status=${status}&q=${encodeURIComponent(dq)}`);
  const toast = useToast();
  const ret = async (id: string) => {
    try {
      await api.post(`/library/loans/${id}/return`);
      toast('Returned.');
      reload();
      onChange();
    } catch (e) {
      toast(errText(e), 'bad');
    }
  };
  return (
    <div className="space-y-3">
      <Input placeholder="Search title or borrower" value={q} onChange={(e) => setQ(e.target.value)} />
      {error && <ErrorState error={error} onRetry={reload} />}
      {loading && !data && <Skeleton className="h-48" />}
      {data && (
        <Card>
          {!data.length ? (
            <EmptyState icon={status === 'overdue' ? <CheckCircle /> : <Books />} title={status === 'overdue' ? 'Nothing overdue' : 'No books on loan'} />
          ) : (
            <ul className="divide-y divide-surface-line">
              {data.map((l) => (
                <Row key={l.id}>
                  <div className="min-w-0 flex-1">
                    <p className="body-5 font-semibold">{l.title}</p>
                    <p className="caption-5 text-ink-soft">{l.borrower}{l.className ? ` · ${l.className}` : l.borrowerType === 'staff' ? ' · staff' : ''} · due {fmtDate(l.dueOn)}</p>
                  </div>
                  {l.daysOverdue > 0 ? <Badge tone="bad">{l.daysOverdue} days late</Badge> : <Badge>Due {fmtDate(l.dueOn)}</Badge>}
                  <Button size="sm" variant="secondary" onClick={() => ret(l.id)}><ArrowCounterClockwise className="h-4 w-4" /> Returned</Button>
                </Row>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}

function Catalogue({ onChange }: { onChange: () => void }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data, error, loading, reload } = useApi<any[]>(`/library/books?q=${encodeURIComponent(dq)}`);
  const [edit, setEdit] = useState<any | null>(null);
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Input className="min-w-0 flex-1" placeholder="Search title, author or ISBN" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button onClick={() => setEdit({})}><Plus className="h-4 w-4" /> Add book</Button>
      </div>
      {error && <ErrorState error={error} onRetry={reload} />}
      {loading && !data && <Skeleton className="h-48" />}
      {data && (
        <Card>
          {!data.length ? (
            <EmptyState icon={<Books />} title="No books found" />
          ) : (
            <ul className="divide-y divide-surface-line">
              {data.map((b) => (
                <Row key={b.id}>
                  <div className="min-w-0 flex-1">
                    <p className="body-5 font-semibold">{b.title}</p>
                    <p className="caption-5 text-ink-soft">{[b.author, b.category, b.isbn ? `ISBN ${b.isbn}` : null].filter(Boolean).join(' · ')}</p>
                  </div>
                  <Badge tone={b.available > 0 ? 'ok' : 'warn'}>{b.available} of {b.copies} in</Badge>
                  <Button size="sm" variant="ghost" aria-label="Edit book" onClick={() => setEdit(b)}><PencilSimple className="h-4 w-4" /></Button>
                </Row>
              ))}
            </ul>
          )}
        </Card>
      )}
      {edit && <BookForm book={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); onChange(); }} />}
    </div>
  );
}

function BookForm({ book, onClose, onSaved }: { book: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ title: book.title ?? '', author: book.author ?? '', isbn: book.isbn ?? '', category: book.category ?? '', copies: String(book.copies ?? 1) });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      if (book.id) await api.patch(`/library/books/${book.id}`, f);
      else await api.post('/library/books', f);
      onSaved();
    } catch (e) {
      setErr(e);
    }
  };
  return (
    <Modal open onClose={onClose} title={book.id ? 'Edit book' : 'Add a book'}>
      <div className="space-y-4">
        <Field label="Title" error={fieldError(err, 'title')}><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Author (optional)"><Input value={f.author} onChange={(e) => setF({ ...f, author: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="ISBN (optional)" error={fieldError(err, 'isbn')}><Input inputMode="numeric" value={f.isbn} onChange={(e) => setF({ ...f, isbn: e.target.value })} /></Field>
          <Field label="Copies" error={fieldError(err, 'copies')}><Input type="number" inputMode="numeric" value={f.copies} onChange={(e) => setF({ ...f, copies: e.target.value })} /></Field>
        </div>
        <Field label="Category (optional)"><Input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="Novel, Textbook, Reference" /></Field>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Save</Button></div>
      </div>
    </Modal>
  );
}

function IssueForm({ loanDays, onClose, onSaved }: { loanDays: number; onClose: () => void; onSaved: () => void }) {
  const t = useTerms();
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const books = useApi<any[]>(`/library/books?q=${encodeURIComponent(dq)}`);
  const [book, setBook] = useState<any | null>(null);
  const [kind, setKind] = useState<'learners' | 'staff'>('learners');
  const [who, setWho] = useState<Person | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const toast = useToast();
  const save = async () => {
    try {
      const r = await api.post<any>('/library/loans', { bookId: book.id, [kind === 'learners' ? 'studentId' : 'staffId']: who!.id });
      toast(`Issued. Due back ${fmtDate(r.dueOn, { weekday: 'short', day: 'numeric', month: 'short' })}.`);
      onSaved();
    } catch (e) {
      setErr(e);
    }
  };
  return (
    <Modal open onClose={onClose} title="Issue a book">
      <div className="space-y-4">
        {book ? (
          <Field label="Book">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-surface-line bg-surface-sunken px-3 py-2">
              <span className="body-5 font-semibold">{book.title}</span>
              <Button size="sm" variant="ghost" onClick={() => setBook(null)}>Change</Button>
            </div>
          </Field>
        ) : (
          <Field label="Book">
            <Input placeholder="Search title, author or ISBN" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            <ul className="mt-2 max-h-48 divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
              {books.data?.slice(0, 30).map((b) => (
                <li key={b.id}>
                  <button type="button" disabled={b.available <= 0} onClick={() => setBook(b)} className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left enabled:hover:bg-surface-sunken disabled:opacity-50">
                    <span className="body-5">{b.title}</span><span className="caption-5 text-ink-soft">{b.available} in</span>
                  </button>
                </li>
              ))}
            </ul>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Button variant={kind === 'learners' ? 'primary' : 'secondary'} onClick={() => { setKind('learners'); setWho(null); }}>{t.Learner}</Button>
          <Button variant={kind === 'staff' ? 'primary' : 'secondary'} onClick={() => { setKind('staff'); setWho(null); }}>Staff</Button>
        </div>
        <PersonPicker key={kind} kind={kind} value={who} onChange={setWho} label="Borrower" />
        <p className="caption-4 text-ink-soft">Due back in {loanDays} days.</p>
        {err ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!book || !who} onClick={save}>Issue</Button></div>
      </div>
    </Modal>
  );
}

// ═════════════ Dashboard duty cards (support staff)
const DUTY_PERMS = ['transport.operate', 'meals.manage', 'gate.operate', 'health.manage', 'library.manage'];

function DutyCard({ icon, title, to, children }: { icon: ReactNode; title: string; to: string; children: ReactNode }) {
  return (
    <section className="card flex flex-col p-5">
      <header className="mb-3 flex items-center gap-2">
        <span className="rounded-xl bg-sky-soft p-2 text-brand [&>svg]:h-5 [&>svg]:w-5">{icon}</span>
        <h2 className="title-2 flex-1 font-semibold">{title}</h2>
      </header>
      <div className="flex-1">{children}</div>
      <Link to={to} className="mt-4 inline-flex text-sm font-semibold text-brand hover:underline">Open →</Link>
    </section>
  );
}

/** Cards for the signed-in support staff member's dashboard: driver, cook, security, nurse, librarian. */
/** People whose day is a duty (driver, cook, nurse, gate…). Leaders can open these pages but it is not their daily job. */
export function useHasDuty() {
  const { can, me } = useAuth();
  return can(...DUTY_PERMS) && me?.activeRole?.dashboard !== 'principal';
}

export function CampusDutyCards() {
  const t = useTerms();
  const relevant = useHasDuty();
  const { data } = useApi<any>(relevant ? '/campus/duty' : null, { live: true });
  if (!relevant || !data || !Object.keys(data).length) return null;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {data.transport && (
        <DutyCard icon={<Bus />} title="Today’s route" to="/app/transport">
          {!data.transport.routes.length ? (
            <p className="body-5 text-ink-soft">No route assigned to you yet.</p>
          ) : (
            <ul className="space-y-3">
              {data.transport.routes.map((r: any) => {
                const next = !r.morning ? 'morning' : r.morning.status !== 'completed' ? null : !r.evening ? 'evening' : null;
                return (
                  <li key={r.id}>
                    <p className="body-5 font-semibold">{r.name} <span className="caption-5 font-normal text-ink-soft">{r.regNo}</span></p>
                    <div className="mt-1 flex flex-wrap gap-2">{tripBadge(r.morning, r.morningRiders)}{r.evening && tripBadge(r.evening, r.eveningRiders)}</div>
                    {next && <Link to="/app/transport" className="mt-2 inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand font-semibold text-white"><Play weight="fill" className="h-5 w-5" /> Start {next} trip</Link>}
                  </li>
                );
              })}
            </ul>
          )}
        </DutyCard>
      )}
      {data.meals && (
        <DutyCard icon={<ForkKnife />} title="Kitchen today" to="/app/meals">
          <p className="heading-5">{fmtNum(data.meals.expected)} lunches</p>
          <p className="caption-4 mt-1 text-ink-soft">
            {data.meals.learners} {t.learners} + {data.meals.staff} staff
            {data.meals.diets.map((d: any) => ` · ${d.count} ${DIET_LABEL[d.diet]?.toLowerCase()}`).join('')}
            {data.meals.allergyCounts.length ? ` · ${allergySummary(data.meals.allergyCounts)} allergies` : ''}
          </p>
          {data.meals.lunchMenu && <p className="body-5 mt-2">{data.meals.lunchMenu}</p>}
          {data.meals.allergies.length > 0 && (
            <ul className="mt-3 space-y-1">
              {data.meals.allergies.map((a: any) => (
                <li key={a.studentId} className="caption-4"><span className="font-semibold">{a.name}</span> <span className="text-ink-soft">{a.className}</span> · <span className={a.severe ? 'text-bad' : 'text-warn'}>{a.allergies.join(', ')}</span></li>
              ))}
            </ul>
          )}
          {data.meals.lowStock > 0 && <p className="caption-4 mt-2 text-bad">{data.meals.lowStock} stock items running low</p>}
        </DutyCard>
      )}
      {data.gate && (
        <DutyCard icon={<DoorOpen />} title="Gate" to="/app/gate">
          <p className="heading-5">{data.gate.onSiteCount} on site</p>
          <p className="caption-4 mt-1 text-ink-soft">{data.gate.pickupsToday} early pick-ups today{data.gate.refusedToday ? ` · ${data.gate.refusedToday} refused` : ''}</p>
          <ul className="mt-3 space-y-1">{data.gate.onSite.map((v: any) => <li key={v.id} className="caption-4"><span className="font-semibold">{v.name}</span> <span className="text-ink-soft">· {v.purpose} · since {fmtTime(v.signedInAt)}</span></li>)}</ul>
        </DutyCard>
      )}
      {data.health && (
        <DutyCard icon={<FirstAidKit />} title="Sick bay today" to="/app/health">
          <p className="heading-5">{data.health.count} visits</p>
          <p className="caption-4 mt-1 text-ink-soft">{data.health.sentHome} sent home · {data.health.resting} resting</p>
          <ul className="mt-3 space-y-1">{data.health.visits.map((v: any) => <li key={v.id} className="caption-4"><span className="font-semibold">{v.name}</span> <span className="text-ink-soft">{v.className} · {fmtTime(v.visitedAt)} · {v.complaint}</span></li>)}</ul>
        </DutyCard>
      )}
      {data.library && (
        <DutyCard icon={<Books />} title="Library" to="/app/library?tab=overdue">
          <p className={clsx('heading-5', data.library.overdueCount && 'text-bad')}>{data.library.overdueCount} overdue</p>
          <p className="caption-4 mt-1 text-ink-soft">{data.library.onLoan} books on loan</p>
          <ul className="mt-3 space-y-1">{data.library.overdue.map((l: any) => <li key={l.id} className="caption-4"><span className="font-semibold">{l.borrower}</span> <span className="text-ink-soft">{l.className ?? ''} · {l.title} · {l.daysOverdue} days</span></li>)}</ul>
        </DutyCard>
      )}
    </div>
  );
}

// ═════════════ Parent portal and profile panels
function busLine(trip: any, evening: boolean) {
  if (trip.absent) return 'Marked absent';
  const parts: string[] = [];
  if (trip.boardedAt) parts.push(`boarded ${fmtTime(trip.boardedAt)}`);
  if (trip.droppedAt) parts.push(`${evening ? 'dropped' : 'at school'} ${fmtTime(trip.droppedAt)}`);
  if (!parts.length) return trip.status === 'completed' ? 'Not on the bus' : 'Bus on the way';
  return parts.join(', ');
}

/** Parent portal: today's bus, sick-bay visits this week, library books. Nothing when there is nothing to show. */
export function ParentCampusCard({ studentId }: { studentId: string }) {
  const { data } = useApi<any>(`/campus/learners/${studentId}`);
  if (!data) return null;
  const weekAgo = Date.now() - 7 * 86400000;
  const visits = data.visits.filter((v: any) => new Date(v.visitedAt).getTime() >= weekAgo);
  const tr = data.transport;
  if (!tr && !visits.length && !data.loans.length && !data.pickups.length) return null;
  return (
    <Card title="At school today">
      <ul className="divide-y divide-surface-line">
        {tr && (
          <Row>
            <Bus className="h-5 w-5 text-brand" />
            <div className="min-w-0 flex-1">
              <p className="body-5 font-semibold">{tr.route}{tr.stop ? ` · ${tr.stop}` : ''}</p>
              {tr.today.length ? (
                tr.today.slice().reverse().map((t: any) => <p key={t.direction} className="caption-4 text-ink-soft">{DIRECTION[t.direction as 'morning']}: {busLine(t, t.direction === 'evening')}</p>)
              ) : (
                <p className="caption-4 text-ink-soft">No trip yet today{tr.morningAt ? ` · pick-up ${tr.morningAt}` : ''}{tr.eveningAt ? ` · drop-off ${tr.eveningAt}` : ''}</p>
              )}
            </div>
          </Row>
        )}
        {data.pickups.slice(0, 2).map((p: any, i: number) => (
          <Row key={i}>
            <DoorOpen className={clsx('h-5 w-5', p.released ? 'text-brand' : 'text-bad')} />
            <p className="body-5 min-w-0 flex-1">{p.released ? `Collected early by ${p.collectorName}` : `${p.collectorName} was not allowed to collect`} <span className="caption-5 text-ink-soft">· {fmtDate(p.recordedAt, { weekday: 'short' })} {fmtTime(p.recordedAt)}</span></p>
          </Row>
        ))}
        {visits.map((v: any) => (
          <Row key={v.id}>
            <FirstAidKit className="h-5 w-5 text-warn" />
            <div className="min-w-0 flex-1">
              <p className="body-5">Sick bay: {v.complaint}</p>
              <p className="caption-5 text-ink-soft">{fmtDate(v.visitedAt, { weekday: 'short', day: 'numeric', month: 'short' })} {fmtTime(v.visitedAt)} · {OUTCOME[v.outcome].label}</p>
            </div>
          </Row>
        ))}
        {data.loans.map((l: any) => (
          <Row key={l.id}>
            <Books className="h-5 w-5 text-brand" />
            <p className="body-5 min-w-0 flex-1">{l.title}</p>
            <Badge tone={l.overdue ? 'bad' : 'neutral'}>{l.overdue ? 'Overdue' : `Due ${fmtDate(l.dueOn)}`}</Badge>
          </Row>
        ))}
      </ul>
    </Card>
  );
}

/** Learner profile: transport, health notes, sick-bay visits, books on loan, recent pick-ups. */
export function LearnerCampusPanel({ studentId }: { studentId: string }) {
  const { data } = useApi<any>(`/campus/learners/${studentId}`);
  if (!data) return null;
  const { transport: tr, health: h, visits, loans, pickups } = data;
  if (!tr && !h && !visits.length && !loans.length && !pickups.length) return null;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {tr && (
        <Card title={<span className="inline-flex items-center gap-2"><Bus className="h-4 w-4 text-brand" /> School bus</span>}>
          <dl className="grid grid-cols-2 gap-3 p-5 text-sm">
            <div><dt className="caption-5 text-ink-soft">Route</dt><dd className="font-medium">{tr.route}</dd></div>
            <div><dt className="caption-5 text-ink-soft">Stop</dt><dd className="font-medium">{tr.stop ?? <Badge tone="warn">Not set</Badge>}</dd></div>
            <div><dt className="caption-5 text-ink-soft">Times</dt><dd>{tr.morning ? tr.morningAt ?? '—' : 'no morning'} / {tr.evening ? tr.eveningAt ?? '—' : 'no evening'}</dd></div>
            <div><dt className="caption-5 text-ink-soft">Vehicle · driver</dt><dd>{tr.regNo ?? '—'} · {tr.driverName ?? '—'}</dd></div>
            <div className="col-span-2"><dt className="caption-5 text-ink-soft">Today</dt><dd>{tr.today.length ? tr.today.slice().reverse().map((t: any) => `${DIRECTION[t.direction as 'morning']}: ${busLine(t, t.direction === 'evening')}`).join(' · ') : 'No trip yet'}</dd></div>
          </dl>
        </Card>
      )}
      {h && (
        <Card title={<span className="inline-flex items-center gap-2"><FirstAidKit className="h-4 w-4 text-brand" /> Health notes {h.severe && <Badge tone="bad">Severe allergy</Badge>}</span>}>
          <div className="space-y-2 p-5 text-sm">
            {h.allergies.length > 0 && <div className="flex flex-wrap gap-1">{h.allergies.map((a: string) => <Badge key={a} tone="warn">{a}</Badge>)}</div>}
            {h.conditions && <p>{h.conditions}</p>}
            {h.diet !== 'none' && <p className="text-ink-soft">Diet: {DIET_LABEL[h.diet]}{h.dietNotes ? ` · ${h.dietNotes}` : ''}</p>}
            {h.diet === 'none' && h.dietNotes && <p className="text-ink-soft">{h.dietNotes}</p>}
          </div>
        </Card>
      )}
      {visits.length > 0 && (
        <Card title={`Sick bay · last 30 days (${visits.length})`}>
          <ul className="divide-y divide-surface-line">
            {visits.map((v: any) => (
              <Row key={v.id}>
                <div className="min-w-0 flex-1"><p className="body-5">{v.complaint}{v.temperature ? ` · ${v.temperature}°C` : ''}</p><p className="caption-5 text-ink-soft">{fmtDate(v.visitedAt, { weekday: 'short', day: 'numeric', month: 'short' })} {fmtTime(v.visitedAt)}{v.action ? ` · ${v.action}` : ''}</p></div>
                <Badge tone={OUTCOME[v.outcome].tone}>{OUTCOME[v.outcome].label}</Badge>
              </Row>
            ))}
          </ul>
        </Card>
      )}
      {(loans.length > 0 || pickups.length > 0) && (
        <Card title="Library and gate">
          <ul className="divide-y divide-surface-line">
            {loans.map((l: any) => (
              <Row key={l.id}><Books className="h-4 w-4 text-brand" /><span className="body-5 min-w-0 flex-1">{l.title}</span><Badge tone={l.overdue ? 'bad' : 'neutral'}>{l.overdue ? 'Overdue' : `Due ${fmtDate(l.dueOn)}`}</Badge></Row>
            ))}
            {pickups.map((p: any, i: number) => (
              <Row key={`p${i}`}><DoorOpen className={clsx('h-4 w-4', p.released ? 'text-brand' : 'text-bad')} /><span className="body-5 min-w-0 flex-1">{p.released ? 'Collected early' : 'Pick-up refused'}: {p.collectorName}{p.reason ? ` · ${p.reason}` : ''}</span><span className="caption-5 text-ink-soft">{fmtDate(p.recordedAt)} {fmtTime(p.recordedAt)}</span></Row>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

const ACTIVITY_LABEL: Record<string, string> = {
  tripsDriven: 'bus trips (30 days)', loansIssued: 'library loans issued (30 days)', sickBayVisits: 'sick-bay visits recorded (30 days)',
  visitorsLogged: 'visitors signed in (30 days)', pickupsChecked: 'pick-ups checked (30 days)', mealsLogged: 'meal counts logged (30 days)',
};

/** Staff profile: vehicle and route for drivers, books on loan, and campus duty activity. */
export function StaffCampusPanel({ staffId }: { staffId: string }) {
  const { data } = useApi<any>(`/campus/staff/${staffId}`);
  if (!data) return null;
  const { vehicles, routes, tripsToday, loans, activity } = data;
  if (!vehicles.length && !loans.length && !Object.keys(activity).length) return null;
  return (
    <Card title="Campus duties">
      <ul className="divide-y divide-surface-line">
        {vehicles.map((v: any) => (
          <Row key={v.id}><SteeringWheel className="h-4 w-4 text-brand" /><span className="body-5 min-w-0 flex-1">Drives <span className="font-semibold">{v.regNo}</span>{v.name ? ` · ${v.name}` : ''} · {v.capacity} seats</span></Row>
        ))}
        {routes.map((r: any) => {
          const trips = tripsToday.filter((x: any) => x.routeId === r.id);
          return (
            <Row key={r.id}>
              <MapPin className="h-4 w-4 text-brand" />
              <span className="body-5 min-w-0 flex-1">{r.name} · {r.stops} stops · {r.riders} riders</span>
              <div className="flex flex-wrap gap-1">{trips.map((x: any) => <Badge key={x.id} tone={x.status === 'completed' ? 'ok' : 'brand'}>{DIRECTION[x.direction as 'morning']} {x.status === 'completed' ? 'done' : 'on the road'}</Badge>)}</div>
            </Row>
          );
        })}
        {Object.entries(activity).map(([k, v]) => (
          <Row key={k}><Clock className="h-4 w-4 text-ink-faint" /><span className="body-5 min-w-0 flex-1"><span className="font-semibold">{v as number}</span> {ACTIVITY_LABEL[k] ?? k}</span></Row>
        ))}
        {loans.map((l: any) => (
          <Row key={l.id}><Books className="h-4 w-4 text-brand" /><span className="body-5 min-w-0 flex-1">Borrowed: {l.title}</span><Badge tone={l.overdue ? 'bad' : 'neutral'}>{l.overdue ? 'Overdue' : `Due ${fmtDate(l.dueOn)}`}</Badge></Row>
        ))}
      </ul>
    </Card>
  );
}

