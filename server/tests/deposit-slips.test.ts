import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { setSlipReader, validateReading } from '../src/operations/finance/slip-reader.js';
import { accountMatches } from '../src/operations/finance/slip-checks.js';
import { linkSlips, type BankRowOut } from '../src/operations/finance/bank-import.js';

let app: App;
before(async () => {
  app = await setup();
});
after(() => setSlipReader(undefined));

const bursar = () => new Client(app).login('bursar@mwangaza.test');
const parent = () => new Client(app).login('parent@mwangaza.test');
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/** A JPEG-looking data URL of about `bytes` bytes (the server never decodes the picture). */
const photo = (bytes = 4000, type = 'jpeg') => `data:image/${type};base64,${Buffer.alloc(bytes, 7).toString('base64')}`;

/** Mock AI reader: returns whatever the test sets, no network. */
let nextReading: Record<string, unknown> = {};
const mockReader = { name: 'mock', read: async () => nextReading };

async function ownKids(p: Client) {
  return (await p.get('/api/finance/my/children')).body.children as any[];
}

test('reader output is validated and account numbers compare sensibly', () => {
  const r = validateReading({ amount: '12,500.00', date: '05/12/2026', slipNumber: ' FT 123 ', confidence: 7, kind: 'weird', warnings: 'x' });
  assert.equal(r.amount, 12500);
  assert.equal(r.date, null, 'only YYYY-MM-DD dates are accepted');
  assert.equal(r.slipNumber, 'FT123');
  assert.equal(r.confidence, 1);
  assert.equal(r.kind, 'other');
  assert.deepEqual(r.warnings, []);
  assert.equal(validateReading(null).amount, null);
  assert.ok(accountMatches('0110-2233-4455', ['01102233 4455']));
  assert.ok(accountMatches('****4455', ['0110223344455']));
  assert.ok(!accountMatches('9999999', ['0110223344455']));
});

test('no AI: parent uploads for their own child only, types the fields and sends it', async () => {
  setSlipReader(null);
  const p = await parent();
  const [kid] = await ownKids(p);
  const up = await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo(), note: 'Paid at the agent' });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.status, 'draft');
  assert.equal(up.body.aiUsed, false);
  assert.equal(up.body.amount, null);
  assert.equal(up.body.aiRead, undefined, 'raw reading is not shown to parents');

  const submit = await p.post(`/api/finance/my/slips/${up.body.id}/submit`, { amount: 3000, slipNo: 'ft-noai-001', date: today, bankName: 'Equity' });
  assert.equal(submit.status, 200, JSON.stringify(submit.body));
  assert.equal(submit.body.status, 'pending');
  assert.equal(submit.body.slipNo, 'FT-NOAI-001');

  // Another family's child: invisible.
  const other = await idOf(`select s.id from students s where s.institution_id = (select institution_id from students where id = $1) and s.id <> all($2) limit 1`, [kid.id, (await ownKids(p)).map((k) => k.id)]);
  assert.equal((await p.post(`/api/finance/my/children/${other}/slips`, { image: photo() })).status, 404);
  assert.equal((await p.get(`/api/finance/my/children/${other}/slips`)).status, 404);
  assert.equal((await p.get(`/api/finance/slips/${up.body.id}`)).status, 403, 'parents do not see the bursar queue');
  const audited = await withSystem(async (tx) => (await tx.query(`select action from audit_log where entity = 'deposit_slip' and entity_id = $1 order by id`, [up.body.id])).rows.map((r) => r.action));
  assert.deepEqual(audited, ['slip.uploaded', 'slip.edited', 'slip.submitted']);
});

test('photo type and size limits', async () => {
  setSlipReader(null);
  const p = await parent();
  const [kid] = await ownKids(p);
  assert.equal((await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo(4000, 'gif') })).status, 422);
  assert.equal((await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: 'not a photo' })).status, 422);
  assert.equal((await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo(1_550_000) })).status, 422, 'over 1.5 MB');
  assert.equal((await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo(1_700_000) })).status, 422, 'over the request limit');
  assert.equal((await p.post(`/api/finance/my/children/${kid.id}/slips`, {})).status, 422);
});

test('AI reading fills the fields; flags for school account, learner and duplicate slip numbers', async () => {
  const b = await bursar();
  const acc = await b.post('/api/finance/bank-accounts', { bankName: 'KCB', branch: 'Kisumu', accountNumber: '1122334455', accountName: 'Mwangaza School' });
  assert.equal(acc.status, 201, JSON.stringify(acc.body));
  const p = await parent();
  const kids = await ownKids(p);
  const otherKid = kids[1];
  setSlipReader(mockReader);
  nextReading = {
    kind: 'bank_slip', bankName: 'KCB', branch: 'Kisumu', date: daysAgo(2), amount: 4500, currency: 'KES', slipNumber: 'KCB-AI-777',
    accountNumber: '9988776655', accountName: 'Someone Else', depositorName: 'Jane Odhiambo', reference: `ADM ${otherKid.admissionNo}`,
    confidence: 0.92, looksEdited: false, unreadable: false, warnings: [],
  };
  const up = await p.post(`/api/finance/my/children/${kids[0].id}/slips`, { image: photo() });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.aiUsed, true);
  assert.equal(up.body.amount, 4500);
  assert.equal(up.body.slipNo, 'KCB-AI-777');
  const codes = up.body.flags.map((f: any) => f.code).sort();
  assert.deepEqual(codes, ['account', 'other_learner']);
  const sent = await p.post(`/api/finance/my/slips/${up.body.id}/submit`, {});
  assert.equal(sent.status, 200, JSON.stringify(sent.body));

  // The same slip number again: flagged, and it cannot be sent.
  nextReading = { ...nextReading, accountNumber: '1122334455', reference: `ADM ${kids[0].admissionNo}`, date: daysAgo(90) };
  const again = await p.post(`/api/finance/my/children/${kids[0].id}/slips`, { image: photo() });
  const againCodes = again.body.flags.map((f: any) => f.code).sort();
  assert.deepEqual(againCodes, ['date_old', 'duplicate']);
  assert.equal((await p.post(`/api/finance/my/slips/${again.body.id}/submit`, {})).status, 409);
  // A reading that fails falls back to typing.
  setSlipReader({ name: 'mock', read: async () => { throw new Error('offline'); } });
  const failed = await p.post(`/api/finance/my/children/${kids[0].id}/slips`, { image: photo() });
  assert.equal(failed.status, 201);
  assert.equal(failed.body.amount, null);
  setSlipReader(null);
});

test('bursar confirms: payment, receipt, lower balance; teacher and parent cannot', async () => {
  setSlipReader(null);
  const p = await parent();
  const kid = (await ownKids(p)).find((k) => k.balance > 0) ?? (await ownKids(p))[0];
  const up = await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo() });
  await p.post(`/api/finance/my/slips/${up.body.id}/submit`, { amount: 2500, slipNo: 'EQ-CONF-01', date: daysAgo(1), bankName: 'Equity' });
  const b = await bursar();
  const queue = await b.get('/api/finance/slips');
  assert.equal(queue.status, 200);
  assert.ok(queue.body.slips.some((s: any) => s.id === up.body.id));
  assert.ok(queue.body.counts.waiting >= 1);

  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.post(`/api/finance/slips/${up.body.id}/confirm`, {})).status, 403);
  assert.equal((await p.post(`/api/finance/slips/${up.body.id}/confirm`, {})).status, 403);

  const before = (await b.get(`/api/finance/learners/${kid.id}`)).body.balance;
  const ok = await b.post(`/api/finance/slips/${up.body.id}/confirm`, { amount: 2400 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'confirmed');
  assert.match(ok.body.receiptNo, /^RCT-\d{4}-\d{5}$/);
  assert.equal(ok.body.balance, before - 2400, 'the bursar corrected the amount');
  const pay = await b.get(`/api/finance/payments/${ok.body.paymentId}`);
  assert.equal(pay.body.method, 'bank');
  assert.equal(pay.body.reference, 'EQ-CONF-01');
  assert.equal((await b.post(`/api/finance/slips/${up.body.id}/confirm`, {})).status, 409, 'not twice');
  // Parent sees it confirmed with the receipt; the trail shows every step.
  const mine = (await p.get(`/api/finance/my/children/${kid.id}/slips`)).body.slips.find((s: any) => s.id === up.body.id);
  assert.equal(mine.status, 'confirmed');
  assert.equal(mine.receiptNo, ok.body.receiptNo);
  const detail = await b.get(`/api/finance/slips/${up.body.id}`);
  const actions = detail.body.trail.map((t: any) => t.action);
  for (const a of ['slip.uploaded', 'slip.submitted', 'slip.edited', 'payment.confirmed', 'payment.recorded', 'slip.confirmed']) assert.ok(actions.includes(a), a);
  const img = await app.request(`/api/finance/slips/${up.body.id}/image`, { headers: { cookie: b.cookie } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
});

test('office: bursar photographs a slip, fills it in and saves it', async () => {
  setSlipReader(mockReader);
  nextReading = { kind: 'bank_app', date: daysAgo(0), amount: 1800, currency: 'KES', slipNumber: 'APP-OFF-9', confidence: 0.4, looksEdited: true, unreadable: false, warnings: ['Screenshot'] };
  const b = await bursar();
  const learner = (await b.get('/api/finance/learners?filter=owing')).body[0];
  const up = await b.post('/api/finance/slips', { studentId: learner.id, image: photo() });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.source, 'office');
  assert.ok(up.body.flags.some((f: any) => f.code === 'edited'));
  assert.ok(up.body.flags.some((f: any) => f.code === 'low_confidence'));
  const ok = await b.post(`/api/finance/slips/${up.body.id}/confirm`, { depositorName: 'Walk-in parent' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.balance, learner.balance - 1800);
  setSlipReader(null);
});

test('reject with a reason the parent sees; ask the parent for more', async () => {
  setSlipReader(null);
  const p = await parent();
  const [kid] = await ownKids(p);
  const up = await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo() });
  await p.post(`/api/finance/my/slips/${up.body.id}/submit`, { amount: 900, slipNo: 'REJ-001', date: today });
  const b = await bursar();
  const asked = await b.post(`/api/finance/slips/${up.body.id}/ask`, { note: 'Please send a clearer photo.' });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  let mine = (await p.get(`/api/finance/my/children/${kid.id}/slips`)).body.slips.find((s: any) => s.id === up.body.id);
  assert.equal(mine.status, 'needs_info');
  assert.equal(mine.staffNote, 'Please send a clearer photo.');
  assert.equal((await p.post(`/api/finance/my/slips/${up.body.id}/submit`, { narration: 'Resent' })).status, 200);
  assert.equal((await b.post(`/api/finance/slips/${up.body.id}/reject`, { reason: '' })).status, 422);
  const rej = await b.post(`/api/finance/slips/${up.body.id}/reject`, { reason: 'This deposit is not on our account.' });
  assert.equal(rej.status, 200, JSON.stringify(rej.body));
  mine = (await p.get(`/api/finance/my/children/${kid.id}/slips`)).body.slips.find((s: any) => s.id === up.body.id);
  assert.equal(mine.status, 'rejected');
  assert.equal(mine.staffNote, 'This deposit is not on our account.');
  const note = await withSystem(async (tx) => (await tx.query(`select body from notifications where entity = 'deposit_slip' and entity_id = $1 order by created_at desc limit 1`, [up.body.id])).rows[0]);
  assert.match(note.body, /not on our account/);
  assert.equal((await b.post(`/api/finance/slips/${up.body.id}/confirm`, {})).status, 409);
  // The number of a rejected slip may be used again.
  const re = await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo() });
  assert.equal((await p.post(`/api/finance/my/slips/${re.body.id}/submit`, { amount: 900, slipNo: 'REJ-001', date: today })).status, 200);
});

test('tenant isolation: another school cannot see or decide slips', async () => {
  setSlipReader(null);
  const p = await parent();
  const [kid] = await ownKids(p);
  const up = await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo() });
  const lake = await new Client(app).login('principal@lakeview.test');
  const list = await lake.get('/api/finance/slips?status=all');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.slips.length, 0);
  assert.equal((await lake.get(`/api/finance/slips/${up.body.id}`)).status, 404);
  assert.equal((await lake.get(`/api/finance/slips/${up.body.id}/image`)).status, 404);
  assert.equal((await lake.post('/api/finance/slips', { studentId: kid.id, image: photo() })).status, 422);
  assert.equal((await lake.get('/api/finance/bank-accounts')).body.length, 0);
});

test('bank statement links a confirmed slip (no second payment) and flags one not seen in the bank', async () => {
  setSlipReader(null);
  const p = await parent();
  const [kid] = await ownKids(p);
  const b = await bursar();
  const make = async (slipNo: string, amount: number, date: string) => {
    const up = await p.post(`/api/finance/my/children/${kid.id}/slips`, { image: photo() });
    await p.post(`/api/finance/my/slips/${up.body.id}/submit`, { amount, slipNo, date });
    const ok = await b.post(`/api/finance/slips/${up.body.id}/confirm`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    return ok.body;
  };
  const seen = await make('BANK-LINK-1', 3100, daysAgo(3));
  const seenByAmount = await make('BANK-LINK-2', 2750, daysAgo(4));
  const missing = await make('BANK-LINK-3', 999, daysAgo(3));
  const payments = async () => withSystem(async (tx) => Number((await tx.query(`select count(*)::int as n from payments where student_id = $1`, [kid.id])).rows[0].n));
  const before = await payments();
  const balance = (await b.get(`/api/finance/learners/${kid.id}`)).body.balance;
  const rows = [
    { date: daysAgo(3), amount: 3100, reference: 'BANK-LINK-1', description: `Deposit ADM ${kid.admissionNo}` },
    { date: daysAgo(2), amount: 2750, reference: 'FT2299881', description: `Cash deposit ${kid.admissionNo}` },
    { date: daysAgo(1), amount: 500, reference: 'FT-OTHER-1', description: 'Unknown' },
  ];
  const check = await b.post('/api/finance/bank-import', { rows });
  assert.equal(check.status, 200, JSON.stringify(check.body));
  assert.equal(check.body.rows[0].slipId, seen.id);
  assert.equal(check.body.rows[0].status, 'duplicate');
  assert.equal(check.body.rows[1].slipId, seenByAmount.id, 'same amount within 3 days');
  const posted = await b.post('/api/finance/bank-import', { dryRun: false, rows });
  assert.equal(posted.status, 201, JSON.stringify(posted.body));
  assert.equal(posted.body.summary.posted, 0);
  assert.equal(await payments(), before, 'no second payment');
  assert.equal((await b.get(`/api/finance/learners/${kid.id}`)).body.balance, balance);
  const detail = await b.get(`/api/finance/slips/${seen.id}`);
  assert.ok(detail.body.seenInBankAt);
  assert.ok(detail.body.trail.some((t: any) => t.action === 'slip.seen_in_bank'));
  const q = await b.get('/api/finance/slips?status=confirmed');
  const flagged = q.body.notInBank.map((s: any) => s.id);
  assert.ok(flagged.includes(missing.id), 'confirmed but not in the statement that covers its date');
  assert.ok(!flagged.includes(seen.id) && !flagged.includes(seenByAmount.id));
  assert.equal(q.body.counts.notInBank, flagged.length);
  assert.equal(q.body.slips.find((s: any) => s.id === seenByAmount.id).notInBank, false);
});

test('linkSlips: a slip is used once and ambiguous amounts are not linked', () => {
  const row = (n: number, amount: number, reference: string): BankRowOut => ({ row: n, status: 'unmatched', date: '2026-12-01', amount, reference, description: null, payerName: null, learner: null, matchedBy: null, confidence: null, reason: null });
  const slips = [
    { id: 'a', studentId: 's1', slipNo: 'X1', paymentReference: 'X1', amount: 100, date: '2026-12-01' },
    { id: 'b', studentId: 's2', slipNo: 'X2', paymentReference: 'X2', amount: 100, date: '2026-12-02' },
  ];
  const out = linkSlips([row(1, 100, 'Q1'), row(2, 100, 'X2')], slips);
  assert.equal(out[1].slipId, 'b');
  assert.equal(out[0].slipId, 'a', 'after b is taken, only a fits the amount');
  const amb = linkSlips([row(1, 100, 'Q1')], slips);
  assert.equal(amb[0].slipId, undefined);
});
