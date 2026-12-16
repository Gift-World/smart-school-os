import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { clsx } from 'clsx';
import { Notebook, Bed, Camera, Package, UserPlus, ArrowsLeftRight, Receipt, PencilSimpleLine, ChalkboardTeacher } from '@phosphor-icons/react';
import { AlertTriangle, ArrowRight, CalendarCheck2, CheckCircle2, ChevronDown, ClipboardList, Clock, Mail, Sun, Wallet } from '../../components/icons';
import { Button, useToast } from '../../components/ui';
import { useApi } from '../../lib/hooks';
import { useAuth } from '../../lib/auth';
import { useT, type Key } from '../../lib/i18n';
import { api } from '../../lib/api';
import { fmtDate, fmtMoney } from '../../lib/format';

export interface TodayCard {
  id: string;
  kind: string;
  tone: 'urgent' | 'normal';
  href: string | null;
  vars: Record<string, string | number | null>;
  act?: 'clock_in' | 'leave' | 'correction';
  ref?: string;
}
export interface TodayData {
  today: string;
  schoolDay: boolean;
  cards: TodayCard[];
  numbers: { key: 'learnersIn' | 'staffIn' | 'moneyToday' | 'moneyOwed'; value: number; of?: number; href: string; trend?: number[] }[];
  failed: string[];
}

const LOOK: Record<string, { icon: ReactNode; area: Key }> = {
  clock: { icon: <Clock />, area: 'today.area.you' },
  register: { icon: <CalendarCheck2 />, area: 'today.area.class' },
  cover: { icon: <ChalkboardTeacher />, area: 'today.area.class' },
  rollMorning: { icon: <Bed />, area: 'today.area.boarding' },
  rollEvening: { icon: <Bed />, area: 'today.area.boarding' },
  exeats: { icon: <Bed />, area: 'today.area.boarding' },
  childAbsent: { icon: <AlertTriangle />, area: 'today.area.child' },
  childFees: { icon: <Wallet />, area: 'today.area.child' },
  leave: { icon: <Sun />, area: 'today.area.staff' },
  correction: { icon: <PencilSimpleLine />, area: 'today.area.school' },
  registersMissing: { icon: <AlertTriangle />, area: 'today.area.school' },
  notes: { icon: <Mail />, area: 'today.area.parents' },
  slips: { icon: <Receipt />, area: 'today.area.money' },
  receipts: { icon: <Camera />, area: 'today.area.money' },
  myReceipt: { icon: <Camera />, area: 'today.area.you' },
  unmatched: { icon: <ArrowsLeftRight />, area: 'today.area.money' },
  reversals: { icon: <Wallet />, area: 'today.area.money' },
  admissions: { icon: <UserPlus />, area: 'today.area.school' },
  requisitions: { icon: <Package />, area: 'today.area.stores' },
  toMark: { icon: <Notebook />, area: 'today.area.class' },
  results: { icon: <ClipboardList />, area: 'today.area.class' },
};
const FALLBACK = { icon: <ClipboardList />, area: 'today.area.school' as Key };

/** Cards put off with "Later" stay off until tomorrow, or until something about them changes (their id changes). */
function useLater(today: string, userId: string | undefined) {
  const key = `eduos.today.later.${userId}`;
  const [ids, setIds] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? 'null');
      return v?.day === today && Array.isArray(v.ids) ? v.ids : [];
    } catch {
      return [];
    }
  });
  const save = (next: string[]) => {
    setIds(next);
    try {
      localStorage.setItem(key, JSON.stringify({ day: today, ids: next }));
    } catch {
      /* storage unavailable: "Later" lasts until the page is reloaded */
    }
  };
  return { ids, put: (id: string) => save([...ids, id]), clear: () => save([]) };
}

function useCardText() {
  const t = useT();
  return (c: TodayCard) => {
    const v: Record<string, string | number | null> = { ...c.vars };
    if (typeof v.amount === 'number') v.amount = fmtMoney(v.amount);
    for (const k of ['from', 'to', 'date']) if (typeof v[k] === 'string') v[k] = fmtDate(v[k] as string);
    if (c.kind === 'leave') {
      v.leaveKind = t(`today.leaveKind.${c.vars.leaveKind}` as Key);
      v.range = v.from === v.to ? v.from : `${v.from} – ${v.to}`;
    }
    if (c.kind === 'correction') {
      v.fromStatus = c.vars.fromStatus ? t(`status.${c.vars.fromStatus}` as Key) : '—';
      v.toStatus = t(`status.${c.vars.toStatus}` as Key);
    }
    const quote = c.kind === 'notes' ? c.vars.body : c.kind === 'leave' || c.kind === 'correction' || c.kind === 'myReceipt' ? c.vars.reason : null;
    delete v.body; // {body} is never part of a sentence; it is shown as a quote
    return { title: t(`today.${c.kind}.title` as Key, v), body: t(`today.${c.kind}.body` as Key, v), go: t(`today.${c.kind}.go` as Key, v), quote: quote as string | null };
  };
}

const iconBox = (tone: TodayCard['tone']) => (tone === 'urgent' ? 'bg-amber-50 text-amber-700' : 'bg-brand-soft text-brand');

/**
 * The next thing to do: one big card at a time, most pressing first. Swipe it away or press Later
 * to see the next one. The list is finite on purpose: it ends with "All done".
 */
export function NextThing({ data, reload, quiet }: { data: TodayData; reload: () => void; quiet?: boolean }) {
  const { me } = useAuth();
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const text = useCardText();
  const later = useLater(data.today, me?.user?.id);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const [all, setAll] = useState(false);
  const [doneIds, setDoneIds] = useState<string[]>([]);
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);

  const open = data.cards.filter((c) => !doneIds.includes(c.id));
  const queue = open.filter((c) => !later.ids.includes(c.id));
  const waiting = open.length - queue.length;
  const c = queue[0];
  useEffect(() => {
    setSure(false);
    setDx(0);
  }, [c?.id]);

  // Someone with a duty card above is not "all done" just because no task is waiting.
  if (!c && quiet && !waiting && !data.failed.length) return <p className="card body-6 px-5 py-4 text-ink-soft">{t('today.done.duty')}</p>;
  if (!c)
    return (
      <section className="card flex flex-col items-center px-6 py-10 text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-growth-soft text-growth"><CheckCircle2 className="h-9 w-9" weight="fill" /></span>
        <h2 className="heading-5 mt-4">{waiting || data.failed.length ? t('today.done.restTitle') : t('today.done.title')}</h2>
        {waiting > 0 ? (
          <p className="body-6 mt-1 text-ink-soft">{t('today.done.rest', { count: waiting })}</p>
        ) : (
          !data.failed.length && <p className="body-6 mt-1 max-w-xs text-ink-soft">{data.schoolDay ? t('today.done.body') : t('today.done.noSchool')}</p>
        )}
        {data.failed.length > 0 && <p className="caption-4 mt-3 text-amber-700">{t('today.partial')}</p>}
        {waiting > 0 && <Button variant="secondary" className="mt-5" onClick={later.clear}>{t('today.showLater')}</Button>}
      </section>
    );

  const w = text(c);
  const look = LOOK[c.kind] ?? FALLBACK;
  const asks = c.act === 'leave' || c.act === 'correction';
  const finish = (msg: string) => {
    toast(msg);
    setDoneIds((d) => [...d, c.id]);
    reload();
  };
  const act = async () => {
    if (!c.act) return navigate(c.href!);
    // Decisions that message someone or change a record ask once more on the same button.
    if (asks && !sure) return setSure(true);
    setBusy(true);
    try {
      if (c.act === 'clock_in') {
        const r = await api.post<{ late?: boolean }>('/attendance/clock', { action: 'in' });
        finish(r.late ? t('clk.toastLate') : t('clk.toastIn'));
      } else {
        await api.post(c.act === 'leave' ? `/leave/${c.ref}/decide` : `/attendance/corrections/${c.ref}/decide`, { decision: 'approve' });
        finish(t('today.approved'));
      }
    } catch (e) {
      toast((e as Error).message, 'bad');
      reload();
    } finally {
      setBusy(false);
      setSure(false);
    }
  };
  const putOff = () => later.put(c.id);

  return (
    <section aria-label={t('today.next')}>
      <div className="mb-2 flex items-center justify-between px-1">
        <h2 className="body-4">{t('today.next')}</h2>
        <span className="flex items-center gap-3">
        {waiting > 0 && <button onClick={later.clear} className="caption-4 -my-2 rounded-lg py-2 text-ink-soft" title={t('today.showLater')}>{t('today.putOff', { count: waiting })}</button>}
        {queue.length > 1 && (
          <button onClick={() => setAll((a) => !a)} aria-expanded={all} className="caption-3 -my-2 flex items-center gap-1 rounded-lg py-2 text-brand">
            {all ? t('today.showOne') : t('today.showAll', { count: queue.length })} <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform', all && 'rotate-180')} />
          </button>
        )}
        </span>
      </div>
      {all && queue.length > 1 ? (
        <ul className="card divide-y divide-surface-line overflow-hidden">
          {queue.map((i) => {
            const x = text(i);
            const row = (
              <>
                <span className={clsx('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl [&>svg]:h-5 [&>svg]:w-5', iconBox(i.tone))}>{(LOOK[i.kind] ?? FALLBACK).icon}</span>
                <span className="min-w-0 flex-1"><span className="body-4 block">{x.title}</span><span className="caption-5 block text-ink-soft">{x.body}</span></span>
                <ArrowRight className="h-4 w-4 shrink-0 text-ink-faint" />
              </>
            );
            const cls = 'flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-sunken';
            // Clocking in has no page of its own: it is always first, so go back to the single card.
            return <li key={i.id}>{i.href ? <Link to={i.href} className={cls}>{row}</Link> : <button className={cls} onClick={() => setAll(false)}>{row}</button>}</li>;
          })}
        </ul>
      ) : (
        <div className="relative pb-2">
          {/* The edge of the next card shows there is more behind this one. */}
          {queue.length > 1 && <div aria-hidden className="absolute inset-x-4 bottom-0 h-8 rounded-card border border-surface-line bg-white/70" />}
          <article
            key={c.id}
            className="card relative touch-pan-y p-5 sm:p-6"
            style={dx ? { transform: `translateX(${dx}px) rotate(${dx / 40}deg)`, opacity: 1 - Math.min(0.5, Math.abs(dx) / 400) } : undefined}
            onTouchStart={(e) => {
              start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
            }}
            onTouchMove={(e) => {
              if (!start.current || busy) return;
              const mx = e.touches[0].clientX - start.current.x;
              if (Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(e.touches[0].clientY - start.current.y)) setDx(mx);
            }}
            onTouchEnd={() => {
              start.current = null;
              if (Math.abs(dx) > 110) putOff();
              else setDx(0);
            }}
            onTouchCancel={() => {
              start.current = null;
              setDx(0);
            }}
          >
            <div className="flex items-center gap-3">
              <span className={clsx('flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl [&>svg]:h-7 [&>svg]:w-7', iconBox(c.tone))}>{look.icon}</span>
              <div className="min-w-0">
                <p className="caption-3 text-ink-soft">{t(look.area)}</p>
                {c.tone === 'urgent' && <p className="caption-3 text-amber-700">{t('today.urgent')}</p>}
              </div>
            </div>
            <h3 className="heading-5 mt-4 leading-tight">{w.title}</h3>
            <p className="body-3 mt-1.5 text-ink-soft">{w.body}</p>
            {w.quote && <p className="body-6 mt-3 line-clamp-3 rounded-xl bg-surface-sunken px-3 py-2 text-ink-soft">“{w.quote}”</p>}
            <div className="mt-5 grid grid-cols-[1fr_auto] gap-2">
              <Button size="lg" className="h-14 w-full !text-base" loading={busy} onClick={act}>
                {sure ? t('today.sure') : w.go}
              </Button>
              <Button size="lg" variant="secondary" className="h-14" disabled={busy} onClick={sure ? () => setSure(false) : putOff}>{sure ? t('common.cancel') : t('today.later')}</Button>
            </div>
            {asks && c.href && <Link to={c.href} className="caption-3 mt-3 inline-block py-1 text-brand">{t('today.seeDetails')}</Link>}
          </article>
        </div>
      )}
      {data.failed.length > 0 && <p className="caption-4 mt-3 px-1 text-amber-700">{t('today.partial')}</p>}
    </section>
  );
}

/** For parents: the same "next thing" on top of their children's page, quiet when there is nothing. */
export function ParentNext() {
  const { data, reload } = useApi<TodayData>('/today', { live: true });
  if (!data?.cards.length) return null;
  return <NextThing data={data} reload={reload} />;
}
