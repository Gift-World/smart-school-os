import { useState } from 'react';
import { clsx } from 'clsx';
import { CalendarBlank } from '@phosphor-icons/react';
import { Alert, Button, Modal } from '../ui';
import { api } from '../../lib/api';
import { fmtDate, schoolToday } from '../../lib/format';
import type { PaperCard } from './types';

export function Due({ on }: { on: string }) {
  const today = schoolToday();
  const late = on < today;
  return (
    <span className={clsx('inline-flex items-center gap-1', late && 'font-semibold text-bad')}>
      <CalendarBlank className="h-3.5 w-3.5" /> {on === today ? 'Needed today' : `${late ? 'Was needed by' : 'Needed by'} ${fmtDate(on)}`}
    </span>
  );
}

export function RemovePaper({ paper, onClose, onDone }: { paper: PaperCard; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal open onClose={onClose} title="Delete this paper?">
      <div className="space-y-4">
        {err && <Alert tone="bad">{err}</Alert>}
        <p className="body-6 text-ink-soft">“{paper.title}” and everything in it will be gone. This cannot be undone.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Keep it</Button>
          <Button variant="danger" loading={busy} onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await api.del(`/papers/${paper.id}`);
              onDone();
            } catch (e) {
              setErr((e as Error).message);
              setBusy(false);
            }
          }}>Delete</Button>
        </div>
      </div>
    </Modal>
  );
}
