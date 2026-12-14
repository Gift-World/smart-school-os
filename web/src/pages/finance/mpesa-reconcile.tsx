import { useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { UploadSimple } from '@phosphor-icons/react';
import { parseTable } from '../../components/BulkImport';
import { xlsxToTsv } from '../../lib/xlsx';
import { api } from '../../lib/api';
import { fmtDate, fmtMoney } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { Alert, Badge, Button, Modal, useToast } from '../../components/ui';

/**
 * Daily M-Pesa check: the statement downloaded from the M-Pesa org portal (Excel or CSV) is compared
 * with Owlbrain receipt code by receipt code. Missing lines can be recorded with the same matching.
 */

export type StatementRow = { receipt: string; time: string; amount: number; account: string; payer: string; status: string };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
const COLS: Record<keyof StatementRow | 'withdrawn', string[]> = {
  receipt: ['receiptno', 'receipt', 'receiptnumber', 'transactionid', 'transid', 'mpesareceipt', 'mpesareceiptno'],
  time: ['completiontime', 'transactiontime', 'transtime', 'initiationtime', 'date', 'datetime', 'time'],
  amount: ['paidin', 'amount', 'credit', 'transamount'],
  withdrawn: ['withdrawn', 'paidout', 'debit'],
  account: ['acno', 'accountno', 'accountnumber', 'billrefnumber', 'account', 'billreference'],
  payer: ['otherpartyinfo', 'otherparty', 'customername', 'name', 'payer', 'details'],
  status: ['transactionstatus', 'status'],
};
const money = (s: string | undefined) => {
  const n = Number(String(s ?? '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? Math.abs(n) : 0;
};

/** Statement text → rows (skips the portal's header lines above the column names). */
export function parseMpesaStatement(text: string): StatementRow[] | null {
  const table = parseTable(text);
  for (let h = 0; h < Math.min(table.length, 25); h++) {
    const col: Partial<Record<keyof typeof COLS, number>> = {};
    table[h].forEach((cell, i) => {
      const n = norm(cell);
      const k = (Object.keys(COLS) as (keyof typeof COLS)[]).find((k) => col[k] === undefined && COLS[k].includes(n));
      if (k) col[k] = i;
    });
    if (col.receipt === undefined || col.amount === undefined || col.time === undefined) continue;
    const cell = (r: string[], k: keyof typeof COLS) => (col[k] === undefined ? '' : (r[col[k]!] ?? '').trim());
    return table
      .slice(h + 1)
      .filter((r) => cell(r, 'receipt'))
      .map((r) => ({ receipt: cell(r, 'receipt'), time: cell(r, 'time'), amount: money(cell(r, 'amount')), account: cell(r, 'account'), payer: cell(r, 'payer'), status: cell(r, 'status') }));
  }
  return null;
}

export function MpesaReconcileModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone?: () => void }) {
  const t = useT();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [rows, setRows] = useState<StatementRow[]>([]);
  const [result, setResult] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setText(''); setRows([]); setResult(null); setError(null);
  }, [open]);

  const load = async (file: File) => {
    setError(null);
    try {
      setText(/\.xlsx$/i.test(file.name) ? await xlsxToTsv(file) : await file.text());
    } catch {
      setError(t('mpesa.rec.badExcel'));
    }
  };
  const compare = async (input = rows.length ? rows : parseMpesaStatement(text)) => {
    if (!input?.length) return setError(t('mpesa.rec.noColumns'));
    setBusy(true); setError(null);
    try {
      setRows(input);
      setResult(await api.post<any>('/finance/mpesa/reconcile', { rows: input.slice(0, 5000) }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const missing = (result?.rows ?? []).filter((r: any) => r.result === 'missing');
  const record = async () => {
    setBusy(true); setError(null);
    try {
      const pick = new Set(missing.map((m: any) => m.receipt));
      const r = await api.post<any>('/finance/mpesa/reconcile/record', { rows: rows.filter((x) => pick.has(x.receipt.trim().toUpperCase())) });
      toast(t('mpesa.rec.recorded', { n: r.recorded }));
      onDone?.();
      await compare(rows);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const chip = (res: string) =>
    res === 'ok' ? <Badge tone="ok">{t('mpesa.rec.ok')}</Badge> : res === 'missing' ? <Badge tone="warn">{t('mpesa.rec.missing')}</Badge> : <Badge tone="bad">{t('mpesa.rec.mismatch')}</Badge>;
  const tot = result?.totals;
  return (
    <Modal open={open} onClose={() => { if (result) onDone?.(); onClose(); }} title={t('mpesa.rec.title')} wide>
      <div className="space-y-4">
        {error && <Alert tone="bad">{error}</Alert>}
        {!result ? (
          <>
            <p className="body-6 text-ink-soft">{t('mpesa.rec.intro')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" onClick={() => fileRef.current?.click()}><UploadSimple className="h-4 w-4" /> {t('mpesa.rec.upload')}</Button>
              <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.xlsx" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) load(f); e.target.value = ''; }} />
            </div>
            <textarea value={text} onChange={(e) => { setText(e.target.value); setRows([]); }} rows={6} placeholder={t('mpesa.rec.paste')} aria-label={t('mpesa.rec.paste')} className="input w-full font-mono text-xs" />
            <div className="flex justify-end">
              <Button loading={busy} disabled={!text.trim()} onClick={() => compare(parseMpesaStatement(text))}>{t('mpesa.rec.compare')}</Button>
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              {[
                [t('mpesa.rec.statement'), tot.statement],
                [t('mpesa.rec.ours'), tot.owlbrain],
                [t('mpesa.rec.difference'), tot.difference],
              ].map(([label, v], i) => (
                <div key={i} className={clsx('rounded-2xl p-3', i === 2 && v !== 0 ? 'bg-red-50' : 'bg-surface-sunken/70')}>
                  <p className="caption-5 text-ink-soft">{label}</p>
                  <p className={clsx('money whitespace-nowrap text-[13px] font-bold sm:text-base', i === 2 && v !== 0 && 'text-red-700')}>{fmtMoney(Number(v))}</p>
                </div>
              ))}
            </div>
            <p className="caption-5 text-ink-soft">
              {t('mpesa.rec.days', { days: result.dates.map((d: string) => fmtDate(d)).join(', ') })}
              {result.skipped > 0 && ` · ${t('mpesa.rec.skipped', { n: result.skipped })}`}
            </p>
            <div className="flex flex-wrap gap-2">
              <Badge tone="ok">{t('mpesa.rec.ok')} {tot.ok}</Badge>
              {tot.missing > 0 && <Badge tone="warn">{t('mpesa.rec.missing')} {tot.missing}</Badge>}
              {tot.amountMismatch > 0 && <Badge tone="bad">{t('mpesa.rec.mismatch')} {tot.amountMismatch}</Badge>}
              {tot.notInStatement > 0 && <Badge tone="bad">{t('mpesa.rec.notIn')} {tot.notInStatement}</Badge>}
            </div>
            {tot.missing + tot.amountMismatch + tot.notInStatement === 0 ? (
              <Alert tone="ok">{t('mpesa.rec.allGood')}</Alert>
            ) : (
              <ul className="max-h-[45vh] divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
                {result.rows.filter((r: any) => r.result !== 'ok').map((r: any) => (
                  <li key={r.receipt} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block font-mono text-xs font-semibold">{r.receipt} · <span className="money">{fmtMoney(r.amount)}</span></span>
                      <span className="caption-5 block truncate text-ink-soft">
                        {r.payer ?? ''}{r.account ? ` · ${r.account}` : ''}
                        {r.result === 'amount_mismatch' && ` · ${t('mpesa.rec.ourAmount', { amount: fmtMoney(r.ourAmount) })}`}
                        {r.result === 'missing' && (r.learner ? ` · ${r.learner.name} (${r.learner.admissionNo})` : ` · ${t('mpesa.rec.noLearner')}`)}
                      </span>
                    </span>
                    {chip(r.result)}
                  </li>
                ))}
                {result.notInStatement.map((p: any) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block font-mono text-xs font-semibold">{p.code} · <span className="money">{fmtMoney(p.amount)}</span></span>
                      <span className="caption-5 block truncate text-ink-soft">{p.studentName ?? p.payerName ?? ''}{p.receiptNo ? ` · ${p.receiptNo}` : ''}</span>
                    </span>
                    <Badge tone="bad">{t('mpesa.rec.notIn')}</Badge>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => { setResult(null); setRows([]); setText(''); }}>{t('mpesa.rec.again')}</Button>
              {missing.length > 0 && <Button loading={busy} onClick={record}>{t('mpesa.rec.record', { n: missing.length })}</Button>}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
