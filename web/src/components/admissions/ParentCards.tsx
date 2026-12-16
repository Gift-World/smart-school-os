import { useState } from 'react';
import { clsx } from 'clsx';
import { Alert, Button, Checkbox, useToast } from '../ui';
import { useApi } from '../../lib/hooks';
import { api } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useT, type Key } from '../../lib/i18n';

interface Returning { studentId: string; firstName: string; forYear: number; replyBy: string; answer: 'yes' | 'no' | 'unsure' | null }
interface Move { id: string; studentId: string; firstName: string; state: 'ask' | 'agreed'; includeHealth: boolean }

/** Questions from the school that need one tap: is your child coming back, and may we pass on the records. */
export function ParentAdmissionCards() {
  const back = useApi<Returning[]>('/portal/returning');
  const moves = useApi<Move[]>('/portal/transfers');
  return (
    <>
      {moves.data?.map((m) => <MoveCard key={m.id} m={m} onDone={moves.reload} />)}
      {back.data?.map((r) => <ReturningCard key={r.studentId} r={r} />)}
    </>
  );
}

function ReturningCard({ r }: { r: Returning }) {
  const t = useT();
  const toast = useToast();
  const [answer, setAnswer] = useState(r.answer);
  const [busy, setBusy] = useState(false);
  const question = t('ret.ask', { name: r.firstName, year: r.forYear });
  const save = async (a: NonNullable<Returning['answer']>) => {
    const before = answer;
    setAnswer(a);
    setBusy(true);
    try {
      await api.put(`/portal/returning/${r.studentId}`, { answer: a });
      toast(t('ret.saved'));
    } catch (e) {
      setAnswer(before);
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card p-5">
      <h2 className="title-2 font-semibold">{question}</h2>
      <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label={question}>
        {(['yes', 'no', 'unsure'] as const).map((a) => (
          <button key={a} disabled={busy} aria-pressed={answer === a} onClick={() => save(a)} className={clsx('min-h-12 rounded-xl border px-2 text-sm font-semibold leading-tight transition duration-300 ease-out', answer === a ? 'border-transparent bg-brand text-white' : 'border-surface-line bg-white text-ink hover:bg-surface-sunken')}>
            {t(`ret.${a}` as Key)}
          </button>
        ))}
      </div>
      <p className="caption-5 mt-2 text-ink-soft">{t(answer ? 'ret.change' : 'ret.by', { date: fmtDate(r.replyBy, { day: 'numeric', month: 'long' }) })}</p>
    </section>
  );
}

function MoveCard({ m, onDone }: { m: Move; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const [health, setHealth] = useState(false);
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const send = async (agree: boolean) => {
    setBusy(agree ? 'yes' : 'no');
    setErr(null);
    try {
      await api.post(`/portal/transfers/${m.id}/answer`, { agree, includeHealth: agree && health });
      toast(t(agree ? 'move.agreed' : 'move.stopped'));
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  if (m.state === 'agreed')
    return (
      <section className="card flex flex-wrap items-center gap-3 p-5">
        <div className="min-w-[12rem] flex-1">
          <h2 className="title-3 font-semibold">{t('move.waiting', { name: m.firstName })}</h2>
          {err && <p className="caption-4 mt-1 text-bad">{err}</p>}
        </div>
        <Button variant="secondary" className="!h-11" loading={busy === 'no'} onClick={() => send(false)}>{t('move.stop')}</Button>
      </section>
    );
  return (
    <section className="card space-y-3 p-5">
      <h2 className="title-2 font-semibold">{t('move.title', { name: m.firstName })}</h2>
      <p className="body-6 text-ink-soft">{t('move.body', { name: m.firstName })}</p>
      {err && <Alert tone="bad">{err}</Alert>}
      <Checkbox checked={health} onChange={setHealth} label={t('move.health')} />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" size="lg" loading={busy === 'no'} disabled={!!busy} onClick={() => send(false)}>{t('move.no')}</Button>
        <Button size="lg" loading={busy === 'yes'} disabled={!!busy} onClick={() => send(true)}>{t('move.yes')}</Button>
      </div>
    </section>
  );
}
