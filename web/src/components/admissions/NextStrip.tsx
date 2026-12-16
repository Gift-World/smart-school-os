import { say } from '../../lib/say';
import { useState } from 'react';
import { CalendarCheck, HourglassMedium, SealCheck, Tray } from '@phosphor-icons/react';
import { ChevronRight } from '../icons';
import { Button, Card, useToast } from '../ui';
import { api } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useOverPlaces } from './over';

interface Offer { id: string; name: string; levelName: string; replyBy: string }
export interface Desk {
  available: boolean; intakeYear: number; newToReview: number;
  interviewsToday: { id: string; name: string; at: string; place: string | null; when: string }[];
  offersEnding: Offer[]; offersExpired: Offer[];
  freePlaces: { levelId: string; levelName: string; left: number; waiting: number; next: { id: string; firstName: string; name: string; since: string; guardianName: string } }[];
}

/** "What to do next": only what needs a person today. Nothing is sent until someone taps. */
export function NextStrip({ desk, waiting, onOpen, onReview, onChanged }: { desk: Desk; waiting: number; onOpen: (id: string) => void; onReview: () => void; onChanged: () => void }) {
  const toast = useToast();
  const over = useOverPlaces();
  const [busy, setBusy] = useState<string | null>(null);
  const offer = async (f: Desk['freePlaces'][number]) => {
    setBusy(f.next.id);
    try {
      await over.attempt(async (overPlaces) => {
        const r = await api.post<{ notified: { sms: boolean } | null }>(`/admissions/applications/${f.next.id}/status`, { status: 'offered', notify: true, overPlaces });
        toast(`Offer made to ${f.next.firstName}${r.notified?.sms ? say('. The parent was told by SMS') : say('. Please call the parent')}`);
        onChanged();
      });
    } catch (e) {
      toast((e as Error).message, 'bad');
      onChanged();
    } finally {
      setBusy(null);
    }
  };
  const one = (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`;
  const link = 'flex min-h-14 w-full items-center gap-3 px-5 py-3 text-left transition duration-300 ease-out hover:bg-surface-sunken';
  const icon = 'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl [&>svg]:h-5 [&>svg]:w-5';
  const offers = [...desk.offersExpired.map((o) => ({ ...o, ended: true })), ...desk.offersEnding.map((o) => ({ ...o, ended: false }))];
  const nothing = !desk.newToReview && !desk.interviewsToday.length && !offers.length && !desk.freePlaces.length;
  if (nothing) return null;
  return (
    <Card title="What to do next">
      {over.notice && <div className="p-4">{over.notice}</div>}
      <ul className="divide-y divide-surface-line">
        {desk.freePlaces.map((f) => (
          <li key={f.levelId} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <span className={`${icon} bg-growth-soft text-growth`}><SealCheck /></span>
            <button onClick={() => onOpen(f.next.id)} className="min-h-11 min-w-[12rem] flex-1 text-left">
              <span className="body-5 block font-semibold">{one(f.left, 'place is', 'places are')} free in {f.levelName}</span>
              <span className="caption-5 block text-ink-soft">{f.next.name} is first in line{f.waiting > 1 ? ` of ${f.waiting}` : ''}</span>
            </button>
            <Button className="!h-11" loading={busy === f.next.id} disabled={!!busy} onClick={() => offer(f)}>Offer it to {f.next.firstName}</Button>
          </li>
        ))}
        {desk.newToReview > 0 && (
          <li><button className={link} onClick={onReview}><span className={`${icon} bg-sky-soft text-brand`}><Tray /></span><span className="min-w-0 flex-1"><span className="body-5 block font-semibold">{one(desk.newToReview, 'new application', 'new applications')} to review</span>{waiting > 0 && <span className="caption-5 block text-warn">{one(waiting, 'family has', 'families have')} waited over a week</span>}</span><ChevronRight className="h-4 w-4 text-ink-faint" /></button></li>
        )}
        {desk.interviewsToday.map((i) => (
          <li key={i.id}><button className={link} onClick={() => onOpen(i.id)}><span className={`${icon} bg-amber-50 text-amber-700`}><CalendarCheck /></span><span className="min-w-0 flex-1"><span className="body-5 block font-semibold">Interview today: {i.name}</span><span className="caption-5 block text-ink-soft">{i.when}{i.place ? ` · ${i.place}` : ''}</span></span><ChevronRight className="h-4 w-4 text-ink-faint" /></button></li>
        ))}
        {offers.slice(0, 5).map((o) => (
          <li key={o.id}><button className={link} onClick={() => onOpen(o.id)}><span className={`${icon} bg-amber-50 text-amber-700`}><HourglassMedium /></span><span className="min-w-0 flex-1"><span className="body-5 block font-semibold">{o.ended ? `No reply from ${o.name}` : `${o.name} has not replied yet`}</span><span className="caption-5 block text-ink-soft">{o.levelName} · {o.ended ? `the offer ended ${fmtDate(o.replyBy)}, so the place is free` : `reply by ${fmtDate(o.replyBy)}`}</span></span><ChevronRight className="h-4 w-4 text-ink-faint" /></button></li>
        ))}
        {offers.length > 5 && <li className="caption-5 px-5 py-3 text-ink-soft">And {offers.length - 5} more offers waiting for a reply.</li>}
      </ul>
    </Card>
  );
}
