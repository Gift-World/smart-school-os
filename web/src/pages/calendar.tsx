import { say } from '../lib/say';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ProfilePhoto } from '../components/ProfilePhoto';
import { Link, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { CaretLeft, DownloadSimple, PencilSimple, Trash, CalendarBlank, Rows, SquaresFour, ListBullets } from '@phosphor-icons/react';
import { CalendarCheck2, ChevronRight, Plus, MapPin, Clock, Search, ArrowLeft, Users, Phone, X } from '../components/icons';
import { useApi } from '../lib/hooks';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTerms } from '../lib/terms';
import { fmtDate, fmtLongDate, fmtMoney, schoolToday, timeAgo } from '../lib/format';
import { Alert, Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Progress, Select, Skeleton, Spinner, Stat, Checkbox, useToast, type Tone } from '../components/ui';
import { SecurityPanel } from './security';

// ═════════════ Shared model
export interface CalItem {
  id: string;
  source: 'event' | 'period' | 'lesson' | 'cover' | 'leave' | 'assessment' | 'fee';
  kind: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  detail: string | null;
  event?: { id: string; kind: string; audience: string; classIds: string[]; description: string | null; createdBy: string | null };
}
interface CalResponse {
  from: string;
  to: string;
  today: string;
  subject: { kind: 'self' | 'staff' | 'student'; name: string; subtitle: string; staffId: string | null; studentId: string | null };
  canManage: boolean;
  lessonsOmitted: boolean;
  items: CalItem[];
}

const KIND: Record<string, { label: string; chip: string; dot: string }> = {
  term: { label: 'Term dates', chip: 'bg-sky-50 border-sky-200 text-sky-900', dot: 'bg-sky-500' },
  holiday: { label: 'Holiday', chip: 'bg-rose-50 border-rose-200 text-rose-900', dot: 'bg-rose-500' },
  exam: { label: 'Exam', chip: 'bg-amber-50 border-amber-200 text-amber-900', dot: 'bg-amber-500' },
  meeting: { label: 'Meeting', chip: 'bg-indigo-50 border-indigo-200 text-indigo-900', dot: 'bg-indigo-500' },
  sports: { label: 'Sports', chip: 'bg-emerald-50 border-emerald-200 text-emerald-900', dot: 'bg-emerald-500' },
  parents_day: { label: 'Parents’ day', chip: 'bg-violet-50 border-violet-200 text-violet-900', dot: 'bg-violet-500' },
  trip: { label: 'Trip', chip: 'bg-teal-50 border-teal-200 text-teal-900', dot: 'bg-teal-500' },
  other: { label: 'Other', chip: 'bg-slate-50 border-slate-200 text-slate-800', dot: 'bg-slate-400' },
  lesson: { label: 'Lesson', chip: 'bg-blue-50 border-blue-200 text-blue-900', dot: 'bg-blue-500' },
  cover: { label: 'Cover duty', chip: 'bg-orange-50 border-orange-200 text-orange-900', dot: 'bg-orange-500' },
  leave: { label: 'Leave', chip: 'bg-lime-50 border-lime-200 text-lime-900', dot: 'bg-lime-600' },
  assessment: { label: 'Assessment', chip: 'bg-fuchsia-50 border-fuchsia-200 text-fuchsia-900', dot: 'bg-fuchsia-500' },
  fee: { label: 'Fees', chip: 'bg-yellow-50 border-yellow-300 text-yellow-900', dot: 'bg-yellow-500' },
};
const kindOf = (k: string) => KIND[k] ?? KIND.other;
const EVENT_KINDS = ['term', 'holiday', 'exam', 'meeting', 'sports', 'parents_day', 'trip', 'other'];

// Date helpers (YYYY-MM-DD, UTC arithmetic so time zones never shift a day).
const shift = (d: string, n: number) => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const isoDow = (d: string) => ((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;
const monday = (d: string) => shift(d, 1 - isoDow(d));
const monthStart = (d: string) => d.slice(0, 8) + '01';
const addMonths = (d: string, n: number) => {
  const x = new Date(monthStart(d) + 'T00:00:00Z');
  x.setUTCMonth(x.getUTCMonth() + n);
  return x.toISOString().slice(0, 10);
};
const monthEnd = (d: string) => shift(addMonths(d, 1), -1);
const fmtUtc = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-KE', { timeZone: 'UTC', ...o }).format(new Date(d + 'T00:00:00Z'));
const covers = (i: CalItem, d: string) => i.start <= d && i.end >= d;
const timeLabel = (i: CalItem) => (i.allDay || !i.startTime ? 'All day' : `${i.startTime}${i.endTime ? `–${i.endTime}` : ''}`);
const AUDIENCE_LABEL: Record<string, string> = { everyone: 'Everyone', staff: 'Staff only', parents: 'Parents', learners: 'Learners', classes: 'Selected classes' };

function useIsPhone() {
  const q = '(max-width: 639px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

function KindDot({ kind, className }: { kind: string; className?: string }) {
  return <span className={clsx('inline-block h-2 w-2 shrink-0 rounded-full', kindOf(kind).dot, className)} aria-hidden />;
}

/** One calendar entry as a row (agenda, day lists, cards). */
function ItemRow({ item, onClick, compact }: { item: CalItem; onClick?: () => void; compact?: boolean }) {
  const k = kindOf(item.kind);
  const body = (
    <>
      <span className={clsx('w-16 shrink-0 pt-0.5 text-xs tabular-nums', compact ? 'text-ink-soft' : 'font-medium text-ink')}>{item.allDay || !item.startTime ? 'All day' : item.startTime}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <KindDot kind={item.kind} />
          <span className="truncate text-sm font-medium">{item.title}</span>
        </span>
        {!compact && (item.location || item.detail || item.start !== item.end) && (
          <span className="mt-0.5 block truncate pl-4 text-xs text-ink-soft">
            {[item.start !== item.end ? `${fmtUtc(item.start, { day: 'numeric', month: 'short' })} to ${fmtUtc(item.end, { day: 'numeric', month: 'short' })}` : null, item.location, item.detail].filter(Boolean).join(' · ')}
          </span>
        )}
      </span>
      {!compact && <span className={clsx('hidden shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold sm:inline', k.chip)}>{k.label}</span>}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="flex w-full items-start gap-2 px-4 py-2.5 text-left transition duration-300 ease-out hover:bg-surface-sunken/70">
      {body}
    </button>
  ) : (
    <div className="flex items-start gap-2 px-4 py-2.5">{body}</div>
  );
}

// ═════════════ Calendar page
type View = 'month' | 'week' | 'agenda';

export function CalendarPage() {
  const [params, setParams] = useSearchParams();
  const isPhone = useIsPhone();
  const today = schoolToday();
  const staffId = params.get('staffId');
  const studentId = params.get('studentId');
  const view = (params.get('view') as View) || (isPhone ? 'agenda' : 'month');
  const anchor = params.get('date') || today;
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v == null ? next.delete(k) : next.set(k, v);
    setParams(next, { replace: true });
  };

  const [from, to] = useMemo(() => {
    if (view === 'month') {
      const s = monday(monthStart(anchor));
      return [s, shift(monday(monthEnd(anchor)), 6)];
    }
    if (view === 'week') return [monday(anchor), shift(monday(anchor), 6)];
    return [anchor, shift(anchor, 27)];
  }, [view, anchor]);

  const who = staffId ? `&staffId=${staffId}` : studentId ? `&studentId=${studentId}` : '';
  const { data, error, loading, reload } = useApi<CalResponse>(`/calendar?from=${from}&to=${to}${who}`);
  const meta = useApi<any>('/calendar/meta');
  const [selected, setSelected] = useState<CalItem | null>(null);
  const [editing, setEditing] = useState<{ item?: CalItem; date?: string } | null>(null);
  const [dayOpen, setDayOpen] = useState<string | null>(null);

  const step = (dir: number) => set({ date: view === 'month' ? addMonths(anchor, dir) : shift(anchor, dir * (view === 'week' ? 7 : 28)) });
  const title =
    view === 'month'
      ? fmtUtc(anchor, { month: 'long', year: 'numeric' })
      : view === 'week'
        ? `${fmtUtc(from, { day: 'numeric', month: 'short' })} – ${fmtUtc(to, { day: 'numeric', month: 'short', year: 'numeric' })}`
        : `From ${fmtUtc(from, { weekday: 'short', day: 'numeric', month: 'short' })}`;
  const icsHref = `/api/calendar/export.ics?from=${shift(today, -30)}&to=${shift(today, 180)}${who}`;
  const canManage = !!meta.data?.canManage;
  const viewingOther = !!(staffId || studentId);

  return (
    <div>
      <PageHeader
        eyebrow="Calendar"
        title={viewingOther && data ? `${data.subject.name}’s calendar` : 'Calendar'}
        description={viewingOther && data ? data.subject.subtitle : 'Events, term dates, lessons, leave and deadlines.'}
        actions={
          <>
            {viewingOther && (
              <Button variant="secondary" size="sm" onClick={() => set({ staffId: null, studentId: null })}>
                <ArrowLeft className="h-4 w-4" /> My calendar
              </Button>
            )}
            <a href={icsHref} className="inline-flex items-center gap-2 rounded-xl border border-surface-line bg-white px-3 py-1.5 text-sm font-medium text-ink transition duration-300 ease-out hover:bg-surface-sunken">
              <DownloadSimple className="h-4 w-4" /> Export .ics
            </a>
            {canManage && (
              <Button size="sm" onClick={() => setEditing({ date: anchor >= today ? anchor : today })}>
                <Plus className="h-4 w-4" /> Add event
              </Button>
            )}
          </>
        }
      />

      {(meta.data?.canPickStaff || meta.data?.canPickStudents) && <PersonPicker onPick={(p) => set(p.type === 'staff' ? { staffId: p.id, studentId: null } : { studentId: p.id, staffId: null })} />}

      <div className="card mb-4 flex flex-wrap items-center gap-2 p-3">
        <div className="flex items-center gap-1">
          <button onClick={() => step(-1)} className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label="Previous">
            <CaretLeft className="h-4 w-4" />
          </button>
          <Button variant="secondary" size="sm" onClick={() => set({ date: null })}>
            Today
          </Button>
          <button onClick={() => step(1)} className="rounded-lg p-2 text-ink-soft hover:bg-surface-sunken" aria-label="Next">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <h2 className="title-3 min-w-0 flex-1 truncate font-semibold">{title}</h2>
        <div className="flex rounded-xl bg-surface-sunken p-1" role="tablist" aria-label="Calendar view">
          {([['month', 'Month', SquaresFour], ['week', 'Week', Rows], ['agenda', 'Agenda', ListBullets]] as const).map(([v, label, Icon]) => (
            <button
              key={v}
              role="tab"
              aria-selected={view === v}
              onClick={() => set({ view: v })}
              className={clsx('flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition duration-300 ease-out', view === v ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <Skeleton className="h-[480px]" />
      ) : (
        <div className={clsx('transition-opacity duration-300', loading && 'opacity-60')}>
          {data.lessonsOmitted && <Alert tone="brand">Lessons are hidden for long ranges. Switch to week or agenda view to see them.</Alert>}
          {view === 'month' && <MonthGrid anchor={anchor} from={from} to={to} today={data.today} items={data.items} onDay={setDayOpen} onItem={setSelected} />}
          {view === 'week' && <WeekColumns from={from} today={data.today} items={data.items} onItem={setSelected} />}
          {view === 'agenda' && <Agenda from={from} to={to} today={data.today} items={data.items} onItem={setSelected} />}
          <Legend items={data.items} />
        </div>
      )}

      <Modal open={!!dayOpen} onClose={() => setDayOpen(null)} title={dayOpen ? fmtLongDate(dayOpen) : ''}>
        {dayOpen && data && (
          <div className="-mx-5 -my-2">
            {data.items.filter((i) => covers(i, dayOpen)).length === 0 ? (
              <EmptyState icon={<CalendarBlank />} title="Nothing on this day" />
            ) : (
              <div className="divide-y divide-surface-line">
                {data.items.filter((i) => covers(i, dayOpen)).map((i) => (
                  <ItemRow key={i.id} item={i} onClick={() => { setDayOpen(null); setSelected(i); }} />
                ))}
              </div>
            )}
            {canManage && (
              <div className="px-5 pt-3">
                <Button size="sm" variant="secondary" onClick={() => { setEditing({ date: dayOpen }); setDayOpen(null); }}>
                  <Plus className="h-4 w-4" /> Add event on this day
                </Button>
              </div>
            )}
          </div>
        )}
      </Modal>

      <ItemDetails item={selected} canManage={canManage} onClose={() => setSelected(null)} onEdit={(i) => { setSelected(null); setEditing({ item: i }); }} onDeleted={() => { setSelected(null); reload(); }} classes={meta.data?.classes ?? []} />
      {editing && <EventForm initial={editing} classes={meta.data?.classes ?? []} type={meta.data?.type} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </div>
  );
}

function Legend({ items }: { items: CalItem[] }) {
  const kinds = [...new Set(items.map((i) => i.kind))];
  if (!kinds.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
      {kinds.map((k) => (
        <span key={k} className="flex items-center gap-1.5 text-xs text-ink-soft">
          <KindDot kind={k} /> {kindOf(k).label}
        </span>
      ))}
    </div>
  );
}

function MonthGrid({ anchor, from, to, today, items, onDay, onItem }: { anchor: string; from: string; to: string; today: string; items: CalItem[]; onDay: (d: string) => void; onItem: (i: CalItem) => void }) {
  const days: string[] = [];
  for (let d = from; d <= to; d = shift(d, 1)) days.push(d);
  const month = anchor.slice(0, 7);
  return (
    <div className="card overflow-hidden">
      <div className="grid grid-cols-7 border-b border-surface-line bg-surface-sunken/60">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="px-1 py-2 text-center text-[11px] font-semibold uppercase tracking-wider text-ink-faint sm:px-2 sm:text-left">
            <span className="sm:hidden">{d[0]}</span>
            <span className="hidden sm:inline">{d}</span>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d) => {
          const dayItems = items.filter((i) => covers(i, d));
          const lessons = dayItems.filter((i) => i.source === 'lesson' || i.source === 'cover');
          const others = dayItems.filter((i) => !(i.source === 'lesson' || i.source === 'cover'));
          const inMonth = d.slice(0, 7) === month;
          return (
            <div key={d} className={clsx('min-h-[64px] border-b border-r border-surface-line p-1 sm:min-h-[112px] sm:p-1.5', !inMonth && 'bg-surface-sunken/50', isoDow(d) >= 6 && inMonth && 'bg-surface-sunken/30')}>
              <button onClick={() => onDay(d)} className="flex w-full items-center justify-between" aria-label={`Open ${fmtLongDate(d)}`}>
                <span className={clsx('flex h-6 w-6 items-center justify-center rounded-full text-xs tabular-nums', d === today ? 'bg-brand font-semibold text-white' : inMonth ? 'text-ink' : 'text-ink-faint')}>{Number(d.slice(8))}</span>
              </button>
              {/* Phones: dots only. */}
              <button onClick={() => onDay(d)} className="mt-1 flex flex-wrap gap-0.5 sm:hidden" aria-hidden tabIndex={-1}>
                {[...new Set(dayItems.map((i) => i.kind))].slice(0, 4).map((k) => <KindDot key={k} kind={k} className="h-1.5 w-1.5" />)}
              </button>
              <div className="mt-1 hidden space-y-0.5 sm:block">
                {others.slice(0, 3).map((i) => (
                  <button key={i.id} onClick={() => onItem(i)} className={clsx('block w-full truncate rounded-md border px-1.5 py-0.5 text-left text-[11px] font-medium', kindOf(i.kind).chip)} title={i.title}>
                    {!i.allDay && i.startTime ? `${i.startTime} ` : ''}
                    {i.title}
                  </button>
                ))}
                {lessons.length > 0 && (
                  <button onClick={() => onDay(d)} className={clsx('block w-full truncate rounded-md border px-1.5 py-0.5 text-left text-[11px] font-medium', KIND.lesson.chip)}>
                    {lessons.length} lesson{lessons.length === 1 ? '' : 's'}
                  </button>
                )}
                {others.length > 3 && (
                  <button onClick={() => onDay(d)} className="px-1 text-[11px] font-semibold text-brand">
                    +{others.length - 3} more
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WeekColumns({ from, today, items, onItem }: { from: string; today: string; items: CalItem[]; onItem: (i: CalItem) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => shift(from, i));
  return (
    <div className="grid gap-3 lg:grid-cols-7 lg:gap-2">
      {days.map((d) => {
        const list = items.filter((i) => covers(i, d));
        return (
          <section key={d} className={clsx('card min-w-0', d === today && 'ring-2 ring-brand/40')}>
            <header className="flex items-baseline justify-between border-b border-surface-line px-3 py-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-ink-faint">{fmtUtc(d, { weekday: 'short' })}</span>
              <span className={clsx('text-sm font-semibold tabular-nums', d === today && 'text-brand')}>{fmtUtc(d, { day: 'numeric', month: 'short' })}</span>
            </header>
            <div className="space-y-1 p-2">
              {list.length === 0 && <p className="px-1 py-2 text-xs text-ink-faint">Nothing scheduled</p>}
              {list.map((i) => (
                <button key={i.id} onClick={() => onItem(i)} className={clsx('block w-full rounded-lg border px-2 py-1.5 text-left', kindOf(i.kind).chip)}>
                  <span className="block text-[11px] font-semibold tabular-nums opacity-80">{timeLabel(i)}</span>
                  <span className="block break-words text-xs font-medium">{i.title}</span>
                  {i.location && <span className="block truncate text-[11px] opacity-75">{i.location}</span>}
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Agenda({ from, to, today, items, onItem }: { from: string; to: string; today: string; items: CalItem[]; onItem: (i: CalItem) => void }) {
  const days: { d: string; list: CalItem[] }[] = [];
  for (let d = from; d <= to; d = shift(d, 1)) {
    // Multi-day items show on their first day in range only.
    const list = items.filter((i) => covers(i, d) && (i.start === d || (d === from && i.start < from)));
    if (list.length) days.push({ d, list });
  }
  if (!days.length) return <Card><EmptyState icon={<CalendarBlank />} title="Nothing scheduled" description="No events, lessons or deadlines in these four weeks." /></Card>;
  return (
    <div className="space-y-3">
      {days.map(({ d, list }) => (
        <section key={d} className="card overflow-hidden">
          <header className={clsx('flex items-center gap-2 border-b border-surface-line px-4 py-2', d === today ? 'bg-brand-soft' : 'bg-surface-sunken/60')}>
            <span className="text-sm font-semibold">{fmtUtc(d, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
            {d === today && <Badge tone="brand">Today</Badge>}
          </header>
          <div className="divide-y divide-surface-line">
            {list.map((i) => (
              <ItemRow key={i.id} item={i} onClick={() => onItem(i)} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function ItemDetails({ item, canManage, onClose, onEdit, onDeleted, classes }: { item: CalItem | null; canManage: boolean; onClose: () => void; onEdit: (i: CalItem) => void; onDeleted: () => void; classes: any[] }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!item) return null;
  const k = kindOf(item.kind);
  const remove = async () => {
    if (!item.event || !window.confirm(`Delete “${item.title}” from the school calendar?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/calendar/events/${item.event.id}`, { method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json' } });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Could not delete the event');
      toast('Event deleted');
      onDeleted();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const classNames = item.event?.classIds.map((id) => classes.find((c) => c.id === id)?.name).filter(Boolean) ?? [];
  return (
    <Modal open onClose={onClose} title={item.title}>
      <div className="space-y-3 text-sm">
        <span className={clsx('inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold', k.chip)}>{k.label}</span>
        <p className="flex items-center gap-2 text-ink-soft">
          <CalendarBlank className="h-4 w-4" />
          {item.start === item.end ? fmtLongDate(item.start) : `${fmtLongDate(item.start)} to ${fmtLongDate(item.end)}`}
        </p>
        <p className="flex items-center gap-2 text-ink-soft"><Clock className="h-4 w-4" /> {timeLabel(item)}</p>
        {item.location && <p className="flex items-center gap-2 text-ink-soft"><MapPin className="h-4 w-4" /> {item.location}</p>}
        {item.event && (
          <p className="flex items-center gap-2 text-ink-soft">
            <Users className="h-4 w-4" /> {AUDIENCE_LABEL[item.event.audience] ?? item.event.audience}
            {classNames.length > 0 && `: ${classNames.join(', ')}`}
          </p>
        )}
        {item.detail && <p className="whitespace-pre-line rounded-xl bg-surface-sunken px-3 py-2">{item.detail}</p>}
        {item.event?.createdBy && <p className="text-xs text-ink-faint">Added by {item.event.createdBy}</p>}
        {item.event && canManage && (
          <div className="flex gap-2 pt-2">
            <Button size="sm" variant="secondary" onClick={() => onEdit(item)}><PencilSimple className="h-4 w-4" /> Edit</Button>
            <Button size="sm" variant="danger" loading={busy} onClick={remove}><Trash className="h-4 w-4" /> Delete</Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Smart defaults per kind: a meeting is a staff afternoon slot, parents' day a Saturday morning… */
function defaultsFor(kind: string, date: string): Partial<EventDraft> {
  const saturday = shift(date, (6 - isoDow(date) + 7) % 7);
  switch (kind) {
    case 'meeting': return { allDay: false, startsAt: '15:30', endsAt: '17:00', audience: 'staff', location: 'Staff room' };
    case 'parents_day': return { allDay: false, startsAt: '09:00', endsAt: '13:00', audience: 'parents', startsOn: saturday, endsOn: saturday, location: 'School hall' };
    case 'sports': return { allDay: false, startsAt: '08:00', endsAt: '16:00', audience: 'everyone', location: 'School field' };
    case 'exam': return { allDay: true, audience: 'learners' };
    case 'trip': return { allDay: false, startsAt: '07:30', endsAt: '16:00', audience: 'classes' };
    case 'holiday': case 'term': return { allDay: true, audience: 'everyone', location: '' };
    default: return {};
  }
}
interface EventDraft { title: string; kind: string; startsOn: string; endsOn: string; allDay: boolean; startsAt: string; endsAt: string; location: string; audience: string; classIds: string[]; description: string }

function EventForm({ initial, classes, type, onClose, onSaved }: { initial: { item?: CalItem; date?: string }; classes: any[]; type?: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const t = useTerms();
  const ev = initial.item;
  const [f, setF] = useState<EventDraft>(() =>
    ev
      ? { title: ev.title, kind: ev.event!.kind, startsOn: ev.start, endsOn: ev.end, allDay: ev.allDay, startsAt: ev.startTime ?? '', endsAt: ev.endTime ?? '', location: ev.location ?? '', audience: ev.event!.audience, classIds: ev.event!.classIds, description: ev.event!.description ?? '' }
      : { title: '', kind: 'other', startsOn: initial.date!, endsOn: initial.date!, allDay: true, startsAt: '09:00', endsAt: '10:00', location: '', audience: 'everyone', classIds: [], description: '' },
  );
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const up = (p: Partial<EventDraft>) => setF((x) => ({ ...x, ...p }));
  const tertiary = type === 'university' || type === 'college' || type === 'tvet';
  const save = async () => {
    setBusy(true);
    setErr(null);
    const payload = { ...f, endsOn: f.endsOn < f.startsOn ? f.startsOn : f.endsOn, startsAt: f.allDay ? null : f.startsAt, endsAt: f.allDay ? null : f.endsAt || null };
    try {
      if (ev?.event) await api.put(`/calendar/events/${ev.event.id}`, payload);
      else await api.post('/calendar/events', payload);
      toast(ev ? 'Event updated' : 'Event added to the calendar');
      onSaved();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const fe = (n: string) => fieldError(err, n);
  return (
    <Modal open onClose={onClose} title={ev ? 'Edit event' : 'Add event'}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {err instanceof ApiError && !err.fields && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Title" error={fe('title')}>
          <Input autoFocus value={f.title} onChange={(e) => up({ title: e.target.value })} placeholder={tertiary ? 'e.g. Senate meeting' : 'e.g. Grade 6 science trip'} error={fe('title')} />
        </Field>
        <Field label="Kind">
          <div className="flex flex-wrap gap-1.5">
            {EVENT_KINDS.map((k) => (
              <button type="button" key={k} onClick={() => up({ kind: k, ...(ev ? {} : defaultsFor(k, f.startsOn)) })} className={clsx('flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition duration-300 ease-out', f.kind === k ? kindOf(k).chip + ' ring-2 ring-brand/30' : 'border-surface-line text-ink-soft hover:bg-surface-sunken')}>
                <KindDot kind={k} /> {kindOf(k).label}
              </button>
            ))}
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts" error={fe('startsOn')}>
            <Input type="date" value={f.startsOn} onChange={(e) => up({ startsOn: e.target.value, endsOn: f.endsOn < e.target.value || f.endsOn === f.startsOn ? e.target.value : f.endsOn })} />
          </Field>
          <Field label="Ends" error={fe('endsOn')}>
            <Input type="date" value={f.endsOn} min={f.startsOn} onChange={(e) => up({ endsOn: e.target.value })} />
          </Field>
        </div>
        <Checkbox label="All day" checked={f.allDay} onChange={(v) => up({ allDay: v })} />
        {!f.allDay && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="From" error={fe('startsAt')}><Input type="time" value={f.startsAt} onChange={(e) => up({ startsAt: e.target.value })} /></Field>
            <Field label="To" error={fe('endsAt')}><Input type="time" value={f.endsAt} onChange={(e) => up({ endsAt: e.target.value })} /></Field>
          </div>
        )}
        <Field label="Location (optional)"><Input value={f.location} onChange={(e) => up({ location: e.target.value })} placeholder="e.g. School hall" /></Field>
        <Field label="Who is it for?" error={fe('classIds')}>
          <Select value={f.audience} onChange={(e) => up({ audience: e.target.value })}>
            <option value="everyone">Everyone</option>
            <option value="staff">Staff only</option>
            <option value="parents">{t.Guardian}s (and staff)</option>
            <option value="learners">{t.Learners}, their {t.guardian}s and staff</option>
            <option value="classes">Specific {t.classes}</option>
          </Select>
        </Field>
        {f.audience === 'classes' && (
          <div className="max-h-44 overflow-y-auto rounded-xl border border-surface-line p-2">
            <div className="grid grid-cols-2 gap-1">
              {classes.map((c) => (
                <label key={c.id} className="flex items-center gap-2 rounded-lg px-2 py-1 text-sm hover:bg-surface-sunken">
                  <input type="checkbox" checked={f.classIds.includes(c.id)} onChange={(e) => up({ classIds: e.target.checked ? [...f.classIds, c.id] : f.classIds.filter((x) => x !== c.id) })} />
                  <span className="truncate">{c.name}</span>
                </label>
              ))}
            </div>
          </div>
        )}
        <Field label="Notes (optional)">
          <textarea className="input min-h-[72px]" value={f.description} onChange={(e) => up({ description: e.target.value })} placeholder="What people should know or bring" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy}>{ev ? 'Save changes' : 'Add event'}</Button>
        </div>
      </form>
    </Modal>
  );
}

function PersonPicker({ onPick }: { onPick: (p: { type: 'staff' | 'student'; id: string }) => void }) {
  const t = useTerms();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);
  const res = useApi<{ staff: any[]; students: any[] }>(debounced.length >= 2 ? `/calendar/people?q=${encodeURIComponent(debounced)}` : null);
  const open = debounced.length >= 2 && !!res.data;
  return (
    <div className="relative mb-4">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
      <input className="input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Open the calendar of a staff member or ${t.learner}…`} aria-label="Find a person" />
      {q && (
        <button onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-ink-faint hover:text-ink" aria-label="Clear">
          <X className="h-4 w-4" />
        </button>
      )}
      {open && (
        <div className="absolute z-30 mt-1 max-h-80 w-full overflow-y-auto rounded-xl border border-surface-line bg-white py-1 shadow-pop">
          {[...res.data!.staff.map((p) => ({ ...p, type: 'staff' as const })), ...res.data!.students.map((p) => ({ ...p, type: 'student' as const }))].map((p) => (
            <button key={p.type + p.id} onClick={() => { onPick({ type: p.type, id: p.id }); setQ(''); }} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-sunken">
              <Avatar name={p.name} size={28} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{p.name}</span>
                <span className="block truncate text-xs text-ink-soft">{p.subtitle}</span>
              </span>
              <Badge tone={p.type === 'staff' ? 'brand' : 'ok'}>{p.type === 'staff' ? 'Staff' : t.Learner}</Badge>
            </button>
          ))}
          {!res.data!.staff.length && !res.data!.students.length && <p className="px-3 py-3 text-sm text-ink-soft">No one matches “{debounced}”.</p>}
        </div>
      )}
    </div>
  );
}

// ═════════════ Dashboard widget: next 5 things
export function MyCalendarCard() {
  const { can } = useAuth();
  const allowed = can('calendar.view', 'calendar.manage');
  const { data, error } = useApi<{ today: string; items: CalItem[] }>(allowed ? '/calendar/upcoming?limit=5' : null);
  if (!allowed) return null;
  return (
    <Card title="Coming up" action={<Link to="/app/calendar" className="text-sm font-semibold text-brand hover:underline">Calendar</Link>}>
      {error ? (
        <p className="px-5 py-4 text-sm text-ink-soft">{error.message}</p>
      ) : !data ? (
        <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9" />)}</div>
      ) : data.items.length === 0 ? (
        <EmptyState icon={<CalendarCheck2 />} title="Nothing coming up" description="No events or deadlines in the next two months." />
      ) : (
        <ul className="divide-y divide-surface-line">
          {data.items.map((i) => (
            <li key={i.id} className="flex items-start gap-3 px-5 py-3">
              <div className="w-11 shrink-0 rounded-lg bg-surface-sunken py-1 text-center">
                <span className="block text-[10px] font-semibold uppercase text-ink-faint">{i.start <= data.today ? 'Today' : fmtUtc(i.start, { month: 'short' })}</span>
                <span className="block text-sm font-semibold tabular-nums">{i.start <= data.today ? (i.startTime ?? '•') : Number(i.start.slice(8))}</span>
              </div>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 truncate text-sm font-medium"><KindDot kind={i.kind} /> <span className="truncate">{i.title}</span></p>
                <p className="truncate text-xs text-ink-soft">{[timeLabel(i), i.location, i.start !== i.end ? `until ${fmtUtc(i.end, { day: 'numeric', month: 'short' })}` : null].filter(Boolean).join(' · ')}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ═════════════ Compact 14-day agenda for a person (profiles)
/**
 * The next 14 days for a staff member or learner (or, with no ids, the signed-in person).
 * Renders nothing when the viewer may not see that person's calendar.
 */
export function PersonCalendarPanel({ staffId, studentId, title = 'Next 14 days' }: { staffId?: string; studentId?: string; title?: string }) {
  const { can } = useAuth();
  const today = schoolToday();
  const who = staffId ? `&staffId=${staffId}` : studentId ? `&studentId=${studentId}` : '';
  const allowed = can('calendar.view', 'calendar.manage');
  const { data, error } = useApi<CalResponse>(allowed ? `/calendar?from=${today}&to=${shift(today, 13)}${who}` : null);
  if (!allowed || (error && error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 402))) return null;
  const link = `/app/calendar?view=agenda${who}`;
  const days: { d: string; lessons: CalItem[]; others: CalItem[] }[] = [];
  if (data)
    for (let d = data.from; d <= data.to; d = shift(d, 1)) {
      const list = data.items.filter((i) => covers(i, d) && (i.start === d || d === data.from));
      const lessons = list.filter((i) => i.source === 'lesson' || i.source === 'cover');
      const others = list.filter((i) => !(i.source === 'lesson' || i.source === 'cover'));
      if (list.length) days.push({ d, lessons, others });
    }
  return (
    <Card title={title} action={can('calendar.view', 'calendar.manage') ? <Link to={link} className="text-sm font-semibold text-brand hover:underline">Full calendar</Link> : undefined}>
      {error ? (
        <p className="px-5 py-4 text-sm text-ink-soft">{error.message}</p>
      ) : !data ? (
        <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9" />)}</div>
      ) : days.length === 0 ? (
        <EmptyState icon={<CalendarBlank />} title="Nothing in the next two weeks" />
      ) : (
        <div className="divide-y divide-surface-line">
          {days.map(({ d, lessons, others }) => (
            <div key={d} className="px-4 py-2.5">
              <p className={clsx('mb-1 text-xs font-semibold uppercase tracking-wider', d === today ? 'text-brand' : 'text-ink-faint')}>{d === today ? 'Today' : fmtUtc(d, { weekday: 'short', day: 'numeric', month: 'short' })}</p>
              <ul className="space-y-1">
                {others.map((i) => (
                  <li key={i.id} className="flex items-start gap-2 text-sm">
                    <KindDot kind={i.kind} className="mt-1.5" />
                    <span className="min-w-0 flex-1"><span className="font-medium">{i.title}</span><span className="text-xs text-ink-soft"> · {timeLabel(i)}{i.location ? ` · ${i.location}` : ''}</span></span>
                  </li>
                ))}
                {lessons.length > 0 && (
                  <li className="flex items-start gap-2 text-sm text-ink-soft">
                    <KindDot kind="lesson" className="mt-1.5" />
                    <span>
                      {lessons.length} lesson{lessons.length === 1 ? '' : 's'}, {lessons[0].startTime}–{lessons[lessons.length - 1].endTime}
                      {lessons.some((l) => l.source === 'cover') && ` · ${lessons.filter((l) => l.source === 'cover').length} cover`}
                    </span>
                  </li>
                )}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ═════════════ My profile
const BAND_TONE: Record<string, Tone> = { EE: 'ok', ME: 'brand', AE: 'warn', BE: 'bad' };
const rateTone = (r: number | null): 'ok' | 'warn' | 'bad' | 'brand' => (r == null ? 'brand' : r >= 90 ? 'ok' : r >= 80 ? 'warn' : 'bad');

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== '');
  return (
    <dl className="divide-y divide-surface-line">
      {shown.map(([k, v]) => (
        <div key={k} className="flex items-start justify-between gap-4 px-5 py-2.5 text-sm">
          <dt className="shrink-0 text-ink-soft">{k}</dt>
          <dd className="min-w-0 break-words text-right font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function ResultsSummary({ results, compact }: { results: any; compact?: boolean }) {
  if (!results?.overall) return <p className="text-sm text-ink-soft">No results recorded {results?.period ? `for ${results.period}` : 'yet'}.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={BAND_TONE[results.overall.band] ?? 'neutral'}>{results.overall.level} · {results.overall.levelLabel}</Badge>
        <span className="text-ink-soft">average {results.overall.avgPoints} of {results.maxPoints}{results.period ? ` · ${results.period}` : ''}</span>
      </div>
      {compact ? (
        <p className="text-xs text-ink-soft">
          {results.strongest && <>Strongest: <span className="font-medium text-ink">{results.strongest}</span></>}
          {results.needsSupport && <> · Needs support: <span className="font-medium text-ink">{results.needsSupport}</span></>}
        </p>
      ) : (
        <ul className="space-y-2">
          {results.subjects.map((s: any) => (
            <li key={s.name} className="text-sm">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate">{s.name}</span>
                <span className="shrink-0 text-xs font-semibold">{s.level} <span className="font-normal text-ink-soft">({s.avgPoints})</span></span>
              </div>
              <Progress value={(100 * s.avgPoints) / results.maxPoints} tone={s.band === 'EE' ? 'ok' : s.band === 'ME' ? 'brand' : s.band === 'AE' ? 'warn' : 'bad'} />
            </li>
          ))}
        </ul>
      )}
      {results.lastAssessedOn && <p className="text-xs text-ink-faint">Last assessed {fmtDate(results.lastAssessedOn)}</p>}
    </div>
  );
}

function FeeLine({ fees }: { fees: any }) {
  if (!fees) return null;
  if (fees.billed === 0) return <Badge>No invoice</Badge>;
  if (fees.balance > 0) return <Badge tone="warn">Owes {fmtMoney(fees.balance)}</Badge>;
  if (fees.balance < 0) return <Badge tone="brand">Credit {fmtMoney(-fees.balance)}</Badge>;
  return <Badge tone="ok">Fully paid</Badge>;
}

export function MyProfilePage() {
  const t = useTerms();
  const { data: p, error, reload } = useApi<any>('/profile');
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!p) return <Spinner />;
  const subtitle = p.staff?.jobTitle ?? (p.student ? `${t.Learner} · ${p.student.className ?? 'No class'}` : p.guardian ? `${t.Guardian} of ${p.guardian.children.map((c: any) => c.name.split(' ')[0]).join(', ')}` : p.roles[0]?.name);
  const s = p.staff;
  const annual = s?.leave?.balances.find((b: any) => b.kind === 'annual');
  return (
    <div className="space-y-5">
      <div className="card flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
        <ProfilePhoto size={64} />
        <div className="min-w-0 flex-1">
          <h1 className="heading-5 break-words">{p.user.fullName}</h1>
          <p className="body-6 text-ink-soft">{subtitle} · {p.institution?.name}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {p.roles.map((r: any) => <Badge key={r.key} tone={r.active ? 'brand' : 'neutral'}>{r.name}</Badge>)}
            {s?.leave?.onLeaveToday && <Badge tone="warn">On leave today</Badge>}
          </div>
        </div>
      </div>

      {s && (s.isTeaching || s.teaching.length > 0 || s.todayLessons.length > 0) && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label={`${t.Classes} taught`} value={new Set(s.teaching.map((x: any) => x.classId)).size} sub={s.classTeacherOf.length ? say`${t.Class} teacher of ${s.classTeacherOf.map((c: any) => c.name).join(', ')}` : undefined} />
          <Stat label={t.Subjects} value={s.subjects.length} />
          <Stat label="Lessons today" value={s.todayLessons.length} sub={s.todayLessons.filter((l: any) => l.isCover).length ? `${s.todayLessons.filter((l: any) => l.isCover).length} cover duty` : undefined} />
          <Stat label="Annual leave left" value={annual?.remaining ?? '—'} sub={annual ? `${annual.used} used${annual.pending ? `, ${annual.pending} pending` : ''} of ${annual.entitled}` : undefined} />
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {s && (s.isTeaching || s.teaching.length > 0 || s.todayLessons.length > 0) && (
            <>
              <Card title="Today’s lessons" subtitle={fmtLongDate(p.today)}>
                {s.todayLessons.length === 0 ? (
                  <EmptyState icon={<CalendarBlank />} title={p.isSchoolDay ? 'No lessons today' : 'No school today'} />
                ) : (
                  <ul className="divide-y divide-surface-line">
                    {s.todayLessons.map((l: any) => (
                      <li key={l.id + (l.isCover ? 'c' : '')} className={clsx('flex items-center gap-3 px-5 py-2.5', l.state === 'done' && 'opacity-60')}>
                        <span className="w-24 shrink-0 text-xs tabular-nums text-ink-soft">{l.startsAt}–{l.endsAt}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{l.subjectName} · {l.className}</span>
                          <span className="block truncate text-xs text-ink-soft">{[l.periodName, l.room, l.isCover ? `covering for ${l.coveringFor ?? 'a colleague'}` : null, l.coveredBy ? `covered by ${l.coveredBy}` : null].filter(Boolean).join(' · ')}</span>
                        </span>
                        {l.state === 'now' && <Badge tone="brand">Now</Badge>}
                        {l.isCover && <Badge tone="warn">Cover</Badge>}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              {s.teaching.length > 0 && (
                <Card title={`${t.Classes} and ${t.subjects}`}>
                  <ul className="divide-y divide-surface-line">
                    {Object.entries(s.teaching.reduce((m: Record<string, any[]>, x: any) => ((m[x.className] ??= []).push(x), m), {})).map(([cls, xs]: [string, any]) => (
                      <li key={cls} className="flex flex-col gap-1 px-5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <span className="text-sm font-medium">{cls} <span className="text-xs font-normal text-ink-soft">· {xs[0].learners} {t.learners}</span></span>
                        <span className="flex flex-wrap gap-1">{xs.map((x: any) => <Badge key={x.subjectName}>{x.subjectName}</Badge>)}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </>
          )}

          {p.student && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Stat label={say('Attendance this term')} value={p.student.attendance.rate == null ? '—' : `${p.student.attendance.rate}%`} tone={p.student.attendance.rate == null ? undefined : rateTone(p.student.attendance.rate) === 'brand' ? undefined : (rateTone(p.student.attendance.rate) as Tone)} sub={`${p.student.attendance.absent} absent · ${p.student.attendance.late} late`} />
                <Stat label="Overall level" value={p.student.results.overall?.level ?? '—'} sub={p.student.results.overall?.levelLabel} />
                {p.student.fees && <Stat label="Fees" value={<FeeLine fees={p.student.fees} />} sub={p.student.fees.nextDue ? `next due ${fmtDate(p.student.fees.nextDue)}` : undefined} />}
              </div>
              <Card title="Results summary"><div className="p-5"><ResultsSummary results={p.student.results} /></div></Card>
              {p.student.subjects.length > 0 && (
                <Card title={`My ${t.subjects}`}>
                  <ul className="divide-y divide-surface-line">
                    {p.student.subjects.map((x: any) => (
                      <li key={x.name} className="flex items-center justify-between gap-3 px-5 py-2 text-sm"><span>{x.name}</span><span className="truncate text-ink-soft">{x.teacher ?? '—'}</span></li>
                    ))}
                  </ul>
                </Card>
              )}
            </>
          )}

          {p.guardian?.children.map((ch: any) => (
            <Card key={ch.id} title={ch.name} subtitle={`${ch.className ?? 'No class'} · Adm. ${ch.admissionNo}`} action={<FeeLine fees={ch.fees} />}>
              <div className="grid gap-4 p-5 sm:grid-cols-2">
                <div>
                  <p className="eyebrow mb-2 text-ink-faint">{say('Attendance this term')}</p>
                  <div className="flex items-center gap-2">
                    <Progress value={ch.attendance.rate ?? 0} tone={rateTone(ch.attendance.rate)} />
                    <span className="w-10 text-right text-sm font-semibold tabular-nums">{ch.attendance.rate ?? '—'}%</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-soft">{ch.attendance.present} present · {ch.attendance.late} late · {ch.attendance.absent} absent</p>
                  {ch.classTeacher && (
                    <p className="mt-3 text-sm">
                      <span className="text-ink-soft">{t.Class}{say(' teacher: ')}</span>
                      <span className="font-medium">{ch.classTeacher}</span>
                      {ch.classTeacherPhone && <a href={`tel:${ch.classTeacherPhone}`} className="ml-2 inline-flex items-center gap-1 text-brand"><Phone className="h-3.5 w-3.5" /> Call</a>}
                    </p>
                  )}
                  {ch.fees && <p className="mt-2 text-xs text-ink-soft">Fees: {fmtMoney(ch.fees.paid)} paid of {fmtMoney(ch.fees.billed)}{ch.fees.nextDue ? ` · next due ${fmtDate(ch.fees.nextDue)}` : ''}</p>}
                </div>
                <div>
                  <p className="eyebrow mb-2 text-ink-faint">Latest results</p>
                  <ResultsSummary results={ch.results} compact />
                </div>
              </div>
            </Card>
          ))}

          {p.can.calendar && <PersonCalendarPanel title="My next 14 days" />}
        </div>

        <div className="space-y-5">
          <Card title="Contact details">
            <Facts
              rows={[
                ['Email', p.user.email && <a href={`mailto:${p.user.email}`} className="text-brand">{p.user.email}</a>],
                ['Phone', p.user.phone ?? s?.phone ?? p.guardian?.records[0]?.phone],
                ['Member since', p.user.memberSince ? fmtDate(p.user.memberSince, { month: 'short', year: 'numeric' }) : null],
                ['Last sign-in', p.user.lastLoginAt ? timeAgo(p.user.lastLoginAt) : null],
              ]}
            />
          </Card>
          {s && (
            <Card title="Staff record">
              <Facts
                rows={[
                  ['Staff no.', s.staffNo],
                  ['TSC no.', s.tscNo],
                  ['Job title', s.jobTitle],
                  ['Department', s.department],
                  ['Employment', s.employmentType ? s.employmentType[0].toUpperCase() + s.employmentType.slice(1) : null],
                  ['Status', s.status === 'active' ? 'Active' : s.status === 'on_leave' ? 'On leave' : s.status],
                  ['Punctuality this term', s.punctuality?.rate != null ? `${s.punctuality.rate}% on time${s.punctuality.avgClockIn ? ` · avg ${s.punctuality.avgClockIn}` : ''}` : null],
                ]}
              />
            </Card>
          )}
          {s?.leave && (
            <Card title={`Leave ${s.leave.year}`} action={p.can.leave ? <Link to="/app/leave" className="text-sm font-semibold text-brand hover:underline">Request</Link> : undefined}>
              <ul className="divide-y divide-surface-line">
                {s.leave.balances.map((b: any) => (
                  <li key={b.kind} className="px-5 py-2.5 text-sm">
                    <div className="mb-1 flex justify-between"><span>{b.label}</span><span className="font-semibold tabular-nums">{b.remaining ?? '—'}{b.entitled != null && <span className="font-normal text-ink-soft"> of {b.entitled} left</span>}</span></div>
                    {b.entitled ? <Progress value={(100 * b.used) / b.entitled} tone={b.remaining === 0 ? 'bad' : 'brand'} /> : null}
                  </li>
                ))}
              </ul>
              {s.leave.upcoming.length > 0 && (
                <div className="border-t border-surface-line px-5 py-3">
                  <p className="eyebrow mb-1 text-ink-faint">Booked</p>
                  {s.leave.upcoming.map((l: any, i: number) => (
                    <p key={i} className="text-sm">{l.label}: {fmtDate(l.startsOn)}{l.endsOn !== l.startsOn ? ` to ${fmtDate(l.endsOn)}` : ''} <Badge tone={l.status === 'approved' ? 'ok' : 'warn'}>{l.status}</Badge></p>
                  ))}
                </div>
              )}
            </Card>
          )}
          {p.student && (
            <Card title={`${t.Learner} record`}>
              <Facts
                rows={[
                  ['Admission no.', p.student.admissionNo],
                  ['UPI', p.student.upi],
                  [t.Class, p.student.className],
                  [`${t.Class} teacher`, p.student.classTeacher && <>{p.student.classTeacher}{p.student.classTeacherPhone && <a href={`tel:${p.student.classTeacherPhone}`} className="ml-2 text-brand">Call</a>}</>],
                  ['Date of birth', p.student.dateOfBirth ? fmtDate(p.student.dateOfBirth, { day: 'numeric', month: 'short', year: 'numeric' }) : null],
                  ['Admitted', p.student.admittedOn ? fmtDate(p.student.admittedOn, { day: 'numeric', month: 'short', year: 'numeric' }) : null],
                ]}
              />
              {p.student.guardians.length > 0 && (
                <div className="border-t border-surface-line px-5 py-3">
                  <p className="eyebrow mb-1 text-ink-faint">{t.Guardian}s</p>
                  {p.student.guardians.map((g: any) => (
                    <p key={g.fullName + g.phone} className="text-sm">{g.fullName} <span className="text-ink-soft">({g.relationship}) · {g.phone}</span></p>
                  ))}
                </div>
              )}
            </Card>
          )}
          {p.guardian?.records.length > 0 && (
            <Card title={`${t.Guardian} record`}>
              <Facts rows={p.guardian.records.flatMap((g: any, i: number) => [[`Name${i ? ` (${i + 1})` : ''}`, g.fullName], ['Relationship', g.relationship], ['Phone', g.phone], ['Email', g.email]] as [string, ReactNode][])} />
            </Card>
          )}
          {p.period && (
            <Card title={`Current ${t.period}`}>
              <Facts rows={[[p.period.name, `${fmtDate(p.period.startsOn)} to ${fmtDate(p.period.endsOn)}`]]} />
            </Card>
          )}
          {!s && !p.student && !p.guardian && (
            <Alert tone="brand" title="No linked record">Your account is not linked to a staff, {t.learner} or {t.guardian} record in this institution. Ask the office to link it.</Alert>
          )}
        </div>
      </div>
      <div className="mt-4">
        <SecurityPanel />
      </div>
    </div>
  );
}
