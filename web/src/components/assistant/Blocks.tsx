import { clsx } from 'clsx';
import { useT } from '../../lib/i18n';
import type { ChatBlock, ChatTone } from './types';

/**
 * Rich answer cards in the chat: stats, tables and lists. Built for the narrow chat panel:
 * stats are a 2-column grid, tables become stacked rows on phones, nothing scrolls sideways.
 */
const valueTone: Record<ChatTone, string> = { good: 'text-ok', warn: 'text-warn', bad: 'text-bad', neutral: 'text-ink' };
const dotTone: Record<ChatTone, string> = { good: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', neutral: 'bg-ink-faint/50' };

function Title({ children }: { children?: string }) {
  return children ? <p className="caption-5 mb-1.5 font-semibold uppercase tracking-wide text-ink-faint">{children}</p> : null;
}

function More({ n }: { n?: number }) {
  const t = useT();
  return n ? <p className="caption-5 mt-1.5 text-ink-faint">{t('assistant.more', { n })}</p> : null;
}

export function ChatBlocks({ blocks }: { blocks: ChatBlock[] }) {
  return (
    <div className="mt-2 space-y-2">
      {blocks.map((b, i) => (
        <div key={i} className="min-w-0 rounded-2xl border border-surface-line bg-white p-3">
          <Title>{b.title}</Title>
          {b.type === 'stats' && (
            <dl className="grid grid-cols-2 gap-2">
              {b.items.map((s, j) => (
                <div key={j} className="min-w-0 rounded-xl bg-surface-sunken px-2.5 py-2">
                  <dt className="caption-5 truncate text-ink-soft">{s.label}</dt>
                  <dd className={clsx('money mt-0.5 break-words text-base font-semibold leading-tight tracking-tight', valueTone[s.tone ?? 'neutral'])}>{s.value}</dd>
                  {s.hint && <dd className="caption-5 mt-0.5 break-words text-ink-faint">{s.hint}</dd>}
                </div>
              ))}
            </dl>
          )}
          {b.type === 'list' && (
            <ul className="divide-y divide-surface-line">
              {b.items.map((it, j) => (
                <li key={j} className="flex min-w-0 items-start gap-2 py-1.5 first:pt-0 last:pb-0">
                  <span className={clsx('mt-1.5 h-2 w-2 shrink-0 rounded-full', dotTone[it.tone ?? 'neutral'])} aria-hidden />
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium text-ink">{it.primary}</p>
                    {it.secondary && <p className="caption-5 break-words text-ink-soft">{it.secondary}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {b.type === 'table' && (
            <>
              {/* Phones: one stacked row per record (first column as the heading). */}
              <ul className="divide-y divide-surface-line sm:hidden">
                {b.rows.map((r, j) => (
                  <li key={j} className="min-w-0 py-1.5 first:pt-0 last:pb-0">
                    <p className="break-words text-sm font-medium text-ink">{r[0]}</p>
                    {b.columns.length > 1 && (
                      <p className="caption-5 flex flex-wrap gap-x-3 text-ink-soft">
                        {b.columns.slice(1).map((c, k) =>
                          r[k + 1] === '' || r[k + 1] == null ? null : (
                            <span key={k} className="min-w-0 break-words">
                              {c}: <span className="font-semibold text-ink">{r[k + 1]}</span>
                            </span>
                          ),
                        )}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
              {/* Wider screens: a compact table that fits the panel. */}
              <table className="hidden w-full table-fixed text-left text-sm sm:table">
                <thead>
                  <tr className="caption-5 text-ink-faint">
                    {b.columns.map((c, k) => (
                      <th key={k} scope="col" className={clsx('pb-1 font-semibold', k === 0 ? 'w-[40%]' : 'pl-2', k > 0 && 'text-right')}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-line">
                  {b.rows.map((r, j) => (
                    <tr key={j}>
                      {b.columns.map((_, k) => (
                        <td key={k} className={clsx('break-words py-1.5 align-top', k === 0 ? 'font-medium text-ink' : 'money pl-2 text-right text-ink-soft')}>
                          {r[k]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <More n={b.more} />
            </>
          )}
        </div>
      ))}
    </div>
  );
}
