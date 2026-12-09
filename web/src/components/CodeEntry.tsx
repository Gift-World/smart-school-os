import { useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { Alert, Button } from './ui';
import { useT } from '../lib/i18n';

/** What the server returns when it sends a code (sign-up, invitation or new device). */
export interface CodeSent {
  codeId?: string;
  challenge?: string;
  sentTo: string;
  devCode?: string;
  devNote?: string;
}

/**
 * Six boxes for a one-time code: auto-advance, backspace, paste of the whole code, numeric
 * keyboard on phones, and "Resend" with a countdown. Calls onComplete with the 6 digits.
 */
export function CodeEntry({
  sent,
  onComplete,
  onResend,
  busy,
  error,
  submitLabel,
  children,
}: {
  sent: CodeSent;
  onComplete: (code: string) => void;
  onResend?: () => Promise<void>;
  busy?: boolean;
  error?: string | null;
  submitLabel?: string;
  children?: React.ReactNode;
}) {
  const [digits, setDigits] = useState<string[]>(Array(6).fill(''));
  const [wait, setWait] = useState(30);
  const [resending, setResending] = useState(false);
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const t = useT();

  useEffect(() => {
    refs.current[0]?.focus();
  }, [sent.codeId, sent.challenge]);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const code = digits.join('');
  const setAt = (i: number, v: string) => {
    const clean = v.replace(/\D/g, '');
    if (clean.length > 1) {
      // Pasted (or autofilled) the whole code.
      const next = clean.slice(0, 6).split('');
      setDigits([...next, ...Array(6 - next.length).fill('')]);
      refs.current[Math.min(next.length, 5)]?.focus();
      if (next.length === 6) onComplete(next.join(''));
      return;
    }
    const next = [...digits];
    next[i] = clean;
    setDigits(next);
    if (clean && i < 5) refs.current[i + 1]?.focus();
    if (clean && i === 5 && next.every(Boolean)) onComplete(next.join(''));
  };

  return (
    <div className="space-y-4">
      <p className="body-6 text-ink-soft">
        {t('code.sentA')} <span className="break-all font-semibold text-ink">{sent.sentTo}</span>. {t('code.sentB')}
      </p>
      {sent.devCode && (
        <Alert tone="brand" title={t('code.testMode')}>
          {sent.devNote ?? t('code.notConnected')} {t('code.yourCode')} <span className="font-mono text-base font-bold tracking-widest">{sent.devCode}</span>
        </Alert>
      )}
      <div className="flex justify-between gap-2" role="group" aria-label={t('code.group')}>
        {digits.map((d, i) => (
          <input
            key={i}
            ref={(el) => (refs.current[i] = el)}
            value={d}
            inputMode="numeric"
            autoComplete={i === 0 ? 'one-time-code' : 'off'}
            maxLength={6}
            aria-label={t('code.digit', { n: i + 1 })}
            onChange={(e) => setAt(i, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && !digits[i] && i > 0) refs.current[i - 1]?.focus();
              if (e.key === 'ArrowLeft' && i > 0) refs.current[i - 1]?.focus();
              if (e.key === 'ArrowRight' && i < 5) refs.current[i + 1]?.focus();
            }}
            className={clsx(
              'h-14 w-full min-w-0 rounded-xl border bg-white text-center text-2xl font-semibold tabular-nums shadow-sm outline-none transition focus:border-brand focus:ring-4 focus:ring-brand/15',
              error ? 'border-bad' : 'border-surface-line',
            )}
          />
        ))}
      </div>
      {error && <p className="caption-4 text-bad">{error}</p>}
      {children}
      <Button size="lg" className="w-full" disabled={code.length !== 6} loading={busy} onClick={() => onComplete(code)}>
        {submitLabel ?? t('common.continue')}
      </Button>
      {onResend && (
        <p className="text-center text-sm text-ink-soft">
          {t('code.didntGet')}{' '}
          {wait > 0 ? (
            <span>{t('code.resendIn', { n: wait })}</span>
          ) : (
            <button
              className="font-semibold text-brand hover:underline disabled:opacity-60"
              disabled={resending}
              onClick={async () => {
                setResending(true);
                try {
                  await onResend();
                  setDigits(Array(6).fill(''));
                  setWait(30);
                } finally {
                  setResending(false);
                }
              }}
            >
              {t('code.resend')}
            </button>
          )}
        </p>
      )}
    </div>
  );
}
