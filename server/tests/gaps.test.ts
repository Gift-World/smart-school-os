import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

process.env.MPESA_CALLBACK_SECRET = 'test-callback-secret';
process.env.MPESA_SIM_DELAY_MS = '600000';
process.env.BILLING_SIM_DELAY_MS = '0'; // subscription STK simulations settle on the first status poll

let app: App;
before(async () => {
  app = await setup();
});

const login = (email: string) => new Client(app).login(email);
const mwangaza = () => idOf(`select id from institutions where slug like 'mwangaza%' limit 1`);
const learners = async (n: number) => {
  const inst = await mwangaza();
  return withSystem(async (tx) => (await tx.query<{ id: string }>(`select id from students where institution_id = $1 and status = 'active' order by admission_no limit $2`, [inst, n])).rows.map((r) => r.id));
};
const sumStatement = (rows: any[]) => rows.reduce((s, r) => s + r.debit - r.credit, 0);

// ═════════════ Payment reversals & refunds
test('reversal: statement keeps payment and reversal, balance and summary update', async () => {
  const b = await login('bursar@mwangaza.test');
  const [sid] = await learners(1);
  const before = (await b.get(`/api/finance/learners/${sid}`)).body;
  const sumBefore = (await b.get('/api/finance/summary')).body;
  const pay = await b.post('/api/finance/payments', { studentId: sid, amount: 4321, method: 'cheque', reference: 'CHQ-REV-001' });
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  assert.equal(pay.body.balance, before.balance - 4321);

  const rev = await b.post(`/api/finance/payments/${pay.body.id}/reverse`, { reasonCode: 'bounced_cheque', reason: 'Cheque returned unpaid by the bank' });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  assert.match(rev.body.reversalNo, /^REV-\d{4}-\d{5}$/);
  assert.equal(rev.body.balance, before.balance);

  const after = (await b.get(`/api/finance/learners/${sid}`)).body;
  assert.equal(after.balance, before.balance);
  assert.equal(after.statement.length, before.statement.length + 2, 'payment and reversal both on the statement');
  const payRow = after.statement.find((r: any) => r.id === pay.body.id);
  assert.ok(payRow?.reversed, 'payment row marked reversed');
  assert.ok(after.statement.some((r: any) => r.kind === 'reversal' && r.debit === 4321));
  assert.equal(Math.round(sumStatement(after.statement) * 100) / 100, after.balance, 'statement totals equal the balance');
  assert.equal(after.statement.at(-1).balance, after.balance);

  const receipt = await b.get(`/api/finance/payments/${pay.body.id}`);
  assert.equal(receipt.body.status, 'reversed');
  assert.equal(receipt.body.reversal.reasonLabel, 'Bounced cheque');
  assert.equal(receipt.body.canReverse, false);

  const sumAfter = (await b.get('/api/finance/summary')).body;
  assert.equal(Math.round(sumAfter.collected), Math.round(sumBefore.collected), 'collected excludes the reversed payment');
  assert.ok(sumAfter.reversed >= 1);

  // Cannot reverse twice; the same cheque number can be recorded again once it clears.
  assert.equal((await b.post(`/api/finance/payments/${pay.body.id}/reverse`, { reasonCode: 'other', reason: 'again' })).status, 409);
  const again = await b.post('/api/finance/payments', { studentId: sid, amount: 4321, method: 'cheque', reference: 'CHQ-REV-001' });
  assert.equal(again.status, 201, JSON.stringify(again.body));

  const audit = await withSystem(async (tx) => (await tx.query(`select 1 from audit_log where action = 'payment.reversed' and entity_id = $1`, [pay.body.id])).rows.length);
  assert.equal(audit, 1);
});

test('reversal: wrong learner shortcut re-records the payment for the right learner', async () => {
  const b = await login('bursar@mwangaza.test');
  const [a, c] = await learners(3).then((x) => [x[1], x[2]]);
  const balA = (await b.get(`/api/finance/learners/${a}`)).body.balance;
  const balC = (await b.get(`/api/finance/learners/${c}`)).body.balance;
  const pay = await b.post('/api/finance/payments', { studentId: a, amount: 1500, method: 'mpesa', reference: 'TLWRONG123' });
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  const missing = await b.post(`/api/finance/payments/${pay.body.id}/reverse`, { reasonCode: 'wrong_learner', reason: 'Parent used the sibling number' });
  assert.equal(missing.status, 422);
  const rev = await b.post(`/api/finance/payments/${pay.body.id}/reverse`, { reasonCode: 'wrong_learner', reason: 'Parent used the sibling number', reassignToStudentId: c });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  assert.ok(rev.body.newPayment?.receiptNo);
  assert.equal((await b.get(`/api/finance/learners/${a}`)).body.balance, balA);
  assert.equal((await b.get(`/api/finance/learners/${c}`)).body.balance, balC - 1500);
});

test('reversal: permissions and optional second approver', async () => {
  const b = await login('bursar@mwangaza.test');
  const p = await login('principal@mwangaza.test');
  const t = await login('teacher@mwangaza.test');
  const d = await login('deputy@mwangaza.test');
  const [, , , sid] = await learners(4);
  const pay = await b.post('/api/finance/payments', { studentId: sid, amount: 800, method: 'cash' });
  assert.equal(pay.status, 201);
  for (const who of [t, d]) assert.equal((await who.post(`/api/finance/payments/${pay.body.id}/reverse`, { reasonCode: 'other', reason: 'not allowed' })).status, 403);
  assert.equal((await d.put('/api/finance/settings', { reversalNeedsApproval: true })).status, 403);

  assert.equal((await b.put('/api/finance/settings', { reversalNeedsApproval: true })).status, 200);
  const balBefore = (await b.get(`/api/finance/learners/${sid}`)).body.balance;
  const req = await b.post(`/api/finance/payments/${pay.body.id}/reverse`, { reasonCode: 'data_entry', reason: 'Recorded against the wrong day' });
  assert.equal(req.status, 202, JSON.stringify(req.body));
  assert.equal((await b.get(`/api/finance/learners/${sid}`)).body.balance, balBefore, 'pending reversal does not move the balance');
  assert.equal((await b.post(`/api/finance/reversals/${req.body.id}/approve`, {})).status, 403, 'requester cannot approve');
  const list = await p.get('/api/finance/reversals?status=pending');
  assert.ok(list.body.reversals.find((r: any) => r.id === req.body.id)?.canDecide);
  const ok = await p.post(`/api/finance/reversals/${req.body.id}/approve`, { note: 'Checked the cash book' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await b.get(`/api/finance/learners/${sid}`)).body.balance, balBefore + 800);
  assert.equal((await b.put('/api/finance/settings', { reversalNeedsApproval: false })).status, 200);
});

test('refund of a credit balance is an outgoing movement on the statement', async () => {
  const b = await login('bursar@mwangaza.test');
  const t = await login('teacher@mwangaza.test');
  const [, , , , sid] = await learners(5);
  const start = (await b.get(`/api/finance/learners/${sid}`)).body;
  // Overpay to create a credit of 2,000.
  const over = Math.max(0, start.balance) + 2000;
  assert.equal((await b.post('/api/finance/payments', { studentId: sid, amount: over, method: 'bank', reference: 'BNK-OVER-77' })).status, 201);
  const credit = (await b.get(`/api/finance/learners/${sid}`)).body;
  assert.equal(credit.balance, Math.min(start.balance, 0) - 2000);
  assert.equal((await t.post(`/api/finance/learners/${sid}/refunds`, { amount: 500, method: 'cash', reason: 'Not allowed' })).status, 403);
  const tooMuch = await b.post(`/api/finance/learners/${sid}/refunds`, { amount: -credit.balance + 1, method: 'cash', reason: 'Too much' });
  assert.equal(tooMuch.status, 422);
  assert.equal((await b.post(`/api/finance/learners/${sid}/refunds`, { amount: 500, method: 'mpesa', reason: 'Leaving school' })).status, 422, 'reference required');
  const r = await b.post(`/api/finance/learners/${sid}/refunds`, { amount: 2000, method: 'mpesa', reference: 'TLREFUND01', paidTo: 'Parent', reason: 'Learner transferred out' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.refundNo, /^RFD-\d{4}-\d{5}$/);
  const after = (await b.get(`/api/finance/learners/${sid}`)).body;
  assert.equal(after.balance, credit.balance + 2000);
  assert.ok(after.statement.some((x: any) => x.kind === 'refund' && x.debit === 2000));
  assert.equal(Math.round(sumStatement(after.statement) * 100) / 100, after.balance);
  assert.equal(after.refunds.length, 1);
});

// ═════════════ Owlbrain subscription payments
test('subscription: term invoice from plan prices, M-Pesa payment activates the plan', async () => {
  const p = await login('principal@mwangaza.test');
  const bursar = await login('bursar@mwangaza.test');
  const inst = await mwangaza();
  await withSystem((tx) => tx.query(`update subscriptions set status = 'trialing', trial_ends_at = now() - interval '3 days', current_period_end = now() - interval '3 days' where institution_id = $1`, [inst]));

  const status = await bursar.get('/api/billing/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.state, 'grace');
  assert.equal(status.body.graceDaysLeft, 11);
  assert.equal(status.body.exportAlwaysAvailable, true);
  const subRow = await withSystem(async (tx) => (await tx.query(`select status from subscriptions where institution_id = $1`, [inst])).rows[0]);
  assert.equal(subRow.status, 'past_due');

  assert.equal((await bursar.post('/api/billing/invoices/current')).status, 403, 'billing.manage only');
  const inv = await p.post('/api/billing/invoices/current');
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  assert.match(inv.body.invoice.invoiceNo, /^EDU-\d{4}-\d{6}$/);
  assert.ok(inv.body.invoice.amount > 0);
  assert.equal((await p.post('/api/billing/invoices/current')).status, 200, 'one invoice per term');

  assert.equal((await bursar.post(`/api/billing/invoices/${inv.body.id}/pay`, { phone: '0712345678' })).status, 403);
  assert.equal((await p.post(`/api/billing/invoices/${inv.body.id}/pay`, { phone: '12345' })).status, 422);
  const pay = await p.post(`/api/billing/invoices/${inv.body.id}/pay`, { phone: '0712345678' });
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  const done = await p.get(`/api/billing/payments/${pay.body.id}`);
  assert.equal(done.body.status, 'confirmed', JSON.stringify(done.body));
  assert.match(done.body.receiptNo, /^EDR-/);
  assert.equal(done.body.subscriptionStatus, 'active');
  const billing = (await p.get('/api/billing')).body;
  assert.equal(billing.billingState.state, 'ok');
  assert.equal(billing.invoices[0].status, 'paid');
  assert.ok(billing.invoices[0].receipt?.receiptNo);
  assert.equal((await p.post(`/api/billing/invoices/${inv.body.id}/pay`, { phone: '0712345678' })).status, 409, 'already paid');
  // Fee tables untouched: subscription money never lands in payments.
  const leaked = await withSystem(async (tx) => (await tx.query(`select 1 from payments where reference like 'TE%' and phone = '254712345678' and amount = $1`, [inv.body.invoice.amount])).rows.length);
  assert.equal(leaked, 0);
  // Tenants cannot write subscription rows directly (RLS + revoked grants) — checked through the callback token too.
  assert.equal((await new Client(app).post('/api/billing/mpesa/callback/wrong', { Body: { stkCallback: { CheckoutRequestID: 'x' } } })).status, 403);
});

test('subscription: cancelled STK leaves the invoice open; beyond grace is a read-only warning', async () => {
  const p = await login('principal@mwangaza.test');
  const inst = await mwangaza();
  await withSystem(async (tx) => {
    await tx.query(`update subscription_invoices set status = 'open', due_on = current_date - 20 where institution_id = $1`, [inst]);
    await tx.query(`update subscriptions set status = 'past_due' where institution_id = $1`, [inst]);
  });
  const st = await p.get('/api/billing/status');
  assert.equal(st.body.state, 'restricted');
  assert.match(st.body.message, /exports always stay available/);
  const invId = (await p.get('/api/billing')).body.invoices[0].id;
  const pay = await p.post(`/api/billing/invoices/${invId}/pay`, { phone: '0712345000' });
  assert.equal(pay.status, 201);
  const r = await p.get(`/api/billing/payments/${pay.body.id}`);
  assert.equal(r.body.status, 'failed');
  assert.equal((await p.get('/api/billing')).body.invoices[0].status, 'open');
});

// ═════════════ Bulk report cards & rubric editor
test('bulk report cards: paged class cards with complete filter and class scoping', async () => {
  const p = await login('principal@mwangaza.test');
  const inst = await mwangaza();
  const classId = await idOf(`select c.id from classes c where c.institution_id = $1 and exists (select 1 from students s where s.class_id = c.id and s.status = 'active') order by c.name limit 1`, [inst]);
  const first = await p.get(`/api/report-cards/class?classId=${classId}&limit=5`);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(first.body.total > 0);
  assert.equal(first.body.cards.length, Math.min(5, first.body.total));
  const card = first.body.cards[0];
  assert.ok(card.school.name && card.learner.admissionNo && Array.isArray(card.areas));
  assert.equal(typeof card.complete, 'boolean');
  assert.ok('scorePct' in card.areas[0]);
  let seen = first.body.cards.length;
  let next = first.body.nextOffset;
  while (next != null) {
    const r = await p.get(`/api/report-cards/class?classId=${classId}&limit=5&offset=${next}`);
    seen += r.body.cards.length;
    next = r.body.nextOffset;
  }
  assert.equal(seen, first.body.total);
  const complete = await p.get(`/api/report-cards/class?classId=${classId}&limit=25&onlyComplete=true`);
  assert.ok(complete.body.cards.every((c: any) => c.complete));
  const parent = await login('parent@mwangaza.test');
  assert.equal((await parent.get(`/api/report-cards/class?classId=${classId}`)).status, 403);
});

test('rubric editor: ordered cut-offs, lowest at 0, managers only', async () => {
  const p = await login('principal@mwangaza.test');
  const t = await login('teacher@mwangaza.test');
  const rubrics = (await p.get('/api/assessments/rubrics')).body;
  const active = rubrics.find((r: any) => r.isActive);
  const lv = active.levels;
  const bad = await p.patch(`/api/assessments/rubrics/${active.id}`, { levels: [{ code: lv[1].code, minPercent: lv[0].minPercent + 1 }] });
  assert.equal(bad.status, 422);
  const notZero = await p.patch(`/api/assessments/rubrics/${active.id}`, { levels: [{ code: lv.at(-1).code, minPercent: 5 }] });
  assert.equal(notZero.status, 422);
  assert.equal((await t.patch(`/api/assessments/rubrics/${active.id}`, { levels: [{ code: lv[0].code, label: 'Nope' }] })).status, 403);
  const ok = await p.patch(`/api/assessments/rubrics/${active.id}`, { levels: [{ code: lv[0].code, label: 'Exceeding expectations', descriptor: 'Goes beyond, every time.', minPercent: lv[0].minPercent - 1 }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.levels[0].label, 'Exceeding expectations');
  assert.equal(ok.body.levels[0].minPercent, lv[0].minPercent - 1);
});
