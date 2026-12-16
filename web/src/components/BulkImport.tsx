import { say } from '../lib/say';
import { useMemo, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { UploadSimple, DownloadSimple, CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Button, Checkbox, Modal, Progress } from './ui';

/**
 * Bulk import from a spreadsheet: upload a CSV (Excel → Save as CSV) or paste cells copied
 * straight from Excel / Google Sheets. Columns are matched by their header names, the server
 * checks every row (dry run) and lists problems by spreadsheet row, then the valid rows are
 * imported in chunks so a school of 2,000 learners never hits a request limit.
 */

type Field = { key: string; label: string; required?: boolean; example: string; aliases: string[] };

const STUDENT_FIELDS: Field[] = [
  { key: 'admissionNo', label: 'Admission number', example: '2025/014', aliases: ['admission no', 'adm no', 'adm', 'admission', 'admission number', 'reg no'] },
  { key: 'firstName', label: 'First name', required: true, example: 'Amani', aliases: ['first name', 'firstname', 'given name'] },
  { key: 'lastName', label: 'Last name', required: true, example: 'Wanjiru', aliases: ['last name', 'surname', 'lastname', 'family name'] },
  { key: 'otherNames', label: 'Other names', example: 'Njeri', aliases: ['other names', 'middle name', 'other name'] },
  { key: 'gender', label: 'Gender (F/M)', required: true, example: 'F', aliases: ['gender', 'sex'] },
  { key: 'dateOfBirth', label: 'Date of birth', example: '09/03/2015', aliases: ['date of birth', 'dob', 'birth date', 'birthday'] },
  { key: 'className', label: 'Class', required: true, example: 'Grade 4 East', aliases: ['class', 'stream', 'form', 'grade', 'class name', 'cohort'] },
  { key: 'upi', label: 'UPI / NEMIS', example: 'A1B2C3', aliases: ['upi', 'nemis', 'nemis no', 'upi no'] },
  { key: 'guardianName', label: 'Parent/guardian name', required: true, example: 'Rose Wanjiru', aliases: ['parent name', 'guardian name', 'parent', 'guardian', 'mother name', 'father name'] },
  { key: 'guardianPhone', label: 'Parent/guardian phone', required: true, example: '0712345678', aliases: ['parent phone', 'guardian phone', 'phone', 'mobile', 'parent mobile', 'contact'] },
  { key: 'guardianEmail', label: 'Parent/guardian email', example: 'rose@example.com', aliases: ['parent email', 'guardian email', 'email'] },
  { key: 'guardianRelationship', label: 'Relationship', example: 'Mother', aliases: ['relationship', 'relation'] },
];

const STAFF_FIELDS: Field[] = [
  { key: 'fullName', label: 'Full name', required: true, example: 'Peter Otieno', aliases: ['full name', 'name', 'staff name'] },
  { key: 'email', label: 'Email', example: 'peter@example.com', aliases: ['email', 'email address'] },
  { key: 'phone', label: 'Phone', example: '0722000201', aliases: ['phone', 'mobile', 'phone number'] },
  { key: 'jobTitle', label: 'Job title', example: 'School Bus Driver', aliases: ['job title', 'title', 'position', 'designation'] },
  { key: 'role', label: 'Role', example: 'Bus Driver', aliases: ['role', 'access role', 'eduos role'] },
  { key: 'tscNo', label: 'TSC number', example: '123456', aliases: ['tsc', 'tsc no', 'tsc number'] },
  { key: 'employmentType', label: 'Employment', example: 'Permanent', aliases: ['employment', 'employment type', 'terms', 'contract type'] },
  { key: 'teaching', label: 'Teaching (Yes/No)', example: 'No', aliases: ['teaching', 'is teaching', 'teaching staff'] },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** CSV or tab-separated text → rows of cells. Handles quotes, commas in quotes, CRLF and a BOM. */
export function parseTable(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? '\t' : firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function matchColumns(header: string[], fields: Field[]) {
  const map: Record<string, number> = {};
  header.forEach((h, i) => {
    const n = norm(h);
    const f = fields.find((f) => !(f.key in map) && (norm(f.key) === n || norm(f.label) === n || f.aliases.some((a) => norm(a) === n)));
    if (f) map[f.key] = i;
  });
  return map;
}

function downloadTemplate(fields: Field[], name: string) {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const csv = `${fields.map((f) => esc(f.label)).join(',')}\r\n${fields.map((f) => esc(f.example)).join(',')}\r\n`;
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Check = { valid: number; errors: { row: number; field: string; message: string }[]; preview: any[]; byClass?: Record<string, number>; byRole?: Record<string, number>; withEmail?: number };

export function BulkImportModal({ kind, open, onClose, onDone }: { kind: 'students' | 'staff'; open: boolean; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const fields = kind === 'students' ? STUDENT_FIELDS : STAFF_FIELDS;
  const who = kind === 'students' ? 'learners' : 'staff';
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ created: number; invited: number; emailed: number; skipped: number } | null>(null);
  const [consentOnFile, setConsentOnFile] = useState(false);
  const [smsConsent, setSmsConsent] = useState(true);
  const [invite, setInvite] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const table = useMemo(() => (text.trim() ? parseTable(text) : []), [text]);
  const header = table[0] ?? [];
  const map = useMemo(() => matchColumns(header, fields), [header, fields]);
  const missing = fields.filter((f) => f.required && !(f.key in map));
  const rows = useMemo(
    () => table.slice(1).map((r) => Object.fromEntries(Object.entries(map).map(([k, i]) => [k, (r[i] ?? '').trim()]))),
    [table, map],
  );

  const reset = () => {
    setText(''); setFileName(null); setCheck(null); setError(null); setProgress(null); setResult(null); setConsentOnFile(false); setInvite(false);
  };
  const close = () => { reset(); onClose(); };

  const load = async (file: File) => {
    if (/\.xlsx?$/i.test(file.name)) {
      setError('That’s an Excel file. In Excel choose File → Save As → CSV, then upload the CSV. Or copy the cells and paste them below.');
      return;
    }
    setError(null); setCheck(null); setResult(null);
    setFileName(file.name);
    setText(await file.text());
  };

  const endpoint = kind === 'students' ? '/students/import' : '/staff/import';
  const options = (dryRun: boolean) =>
    kind === 'students'
      ? { dryRun, consentOnFile, consents: { parent_portal: true, sms_notifications: smsConsent, photos: false }, inviteGuardians: invite }
      : { dryRun, invite };

  // Big files go in chunks; invitations make each row slower (an email per person), so smaller chunks.
  const chunks = (size: number) => {
    const out: { rows: any[]; firstRowNumber: number }[] = [];
    for (let i = 0; i < rows.length; i += size) out.push({ rows: rows.slice(i, i + size), firstRowNumber: i + 2 });
    return out;
  };

  const runCheck = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const merged: Check = { valid: 0, errors: [], preview: [], byClass: {}, byRole: {}, withEmail: 0 };
      for (const ch of chunks(500)) { // the check writes nothing, so it takes the largest pieces
        const r = await api.post<Check>(endpoint, { ...ch, ...options(true) });
        merged.valid += r.valid;
        merged.errors.push(...r.errors);
        if (merged.preview.length < 8) merged.preview.push(...r.preview.slice(0, 8 - merged.preview.length));
        for (const [k, v] of Object.entries(r.byClass ?? {})) merged.byClass![k] = (merged.byClass![k] ?? 0) + v;
        for (const [k, v] of Object.entries(r.byRole ?? {})) merged.byRole![k] = (merged.byRole![k] ?? 0) + v;
        merged.withEmail! += r.withEmail ?? 0;
      }
      setCheck(merged);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    setBusy(true); setError(null);
    const parts = chunks(invite ? 40 : 250);
    const total = { created: 0, invited: 0, emailed: 0, skipped: 0 };
    setProgress({ done: 0, total: rows.length });
    try {
      for (const ch of parts) {
        const r = await api.post<any>(endpoint, { ...ch, ...options(false) });
        total.created += r.created; total.invited += r.invited ?? 0; total.emailed += r.emailed ?? 0; total.skipped += r.errors.length ? new Set(r.errors.map((e: any) => e.row)).size : 0;
        setProgress({ done: ch.firstRowNumber - 2 + ch.rows.length, total: rows.length });
      }
      setResult(total);
      onDone();
    } catch (e) {
      // Earlier chunks are saved; checking again would show those rows as duplicates, so say so.
      setError(`${(e as Error).message} ${total.created ? `${total.created} ${who} were already imported before this stopped; re-check the file before importing again.` : ''}`);
      if (total.created) onDone();
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const errorRows = check ? new Set(check.errors.map((e) => e.row)).size : 0;
  const canInvite = can('users.invite');

  return (
    <Modal open={open} onClose={close} title={kind === 'students' ? say('Import learners from a spreadsheet') : 'Import staff from a spreadsheet'} wide>
      {result ? (
        <div className="space-y-4">
          <Alert tone="ok" title={`${result.created} ${who} imported`}>
            {result.skipped > 0 && `${result.skipped} row${result.skipped === 1 ? ' was' : 's were'} skipped because of problems. `}
            {result.invited > 0 && (result.emailed === result.invited ? `${result.emailed} invitation${result.emailed === 1 ? '' : 's'} emailed.` : `${result.invited} invitations created; ${result.emailed} emailed. The rest can be sent from each person’s page.`)}
          </Alert>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={reset}>Import another file</Button>
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <ol className="grid gap-2 text-sm text-ink-soft sm:grid-cols-3">
            <li className="rounded-xl bg-surface-sunken p-3"><span className="font-semibold text-ink">1. Get the template.</span> Or use your own sheet: we match columns by their headings.</li>
            <li className="rounded-xl bg-surface-sunken p-3"><span className="font-semibold text-ink">2. Upload or paste.</span> CSV file, or copy the cells in Excel and paste here.</li>
            <li className="rounded-xl bg-surface-sunken p-3"><span className="font-semibold text-ink">3. Check, then import.</span> Problem rows are listed; good rows go in.</li>
          </ol>

          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => downloadTemplate(fields, kind === 'students' ? 'eduos-learners-template.csv' : 'eduos-staff-template.csv')}>
              <DownloadSimple className="h-4 w-4" /> Download template
            </Button>
            <Button variant="secondary" onClick={() => fileRef.current?.click()}>
              <UploadSimple className="h-4 w-4" /> Upload CSV
            </Button>
            <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,text/csv,.xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f); e.target.value = ''; }} />
            {fileName && <span className="self-center text-sm text-ink-soft">{fileName}</span>}
          </div>

          <textarea
            value={text}
            onChange={(e) => { setText(e.target.value); setCheck(null); setFileName(null); }}
            placeholder={`…or paste here, with the heading row first:\n${fields.filter((f) => f.required).map((f) => f.label).join('\t')}`}
            rows={6}
            className="w-full rounded-xl border border-surface-line bg-white p-3 font-mono text-xs outline-none focus:border-brand focus:ring-4 focus:ring-brand/15"
          />

          {error && <Alert tone="bad">{error}</Alert>}

          {table.length > 0 && (
            <div className="rounded-xl border border-surface-line p-3 text-sm">
              <p className="font-semibold">{rows.length} row{rows.length === 1 ? '' : 's'} found · columns matched:</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {fields.map((f) => (
                  <span key={f.key} className={clsx('rounded-full px-2 py-0.5 text-xs', f.key in map ? 'bg-green-50 text-green-800' : f.required ? 'bg-red-50 text-red-800' : 'bg-surface-sunken text-ink-faint')}>
                    {f.key in map ? '✓' : f.required ? '✗' : '–'} {f.label}
                  </span>
                ))}
              </div>
              {missing.length > 0 && <p className="mt-2 text-xs text-bad">Add a column for {missing.map((f) => f.label).join(', ')} (the heading can be e.g. “{missing[0].aliases[0]}”).</p>}
            </div>
          )}

          {check && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-3 text-sm">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-green-50 px-3 py-1 font-semibold text-green-800"><CheckCircle weight="fill" className="h-4 w-4" /> {check.valid} ready</span>
                {errorRows > 0 && <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 px-3 py-1 font-semibold text-red-800"><WarningCircle weight="fill" className="h-4 w-4" /> {errorRows} with problems</span>}
              </div>
              {(check.byClass || check.byRole) && Object.keys(check.byClass ?? check.byRole ?? {}).length > 0 && (
                <p className="text-xs text-ink-soft">
                  {Object.entries((kind === 'students' ? check.byClass : check.byRole) ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ')}
                </p>
              )}
              {check.errors.length > 0 && (
                <div className="max-h-48 overflow-auto rounded-xl border border-red-200 bg-red-50/50">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-red-50"><tr><th className="px-3 py-1.5">Row</th><th className="px-3 py-1.5">Problem</th></tr></thead>
                    <tbody>
                      {check.errors.slice(0, 200).map((e, i) => (
                        <tr key={i} className="border-t border-red-100"><td className="px-3 py-1.5 font-mono">{e.row}</td><td className="px-3 py-1.5">{e.message}</td></tr>
                      ))}
                    </tbody>
                  </table>
                  {check.errors.length > 200 && <p className="px-3 py-2 text-xs">…and {check.errors.length - 200} more. Fix these first and check again.</p>}
                </div>
              )}
              {check.valid > 0 && (
                <div className="space-y-1 rounded-xl border border-surface-line">
                  {kind === 'students' ? (
                    <>
                      <Checkbox label={say('We hold guardian consent for these records')} description="Collected on the school’s admission forms (Data Protection Act). Required to import." checked={consentOnFile} onChange={setConsentOnFile} />
                      <Checkbox label={say('Guardians agreed to SMS updates')} description="Attendance and fee messages by SMS." checked={smsConsent} onChange={setSmsConsent} />
                      {canInvite && <Checkbox label={say('Email parent portal invitations')} description={say('Only guardians with an email. Siblings’ parents get one invitation.')} checked={invite} onChange={setInvite} />}
                    </>
                  ) : (
                    canInvite && <Checkbox label={`Email invitations to sign in (${check.withEmail ?? 0} with an email)`} description="Each gets a link for their role; they set a password and confirm a 6-digit code." checked={invite} onChange={setInvite} />
                  )}
                </div>
              )}
              {invite && (check.withEmail ?? check.valid) > 400 && <Alert tone="warn">Gmail sends about 500 emails a day. For more, invite in batches or connect a domain email provider.</Alert>}
            </div>
          )}

          {progress && (
            <div>
              <p className="mb-1 text-sm text-ink-soft">Importing {progress.done} of {progress.total}…</p>
              <Progress value={Math.round((100 * progress.done) / Math.max(progress.total, 1))} />
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={close}>Cancel</Button>
            {!check ? (
              <Button loading={busy} disabled={!rows.length || missing.length > 0} onClick={runCheck}>Check {rows.length || ''} rows</Button>
            ) : (
              <>
                <Button variant="secondary" disabled={busy} onClick={runCheck}>Check again</Button>
                <Button loading={busy} disabled={!check.valid || (kind === 'students' && !consentOnFile)} onClick={runImport}>
                  Import {check.valid} {who}{errorRows ? ` (skip ${errorRows})` : ''}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

