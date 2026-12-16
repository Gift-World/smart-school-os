import { say } from '../../lib/say';
import { useState } from 'react';
import { ArrowsLeftRight } from '@phosphor-icons/react';
import { Alert, Button, Checkbox, CopyField, ErrorState, Field, Input, Modal, Select, Skeleton, useToast } from '../ui';
import { useApi } from '../../lib/hooks';
import { api } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useTerms } from '../../lib/terms';

interface Pack {
  id: string; status: 'awaiting_consent' | 'consented' | 'ready' | 'expired' | 'received' | 'refused'; includeHealth: boolean; consentMethod: string | null; consentBy: string | null;
  consentedAt: string | null; expiresAt: string | null; receivedBy: string | null; receivedAt: string | null;
}
interface Data { available: boolean; learnerStatus: string; pack: Pack | null; parentsWithAccount: ({ name: string } | string)[] }
interface Query { data: Data | null; error: Error | null; loading: boolean; reload: () => void }

/** The old school's side of a move: start, the parent agrees, give the code, see who received the learner. */
export function TransferOutButton({ studentId, firstName, onChanged }: { studentId: string; firstName: string; onChanged: () => void }) {
  const q = useApi<Data>(`/students/${studentId}/transfer`);
  const [open, setOpen] = useState(false);
  if (!q.data?.available || !(q.data.learnerStatus === 'active' || q.data.pack?.status === 'received')) return null;
  return (
    <>
      <Button variant="secondary" onClick={() => { q.reload(); setOpen(true); }}><ArrowsLeftRight className="h-4 w-4" /> Move school</Button>
      {open && <TransferOut studentId={studentId} name={firstName} q={q} onClose={() => setOpen(false)} onChanged={onChanged} />}
    </>
  );
}

function TransferOut({ studentId, name, q, onClose, onChanged }: { studentId: string; name: string; q: Query; onClose: () => void; onChanged: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [f, setF] = useState({ method: 'signed_form', givenBy: '', includeHealth: false });
  const d = q.data;
  const p = d?.pack;
  const act = async (key: string, run: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    setErr(null);
    try {
      await run();
      if (done) toast(done);
      q.reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const stop = p && (
    <Button type="button" variant="ghost" loading={busy === 'stop'} disabled={!!busy} onClick={() => act('stop', async () => { await api.post(`/admissions/transfers/${p.id}/cancel`); setCode(null); }, 'Stopped. Nothing was shared')}>Stop the move</Button>
  );
  const parents = (d?.parentsWithAccount ?? []).map((x) => (typeof x === 'string' ? x : x.name));
  const day = (iso: string) => fmtDate(iso, { day: 'numeric', month: 'long' });

  return (
    <Modal open onClose={onClose} title={`Move ${name} to another school`}>
      {q.error ? <ErrorState error={q.error} onRetry={q.reload} /> : !d ? <Skeleton className="h-40" /> : (
        <div className="space-y-4">
          {err && <Alert tone="bad">{err}</Alert>}
          {!p || p.status === 'refused' ? (
            <>
              {p && <Alert tone="warn">The last move was stopped, or the {t.guardian} said no. Nothing was shared.</Alert>}
              <p className="body-6 text-ink-soft">For schools that also use Owlbrain. The new school gets {name}’s details, contacts, results and attendance. It never gets fees. Health notes go only if the {t.guardian} agrees.</p>
              <ol className="body-6 list-decimal space-y-1 pl-5 text-ink-soft"><li>The {t.guardian} agrees.</li><li>You give the new school a code.</li><li>You see when they have received {name}.</li></ol>
              <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy === 'start'} onClick={() => act('start', () => api.post(`/students/${studentId}/transfer`))}>Start</Button></div>
            </>
          ) : p.status === 'awaiting_consent' && parents.length ? (
            <>
              <Alert tone="brand" title={`Waiting for the ${t.guardian}`}>{parents.join(' or ')} can agree in the app, on the home page.</Alert>
              <div className="flex justify-end gap-2">{stop}<Button variant="secondary" onClick={q.reload} loading={q.loading}>Check again</Button></div>
            </>
          ) : p.status === 'awaiting_consent' ? (
            <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void act('consent', () => api.post(`/admissions/transfers/${p.id}/consent`, f), 'Consent recorded'); }}>
              <p className="body-6 text-ink-soft">No {t.guardian} of {name} uses the app yet, so write down how they agreed.</p>
              <Field label="Who agreed"><Input className="min-h-11" value={f.givenBy} onChange={(e) => setF({ ...f, givenBy: e.target.value })} placeholder="Full name" /></Field>
              <Field label="How"><Select className="min-h-11" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option value="signed_form">Signed form</option><option value="in_person">In person</option><option value="phone">By phone</option></Select></Field>
              <Checkbox checked={f.includeHealth} onChange={(v) => setF({ ...f, includeHealth: v })} label="They also agreed to share allergies and health notes" />
              <div className="flex justify-end gap-2">{stop}<Button type="submit" loading={busy === 'consent'} disabled={f.givenBy.trim().length < 3}>Save consent</Button></div>
            </form>
          ) : p.status === 'received' ? (
            <>
              <Alert tone="ok" title={`Received by ${p.receivedBy ?? 'the new school'}`}>{p.receivedAt && fmtDate(p.receivedAt, { day: 'numeric', month: 'long', year: 'numeric' })}</Alert>
              {d.learnerStatus === 'active' ? (
                <>
                  <p className="body-6 text-ink-soft">When {name}{say(' has left, mark it here. They come off your class lists and registers. Their records stay.')}</p>
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={onClose}>Not yet</Button>
                    <Button loading={busy === 'out'} onClick={() => act('out', async () => { await api.post(`/students/${studentId}/transferred-out`); onChanged(); }, `${name} is marked as transferred`)}>Mark as transferred</Button>
                  </div>
                </>
              ) : <p className="body-6 text-ink-soft">{name} is marked as transferred.</p>}
            </>
          ) : (
            <>
              <Alert tone="ok">{p.consentBy ?? `The ${t.guardian}`} agreed{p.consentedAt ? ` on ${day(p.consentedAt)}` : ''}. Health notes are {p.includeHealth ? 'included' : 'not included'}.</Alert>
              {code ? (
                <div className="space-y-2">
                  <p className="text-center font-mono text-2xl font-bold tracking-widest">{code.code}</p>
                  <CopyField value={code.code} />
                  <p className="body-6 text-ink-soft">Give this to the new school. It works once, until {day(code.expiresAt)}. It is shown only now.</p>
                </div>
              ) : p.status === 'ready' ? (
                <p className="body-6 text-ink-soft">A code was made{p.expiresAt ? ` and works until ${day(p.expiresAt)}` : ''}. If it was lost, make a new one. The old one then stops working.</p>
              ) : p.status === 'expired' ? (
                <Alert tone="warn">The last code was not used in time. Make a new one.</Alert>
              ) : (
                <p className="body-6 text-ink-soft">Now make the code for the new school.</p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                {stop}
                {code ? <Button onClick={onClose}>Done</Button> : <Button loading={busy === 'code'} disabled={!!busy} onClick={() => act('code', async () => setCode(await api.post(`/admissions/transfers/${p.id}/code`)))}>{p.status === 'consented' ? 'Make the code' : 'Make a new code'}</Button>}
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
