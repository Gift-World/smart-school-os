import { useState } from 'react';
import { clsx } from 'clsx';
import { api, ApiError } from '../../lib/api';
import { Button } from '../ui';
import { CheckCircle2, AlertTriangle, ShieldCheck } from '../icons';
import type { Proposal, ProposalState } from './types';

/**
 * Shows exactly what will happen. Only Confirm calls the normal Owlbrain endpoint, with the
 * user's own session, so the page's own permission checks and audit apply.
 */
export function ProposalCard({ p, state, onState }: { p: Proposal; state?: ProposalState; onState: (s: ProposalState) => void }) {
  const status = state?.status ?? 'pending';
  const [values, setValues] = useState<Record<string, unknown>>(state?.body ?? p.request.body);

  const confirm = async () => {
    onState({ status: 'working', body: values });
    // Optional editable fields left empty are not sent.
    const body: Record<string, unknown> = { ...values };
    for (const f of p.editable ?? []) if (body[f.field] === '') delete body[f.field];
    try {
      const call = p.request.method === 'PUT' ? api.put : p.request.method === 'PATCH' ? api.patch : api.post;
      await call(p.request.path, body);
      onState({ status: 'done', message: p.successText, body: values });
    } catch (e) {
      onState({ status: 'error', message: e instanceof ApiError ? e.message : 'That did not work. Please try again.', body: values });
    }
  };

  const done = status === 'done';
  const closed = done || status === 'cancelled';
  return (
    <div className={clsx('mt-2 rounded-2xl border bg-white p-3.5 shadow-card', p.tone === 'danger' && !closed ? 'border-bad/30' : 'border-surface-line')}>
      <div className="flex items-start gap-2">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">{p.title}</p>
          <p className="caption-5 mt-0.5 text-ink-soft">{p.summary}</p>
        </div>
      </div>
      {p.details.length > 0 && (
        <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {p.details.map((d) => (
            <div key={d.label} className="contents">
              <dt className="text-ink-faint">{d.label}</dt>
              <dd className="min-w-0 break-words font-medium text-ink">{d.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {p.editable?.length && !closed ? (
        <div className="mt-3 space-y-2">
          {p.editable.map((f) => {
            const v = String(values[f.field] ?? '');
            const cls = 'w-full rounded-xl border border-surface-line bg-surface-sunken px-3 py-2 text-sm text-ink outline-none transition duration-300 ease-out focus:border-brand focus:bg-white focus:ring-4 focus:ring-brand/10';
            return (
              <label key={f.field} className="block">
                <span className="caption-5 mb-1 block text-ink-faint">{f.label}</span>
                {f.multiline ? (
                  <textarea value={v} maxLength={f.max} rows={Math.min(8, Math.max(3, v.split('\n').length + 1))} onChange={(e) => setValues((o) => ({ ...o, [f.field]: e.target.value }))} className={cls} disabled={status === 'working'} />
                ) : (
                  <input value={v} maxLength={f.max} onChange={(e) => setValues((o) => ({ ...o, [f.field]: e.target.value }))} className={cls} disabled={status === 'working'} />
                )}
              </label>
            );
          })}
        </div>
      ) : p.preview ? (
        <p className="mt-2.5 whitespace-pre-wrap rounded-xl bg-surface-sunken p-2.5 text-xs text-ink-soft">{p.preview}</p>
      ) : null}
      {p.preview && p.editable?.length && !p.editable.some((f) => f.field === 'body') && !closed && (
        <p className="mt-2.5 whitespace-pre-wrap rounded-xl bg-surface-sunken p-2.5 text-xs text-ink-soft">{p.preview}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {done ? (
          <span className="flex items-center gap-1.5 text-xs font-semibold text-growth">
            <CheckCircle2 className="h-4 w-4" /> {state?.message}
          </span>
        ) : status === 'cancelled' ? (
          <span className="text-xs text-ink-faint">Cancelled. Nothing was changed.</span>
        ) : (
          <>
            <Button size="sm" variant={p.tone === 'danger' ? 'danger' : 'primary'} loading={status === 'working'} onClick={confirm}>
              {p.confirmLabel}
            </Button>
            <Button size="sm" variant="ghost" disabled={status === 'working'} onClick={() => onState({ status: 'cancelled' })}>
              Cancel
            </Button>
          </>
        )}
      </div>
      {status === 'error' && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-bad">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {state?.message}
        </p>
      )}
    </div>
  );
}
