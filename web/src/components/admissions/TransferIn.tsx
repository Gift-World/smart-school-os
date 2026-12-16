import { useState, type FormEvent } from 'react';
import { Alert, Button, Field, Input, Modal, Select, useToast } from '../ui';
import { api, fieldError } from '../../lib/api';
import { useTerms } from '../../lib/terms';

/** The new school types the code the old school gave, and gets a filled-in application. */
export function TransferInModal({ levels, onClose, onDone }: { levels: { id: string; name: string }[]; onClose: () => void; onDone: (id: string) => void }) {
  const t = useTerms();
  const toast = useToast();
  const [code, setCode] = useState('');
  const [levelId, setLevelId] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ id: string; learner: string; from: string }>('/admissions/transfers/claim', { code, levelId });
      toast(`${r.learner} received from ${r.from}`);
      onClose();
      onDone(r.id);
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Enter a transfer code">
      <form onSubmit={submit} noValidate className="space-y-4">
        <p className="body-6 text-ink-soft">The {t.learner}’s old school gives you this code. Their details, results and attendance fill in by themselves.</p>
        {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
        <Field label="Transfer code"><Input autoFocus className="min-h-12 text-center font-mono text-lg uppercase tracking-widest" placeholder="XXXXX-XXXXX" autoComplete="off" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} error={fieldError(err, 'code')} /></Field>
        <Field label={`${t.Level} they are joining`}>
          <Select className="min-h-11" value={levelId} onChange={(e) => setLevelId(e.target.value)} error={fieldError(err, 'levelId')}>
            <option value="">Choose</option>
            {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={code.replace(/[^a-z0-9]/gi, '').length < 10 || !levelId}>Get the details</Button></div>
      </form>
    </Modal>
  );
}
