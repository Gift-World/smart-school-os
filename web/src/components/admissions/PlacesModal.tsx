import { useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, EmptyState, ErrorState, Input, Modal, Skeleton, useToast } from '../ui';
import { useApi } from '../../lib/hooks';
import { api } from '../../lib/api';
import { useTerms } from '../../lib/terms';

interface Level { levelId: string; name: string; places: number | null; taken: number; waiting: number; left: number | null; open: boolean; hint: { seats: number; movingUp: number; from: string | null; free: number } | null }

/** One small table: how many places each grade has this intake. Empty means no limit. */
export function PlacesModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const t = useTerms();
  const toast = useToast();
  const { data, error, reload } = useApi<{ intakeYear: number; levels: Level[] }>('/admissions/places');
  const [vals, setVals] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setVals(Object.fromEntries(data.levels.map((l) => [l.levelId, l.places == null ? '' : String(l.places)])));
  }, [data]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!data) return;
    if (Object.values(vals).some((v) => v.trim() && !/^\d{1,4}$/.test(v.trim()))) return setErr('Use whole numbers, or leave the box empty for no limit.');
    setBusy(true);
    setErr(null);
    try {
      await api.put('/admissions/places', { intakeYear: data.intakeYear, places: data.levels.map((l) => ({ levelId: l.levelId, places: vals[l.levelId]?.trim() ? Number(vals[l.levelId]) : null })) });
      toast('Places saved');
      onSaved();
      onClose();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={data ? `Places for ${data.intakeYear}` : 'Places'} wide>
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Skeleton className="h-64" /> : !data.levels.length ? <EmptyState title={`No ${t.level}s yet`} description="Add them in school settings first." /> : (
        <form onSubmit={save} noValidate className="space-y-4">
          <p className="body-6 text-ink-soft">Leave a box empty for no limit. When a {t.level} is full, new families join the waiting list.</p>
          {err && <Alert tone="bad">{err}</Alert>}
          <ul className="divide-y divide-surface-line rounded-2xl border border-surface-line">
            {data.levels.map((l) => (
              <li key={l.levelId} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="body-5 font-semibold">{l.name}</p>
                  <p className="caption-5 text-ink-soft">{l.taken} taken{l.waiting ? ` · ${l.waiting} waiting` : ''}{l.left != null ? ` · ${l.left > 0 ? `${l.left} left` : 'full'}` : ''}</p>
                  {l.hint && (
                    <button type="button" className="caption-4 min-h-8 text-left text-brand hover:underline" onClick={() => setVals({ ...vals, [l.levelId]: String(l.hint!.free) })}>
                      Use {l.hint.free}: {l.hint.seats} seats{l.hint.movingUp ? `, ${l.hint.movingUp} moving up${l.hint.from ? ` from ${l.hint.from}` : ''}` : ''}
                    </button>
                  )}
                </div>
                <Input aria-label={`Places in ${l.name}`} inputMode="numeric" className="!w-24 min-h-11 text-center" placeholder="No limit" value={vals[l.levelId] ?? ''} onChange={(e) => setVals({ ...vals, [l.levelId]: e.target.value })} />
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Save places</Button></div>
        </form>
      )}
    </Modal>
  );
}
