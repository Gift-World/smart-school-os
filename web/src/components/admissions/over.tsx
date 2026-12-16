import { useEffect, useRef, useState } from 'react';
import { Alert, Button } from '../ui';
import { fieldError } from '../../lib/api';

/**
 * A full grade answers 409 with `overPlaces`. `attempt` runs the save; when the grade is full, `notice`
 * shows the reason with a "go over" button that runs the same save again, on purpose this time.
 */
export function useOverPlaces() {
  const [ask, setAsk] = useState<{ message: string; again: () => Promise<void> } | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ask) box.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [ask]);

  const attempt = async (run: (over: boolean) => Promise<void>) => {
    setAsk(null);
    try {
      await run(false);
    } catch (e) {
      if (!fieldError(e, 'overPlaces')) throw e;
      setAsk({ message: (e as Error).message, again: () => run(true) });
    }
  };
  const [failed, setFailed] = useState<string | null>(null);
  const notice = ask && (
    <div ref={box}>
      <Alert tone="warn" title="This grade is full">
        <p>{ask.message}</p>
        {failed && <p className="mt-1 font-semibold">{failed}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            className="!h-11"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              setFailed(null);
              try {
                await ask.again();
                setAsk(null);
              } catch (e) {
                setFailed((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Go over the limit
          </Button>
          <Button type="button" size="sm" className="!h-11" variant="secondary" onClick={() => setAsk(null)}>Cancel</Button>
        </div>
      </Alert>
    </div>
  );
  return { attempt, notice };
}
