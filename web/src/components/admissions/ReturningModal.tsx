import { say } from '../../lib/say';
import { useEffect, useState, type FormEvent } from 'react';
import { clsx } from 'clsx';
import { PaperPlaneTilt } from '@phosphor-icons/react';
import { ArrowLeft, CheckCircle2, ChevronRight, Phone } from '../icons';
import { Alert, Button, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, useToast } from '../ui';
import { useApi } from '../../lib/hooks';
import { api, fieldError } from '../../lib/api';
import { fmtDate, schoolToday } from '../../lib/format';
import { useTerms } from '../../lib/terms';

interface Counts { learners: number; yes: number; no: number; unsure: number; waiting: number }
interface Round { id: string; forYear: number; replyBy: string; open: boolean; closed: boolean; levelIds: string[]; remindedAt: string | null; totals: Counts; classes: (Counts & { id: string; name: string })[]; canRemind: boolean }
interface Data { available: boolean; levels: { id: string; name: string; learners: number }[]; round: Round | null }
type Answer = 'yes' | 'no' | 'unsure';

/** "We are returning": ask every current family once, then watch the answers come in. */
export function ReturningModal({ onClose }: { onClose: () => void }) {
  const { data, error, reload } = useApi<Data>('/admissions/returning', { live: true });
  const [view, setView] = useState<'counts' | 'setup' | 'remind' | { id: string; name: string }>('counts');
  const r = data?.round;
  const back = () => {
    setView('counts');
    reload();
  };
  return (
    <Modal open onClose={onClose} title={r ? `Who is returning in ${r.forYear}?` : 'Who is returning next year?'} wide>
      {error ? <ErrorState error={error} onRetry={reload} />
        : !data ? <Skeleton className="h-64" />
        : !r || view === 'setup' ? <Setup data={data} onDone={back} onCancel={r ? back : onClose} />
        : view === 'remind' ? <Remind round={r} onBack={back} />
        : typeof view === 'object' ? <ClassAnswers round={r} cls={view} onBack={back} />
        : <Overview round={r} onClass={setView} onSetup={() => setView('setup')} onRemind={() => setView('remind')} onChanged={reload} />}
    </Modal>
  );
}

const Back = ({ onClick }: { onClick: () => void }) => <button type="button" onClick={onClick} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back</button>;

function Setup({ data, onDone, onCancel }: { data: Data; onDone: () => void; onCancel: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const now = Number(schoolToday().slice(0, 4));
  const r = data.round;
  const withLearners = data.levels.filter((l) => l.learners > 0);
  const [year, setYear] = useState(r && !r.closed ? r.forYear : now + 1);
  const [ids, setIds] = useState<string[]>(r?.levelIds ?? withLearners.map((l) => l.id));
  const [replyBy, setReplyBy] = useState(r?.open ? r.replyBy : new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10));
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post('/admissions/returning', { forYear: year, levelIds: ids, replyBy });
      toast(say('Parents can now answer in the app'));
      onDone();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  if (!withLearners.length) return <EmptyState title={say`No ${t.learners} in classes yet`} description={say`Place ${t.learners} in classes first, then ask their families.`} />;
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <p className="body-6 text-ink-soft">Each {t.guardian} sees one question per child in the app: is your child coming back? No SMS is sent.</p>
      {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="For the year"><Select className="min-h-11" value={year} onChange={(e) => setYear(Number(e.target.value))}>{[now, now + 1, now + 2].map((y) => <option key={y} value={y}>{y}</option>)}</Select></Field>
        <Field label="Answer by" error={fieldError(err, 'replyBy')}><Input type="date" className="min-h-11" min={schoolToday()} value={replyBy} onChange={(e) => setReplyBy(e.target.value)} /></Field>
      </div>
      <div>
        <span className="label">Ask families in</span>
        <div className="flex flex-wrap gap-2">
          {withLearners.map((l) => {
            const on = ids.includes(l.id);
            return (
              <button type="button" key={l.id} aria-pressed={on} onClick={() => setIds(on ? ids.filter((x) => x !== l.id) : [...ids, l.id])} className={clsx('min-h-11 rounded-full px-4 text-sm font-semibold transition duration-300 ease-out', on ? 'bg-brand text-white' : 'bg-navy/5 text-ink-soft hover:bg-navy/10')}>
                {on && <CheckCircle2 weight="fill" className="mr-1 inline h-4 w-4 align-[-3px]" />}{l.name}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={busy} disabled={!ids.length || !replyBy}>{r?.open && r.forYear === year ? 'Save' : 'Ask families'}</Button></div>
    </form>
  );
}

function Overview({ round: r, onClass, onSetup, onRemind, onChanged }: { round: Round; onClass: (c: { id: string; name: string }) => void; onSetup: () => void; onRemind: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const close = async () => {
    setBusy(true);
    try {
      await api.post(`/admissions/returning/${r.id}/close`);
      toast(say('Closed. Parents can no longer answer'));
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const big: [string, number, string][] = [['Yes', r.totals.yes, 'text-growth'], ['No', r.totals.no, 'text-bad'], ['Not sure', r.totals.unsure, 'text-warn'], ['No answer', r.totals.waiting, 'text-ink']];
  return (
    <div className="space-y-4">
      <p className="body-6 text-ink-soft">{r.open ? `Families can answer until ${fmtDate(r.replyBy, { weekday: 'long', day: 'numeric', month: 'long' })}.` : r.closed ? 'This round is closed.' : `The last day to answer was ${fmtDate(r.replyBy)}.`}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {big.map(([l, n, c]) => <div key={l} className="rounded-2xl bg-surface-sunken p-3 text-center"><p className={clsx('text-2xl font-semibold tabular-nums', c)}>{n}</p><p className="caption-5 text-ink-soft">{l}</p></div>)}
      </div>
      <ul className="divide-y divide-surface-line rounded-2xl border border-surface-line">
        {r.classes.map((c) => (
          <li key={c.id}>
            <button onClick={() => onClass(c)} className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left transition duration-300 ease-out hover:bg-surface-sunken">
              <span className="min-w-0 flex-1">
                <span className="body-5 block font-semibold">{c.name}</span>
                <span className="caption-5 block text-ink-soft">{c.yes} yes · {c.no} no · {c.unsure} not sure</span>
              </span>
              <span className={clsx('caption-4 shrink-0', c.waiting ? 'text-warn' : 'text-growth')}>{c.waiting ? `${c.waiting} to answer` : 'All answered'}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint" />
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap justify-end gap-2">
        {r.open && <Button variant="ghost" loading={busy} onClick={close}>Close now</Button>}
        <Button variant="secondary" onClick={onSetup}>{r.open ? 'Change' : 'Ask again'}</Button>
        {r.canRemind && r.totals.waiting > 0 && <Button onClick={onRemind}><PaperPlaneTilt className="h-4 w-4" /> Remind</Button>}
      </div>
    </div>
  );
}

const ANSWER: [Answer, string][] = [['yes', 'Yes'], ['no', 'No'], ['unsure', 'Not sure']];

function ClassAnswers({ round, cls, onBack }: { round: Round; cls: { id: string; name: string }; onBack: () => void }) {
  const toast = useToast();
  const { data, error, reload, setData } = useApi<{ id: string; name: string; answer: Answer | null; byStaff: boolean | null; guardianName: string | null; guardianPhone: string | null }[]>(`/admissions/returning/${round.id}/classes/${cls.id}`);
  const put = (id: string, answer: Answer | null) => setData((list) => list && list.map((x) => (x.id === id ? { ...x, answer } : x)));
  const save = async (id: string, answer: Answer) => {
    const before = data?.find((x) => x.id === id)?.answer ?? null;
    put(id, answer);
    try {
      await api.put(`/admissions/returning/${round.id}/answers/${id}`, { answer });
    } catch (e) {
      put(id, before);
      toast((e as Error).message, 'bad');
    }
  };
  return (
    <div>
      <Back onClick={onBack} />
      <h3 className="title-2 font-semibold">{cls.name}</h3>
      <p className="body-6 mb-3 text-ink-soft">If a family answers by phone, tap their answer here.</p>
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Skeleton className="h-48" /> : !data.length ? <EmptyState title={say('Nobody in this class')} /> : (
        <ul className="divide-y divide-surface-line rounded-2xl border border-surface-line">
          {data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div className="min-w-[10rem] flex-1">
                <p className="body-5 font-semibold">{s.name}</p>
                {s.guardianPhone ? <a href={`tel:${s.guardianPhone}`} className="caption-5 inline-flex items-center gap-1 text-ink-soft hover:text-ink"><Phone className="h-3.5 w-3.5" /> {s.guardianName}</a> : <p className="caption-5 text-ink-faint">{say('No parent phone on file')}</p>}
              </div>
              <div className="flex rounded-xl bg-navy/5 p-1" role="group" aria-label={`Answer for ${s.name}`}>
                {ANSWER.map(([k, l]) => <button key={k} disabled={round.closed} aria-pressed={s.answer === k} onClick={() => save(s.id, k)} className={clsx('h-11 rounded-lg px-3 text-xs font-semibold transition duration-300 ease-out', s.answer === k ? 'bg-white text-ink shadow-sm' : 'text-ink-soft hover:text-ink')}>{l}</button>)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface Preview { people: number; learners: number; skipped: number; samples: { lang: string; to: string; body: string }[]; smsParts: number; recentlyReminded: boolean }

/** Shows the exact SMS and how many people get it. Nothing goes out before "Send". */
function Remind({ round, onBack }: { round: Round; onBack: () => void }) {
  const toast = useToast();
  const [p, setP] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let on = true;
    api.post<Preview>(`/admissions/returning/${round.id}/remind`, { send: false }).then((r) => on && setP(r), (e: Error) => on && setErr(e.message));
    return () => {
      on = false;
    };
  }, [round.id]);
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ sent: number }>(`/admissions/returning/${round.id}/remind`, { send: true });
      toast(`Reminder on its way to ${r.sent} ${r.sent === 1 ? 'person' : 'people'}`);
      onBack();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <Back onClick={onBack} />
      {err && <Alert tone="bad">{err}</Alert>}
      {!p && !err && <Skeleton className="h-40" />}
      {p && (
        <>
          <p className="body-4 font-semibold">{p.people ? `This SMS goes to ${p.people} ${p.people === 1 ? 'person' : 'people'}, for ${p.learners - p.skipped} of the ${p.learners} who have not answered.` : 'There is nobody to remind by SMS.'}</p>
          {p.samples.map((s) => (
            <div key={s.lang} className="rounded-2xl bg-surface-sunken p-4">
              <p className="caption-4 text-ink-soft">{s.lang === 'sw' ? 'In Kiswahili' : 'In English'}, for example to {s.to}</p>
              <p className="body-6 mt-1 whitespace-pre-line">{s.body}</p>
            </div>
          ))}
          <p className="caption-5 text-ink-soft">{p.people > 0 && `${p.smsParts} SMS in total. `}{p.skipped > 0 && `${p.skipped} cannot get SMS (no phone, or they did not agree). Call them instead.`}</p>
          {p.recentlyReminded && <Alert tone="warn">A reminder went out less than a day ago. Please wait until tomorrow.</Alert>}
        </>
      )}
      <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onBack}>Cancel</Button><Button loading={busy} disabled={!p?.people || p.recentlyReminded} onClick={send}><PaperPlaneTilt className="h-4 w-4" /> Send{p?.people ? ` to ${p.people}` : ''}</Button></div>
    </div>
  );
}
