import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

process.env.MPESA_CALLBACK_SECRET = 'test-callback-secret';
process.env.MPESA_SIM_DELAY_MS = '600000'; // tests drive the callback themselves

let app: App;
before(async () => {
  app = await setup();
});

const bursar = () => new Client(app).login('bursar@mwangaza.test');
const mwangaza = () => idOf(`select id from institutions where slug like 'mwangaza%' limit 1`);

test('seed: structures, invoices, payments and unmatched queue exist', async () => {
  const b = await bursar();
  const s = await b.get('/api/finance/summary');
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.ok(s.body.billed > 0 && s.body.collected > 0 && s.body.outstanding > 0);
  assert.ok(s.body.collectionRate > 50 && s.body.collectionRate < 100, `rate ${s.body.collectionRate}`);
  assert.equal(s.body.trend.length, 30);
  assert.equal(s.body.unmatched, 2);
  assert.ok(s.body.arrears.length > 0);
  const structures = await b.get('/api/finance/structures');
  assert.ok(structures.body.length >= 6);
  const parent = await new Client(app).login('parent@mwangaza.test');
  const kids = await parent.get('/api/finance/my/children');
  assert.equal(kids.status, 200, JSON.stringify(kids.body));
  assert.equal(kids.body.children.length, 2);
  const balances = kids.body.children.map((k: any) => k.balance).sort((a: number, b: number) => a - b);
  assert.equal(balances[0], 0, 'first child fully paid');
  assert.ok(balances[1] > 0, 'second child has a balance');
});

test('invoicing is idempotent and new learners are picked up', async () => {
  const b = await bursar();
  const opts = await b.get('/api/finance/options');
  const g4 = opts.body.levels.find((l: any) => l.name === 'Grade 4');
  const created = await b.post('/api/finance/structures', { academicPeriodId: opts.body.currentPeriodId, levelId: g4.id, name: 'Grade 4 trip', items: [{ name: 'Museum trip', amount: 1500 }, { name: 'Transport', amount: 500 }] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const first = await b.post(`/api/finance/structures/${created.body.id}/invoice`, {});
  assert.equal(first.status, 201);
  assert.ok(first.body.created > 10);
  assert.equal(first.body.total, 2000);
  const again = await b.post(`/api/finance/structures/${created.body.id}/invoice`, {});
  assert.equal(again.status, 200);
  assert.equal(again.body.created, 0);
  assert.equal(again.body.skipped, first.body.created);
  const invs = await b.get(`/api/finance/invoices?structureId=${created.body.id}`);
  assert.equal(invs.body.length, first.body.created);
  assert.match(invs.body[0].invoiceNo, /^INV-\d{4}-\d{5}$/);
  assert.equal(new Set(invs.body.map((i: any) => i.invoiceNo)).size, invs.body.length);
  // Cannot delete a structure that has invoices.
  assert.equal((await b.req('DELETE', `/api/finance/structures/${created.body.id}`)).status, 409);
});

test('recording a payment reduces the balance; duplicate reference is a friendly 409', async () => {
  const b = await bursar();
  const owing = await b.get('/api/finance/learners?filter=owing&sort=balance');
  const learner = owing.body[0];
  const before = learner.balance;
  const r = await b.post('/api/finance/payments', { studentId: learner.id, amount: 5000, method: 'bank', reference: 'FT-TEST-0001' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.receiptNo, /^RCT-\d{4}-\d{5}$/);
  assert.equal(r.body.balance, before - 5000);
  const dup = await b.post('/api/finance/payments', { studentId: learner.id, amount: 5000, method: 'bank', reference: 'ft-test-0001' });
  assert.equal(dup.status, 409);
  assert.match(dup.body.error, /already recorded/);
  const missingRef = await b.post('/api/finance/payments', { studentId: learner.id, amount: 100, method: 'mpesa' });
  assert.equal(missingRef.status, 422);
  const acc = await b.get(`/api/finance/learners/${learner.id}`);
  assert.equal(acc.body.balance, before - 5000);
  assert.equal(acc.body.statement.at(-1).balance, before - 5000, 'running balance ends at the balance');
  const receipt = await b.get(`/api/finance/payments/${r.body.id}`);
  assert.equal(receipt.body.status, 'confirmed');
  assert.equal(receipt.body.amount, 5000);
});

test('simulated STK push completes through the callback; repeated callbacks are ignored', async () => {
  const b = await bursar();
  const learner = (await b.get('/api/finance/learners?filter=owing')).body[0];
  const bad = await b.post('/api/finance/mpesa/stk', { studentId: learner.id, amount: 100, phone: '12345' });
  assert.equal(bad.status, 422);
  const stk = await b.post('/api/finance/mpesa/stk', { studentId: learner.id, amount: 1200, phone: '0712 345 678' });
  assert.equal(stk.status, 201, JSON.stringify(stk.body));
  assert.equal(stk.body.phone, '254712345678');
  assert.equal((await b.get(`/api/finance/payments/${stk.body.id}`)).body.status, 'pending');
  const cb = (code: number, receipt = 'TLSIM12345') => ({
    Body: { stkCallback: { MerchantRequestID: 'x', CheckoutRequestID: stk.body.checkoutRequestId, ResultCode: code, ResultDesc: code ? 'Cancelled' : 'OK', CallbackMetadata: code ? undefined : { Item: [{ Name: 'Amount', Value: 1200 }, { Name: 'MpesaReceiptNumber', Value: receipt }, { Name: 'PhoneNumber', Value: 254712345678 }] } } },
  });
  const anon = new Client(app);
  assert.equal((await anon.post('/api/finance/mpesa/callback/wrong-token', cb(0))).status, 403);
  const ok = await anon.post('/api/finance/mpesa/callback/test-callback-secret', cb(0));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ResultCode, 0);
  const paid = await b.get(`/api/finance/payments/${stk.body.id}`);
  assert.equal(paid.body.status, 'confirmed');
  assert.equal(paid.body.reference, 'TLSIM12345');
  assert.ok(paid.body.receiptNo);
  // Second (failure) callback for the same checkout changes nothing.
  await anon.post('/api/finance/mpesa/callback/test-callback-secret', cb(1032));
  assert.equal((await b.get(`/api/finance/payments/${stk.body.id}`)).body.status, 'confirmed');
  // A cancelled request is marked failed with a reason.
  const stk2 = await b.post('/api/finance/mpesa/stk', { studentId: learner.id, amount: 300, phone: '254712345678' });
  await anon.post('/api/finance/mpesa/callback/test-callback-secret', { Body: { stkCallback: { CheckoutRequestID: stk2.body.checkoutRequestId, ResultCode: 1032, ResultDesc: 'Request cancelled by user' } } });
  const failed = await b.get(`/api/finance/payments/${stk2.body.id}`);
  assert.equal(failed.body.status, 'failed');
  assert.match(failed.body.failureReason, /cancelled/i);
});

test('unmatched Paybill payments can be assigned to a learner', async () => {
  const b = await bursar();
  const list = await b.get('/api/finance/unmatched');
  assert.equal(list.body.length, 2);
  const learner = (await b.get('/api/finance/learners?filter=owing')).body[0];
  const r = await b.post(`/api/finance/unmatched/${list.body[0].id}/assign`, { studentId: learner.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.receiptNo);
  assert.equal((await b.post(`/api/finance/unmatched/${list.body[0].id}/assign`, { studentId: learner.id })).status, 409);
  assert.equal((await b.get('/api/finance/unmatched')).body.length, 1);
});

test('reminders respect SMS consent; expenses are recorded', async () => {
  const b = await bursar();
  const r = await b.post('/api/finance/reminders', { minBalance: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.sent > 0);
  assert.equal(r.body.sent + r.body.skipped, r.body.learners);
  const inst = await mwangaza();
  const noConsentSent = await withSystem(async (tx) =>
    (await tx.query<{ n: number }>(
      `select count(*)::int as n from notifications n where n.institution_id = $1 and n.template = 'fees.reminder' and not coalesce((select c.granted from consents c where c.student_id = n.entity_id::uuid and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1), false)`,
      [inst],
    )).rows[0].n,
  );
  assert.equal(noConsentSent, 0);
  const e = await b.post('/api/finance/expenses', { category: 'Utilities', payee: 'KPLC', amount: 1000, spentOn: '2026-01-10', method: 'bank' });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  const list = await b.get('/api/finance/expenses');
  assert.ok(list.body.total > 1000);
});

test('parents see and pay only their own children; teachers are refused', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const kids = (await parent.get('/api/finance/my/children')).body.children;
  const own = kids.find((k: any) => k.balance > 0);
  const st = await parent.get(`/api/finance/my/children/${own.id}`);
  assert.equal(st.status, 200);
  assert.ok(st.body.statement.length >= 2);
  const other = await idOf(`select s.id from students s where s.institution_id = (select institution_id from students where id = $1) and s.id <> all($2) limit 1`, [own.id, kids.map((k: any) => k.id)]);
  assert.equal((await parent.get(`/api/finance/my/children/${other}`)).status, 404);
  assert.equal((await parent.post(`/api/finance/my/children/${other}/mpesa`, { amount: 100, phone: '0711222333' })).status, 404);
  assert.equal((await parent.get('/api/finance/learners')).status, 403);
  const stk = await parent.post(`/api/finance/my/children/${own.id}/mpesa`, { amount: 500, phone: '0711222333' });
  assert.equal(stk.status, 201, JSON.stringify(stk.body));
  assert.equal((await parent.get(`/api/finance/payments/${stk.body.id}`)).body.status, 'pending');
  // A payment for someone else's child is invisible to the parent.
  const otherPay = await idOf(`select id from payments where student_id = $1 limit 1`, [other]);
  if (otherPay) assert.equal((await parent.get(`/api/finance/payments/${otherPay}`)).status, 404);

  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.get('/api/finance/summary')).status, 403);
  assert.equal((await teacher.post('/api/finance/payments', { studentId: own.id, amount: 100, method: 'cash' })).status, 403);
});

test('tenant isolation: Lakeview cannot see Mwangaza invoices', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  const invs = await lake.get('/api/finance/invoices');
  assert.equal(invs.status, 200, JSON.stringify(invs.body));
  assert.equal(invs.body.length, 0);
  const mwInvoice = await idOf(`select i.id from invoices i join institutions n on n.id = i.institution_id where n.slug like 'mwangaza%' limit 1`);
  assert.ok(mwInvoice);
  assert.equal((await lake.get(`/api/finance/invoices/${mwInvoice}`)).status, 404);
  const mwStudent = await idOf(`select s.id from students s join institutions n on n.id = s.institution_id where n.slug like 'mwangaza%' limit 1`);
  assert.equal((await lake.get(`/api/finance/learners/${mwStudent}`)).status, 404);
  assert.equal((await lake.post('/api/finance/payments', { studentId: mwStudent, amount: 100, method: 'cash' })).status, 422);
  assert.equal((await lake.get('/api/finance/summary')).body.billed, 0);
});

test('simulator completes an STK push on its own', async () => {
  const b = await bursar();
  const learner = (await b.get('/api/finance/learners?filter=owing')).body[0];
  process.env.MPESA_SIM_DELAY_MS = '50';
  try {
    const stk = await b.post('/api/finance/mpesa/stk', { studentId: learner.id, amount: 700, phone: '0722111222' });
    assert.equal(stk.status, 201);
    let status = 'pending';
    for (let i = 0; i < 40 && status === 'pending'; i++) {
      await new Promise((r) => setTimeout(r, 50));
      status = (await b.get(`/api/finance/payments/${stk.body.id}`)).body.status;
    }
    assert.equal(status, 'confirmed');
  } finally {
    process.env.MPESA_SIM_DELAY_MS = '600000';
  }
});
