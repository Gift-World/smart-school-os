import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { localDate } from '../src/core/lib/time.js';
import { setReceiptReader, validateReceipt } from '../src/operations/finance/receipt-reader.js';

let app: App;
let school: string;
let driver: Client;
let bursar: Client;
const sys = (sql: string, params: unknown[] = []) => withSystem((tx) => tx.query<any>(sql, params));
const signIn = (email: string) => new Client(app).login(email);
let n = 0;
/** Every photo is different unless a test asks for the same one. */
const photo = (seed = ++n) => `data:image/jpeg;base64,${Buffer.alloc(3000, seed).toString('base64')}`;
const good = () => ({ amount: 6500, payee: 'Rubis Kahawa', spentOn: localDate(), category: 'Transport & fuel', litres: 36.1, vehicleReg: 'KDA 123A', odometer: 84210, paidFrom: 'own' });

before(async () => {
  app = await setup();
  school = (await idOf(`select id from institutions where name = 'Mwangaza Comprehensive School'`))!;
  const email = (await sys(`select u.email from users u join memberships m on m.user_id = u.id join roles r on r.id = m.role_id where r.institution_id = $1 and 'transport.operate' = any(r.permissions) and not 'finance.manage' = any(r.permissions) limit 1`, [school])).rows[0].email;
  driver = await signIn(email);
  bursar = await signIn('bursar@mwangaza.test');
  setReceiptReader(null);
});
after(() => setReceiptReader(undefined));

test('driver photographs fuel, AI fills the form, bursar approves, the photo stays with the expense', async () => {
  setReceiptReader({ name: 'mock', read: async () => ({ payee: 'Rubis Kahawa', amount: '6,500.00', date: localDate(), receiptNumber: 'R-991', category: 'Transport & fuel', method: 'mpesa', items: 'Diesel', litres: 36.1, vehicleReg: 'kda 123a', odometer: null, confidence: 0.94, looksEdited: false, unreadable: false, warnings: [] }) });
  const up = await driver.post('/api/finance/receipts', { image: photo() });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.amount, 6500);
  assert.equal(up.body.vehicleReg, 'KDA 123A');
  assert.equal(up.body.status, 'draft');
  const id = up.body.id;
  assert.ok(!(await bursar.get('/api/finance/receipts')).body.receipts.some((r: any) => r.id === id), 'a draft is the sender’s alone');
  const sent = await driver.post(`/api/finance/receipts/${id}/send`, { paidFrom: 'own' });
  assert.equal(sent.body.status, 'pending', JSON.stringify(sent.body));
  setReceiptReader(null);

  const today = await bursar.get('/api/today');
  assert.deepEqual(today.body.failed, []);
  assert.ok(today.body.cards.some((c: any) => c.kind === 'receipts'), 'it is on the bursar’s Home');
  assert.equal((await bursar.get('/api/finance/receipts')).body.waiting, 1);

  const ok = await bursar.post(`/api/finance/receipts/${id}/approve`, {});
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'approved');
  assert.equal((await bursar.post(`/api/finance/receipts/${id}/approve`, {})).status, 409, 'recorded once');
  const exp = (await bursar.get('/api/finance/expenses')).body;
  const row = exp.rows.find((e: any) => e.receiptId === id);
  assert.ok(row, 'expense links to the receipt');
  assert.equal(Number(row.amount), 6500);
  const img = await app.request(`/api/finance/receipts/${id}/image`, { headers: { cookie: bursar.cookie } });
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal((await img.arrayBuffer()).byteLength, 3000);

  // Own money: owed until it is paid back, once.
  assert.equal((await driver.get('/api/finance/receipts/mine')).body.owed, 6500);
  assert.equal((await bursar.del(`/api/finance/expenses/${row.id}`)).status, 200);
  assert.equal((await driver.get(`/api/finance/receipts/${id}`)).body.status, 'pending', 'deleting the expense puts the receipt back, photo and all');
  await bursar.post(`/api/finance/receipts/${id}/approve`, {});
  assert.equal((await bursar.post(`/api/finance/receipts/${id}/repaid`, { reference: 'SGH1' })).status, 200);
  assert.equal((await bursar.post(`/api/finance/receipts/${id}/repaid`, {})).status, 409);
  assert.equal((await driver.get('/api/finance/receipts/mine')).body.owed, 0);
  const bell = (await driver.get('/api/me/notifications')).body;
  const note = (bell.items ?? bell.notifications ?? bell).find((x: any) => x.topic === 'expense');
  assert.ok(note, 'the driver is told, under Receipt and not "Payment received"');
});

test('works with no AI and when the AI fails: the photo is kept and details are typed', async () => {
  const a = await driver.post('/api/finance/receipts', { image: photo() });
  assert.equal(a.body.aiUsed, false);
  const bad = await driver.post(`/api/finance/receipts/${a.body.id}/send`, { amount: 100 });
  assert.equal(bad.status, 422);
  assert.ok(bad.body.fields.payee && bad.body.fields.category && bad.body.fields.spentOn);
  assert.equal((await driver.post(`/api/finance/receipts/${a.body.id}/send`, { ...good(), spentOn: '2099-01-01' })).status, 422);
  setReceiptReader({ name: 'mock', read: async () => { throw new Error('offline'); } });
  const b = await driver.post('/api/finance/receipts', { image: photo() });
  setReceiptReader(null);
  assert.equal(b.status, 201);
  assert.equal(b.body.aiError, true);
  assert.equal((await driver.del(`/api/finance/receipts/${b.body.id}`)).status, 200);
  assert.equal((await driver.post('/api/finance/receipts', { image: 'data:image/gif;base64,AAAA' })).status, 422);
});

test('the same photo cannot be sent twice; a look-alike is flagged for the bursar', async () => {
  const same = photo();
  const a = await driver.post('/api/finance/receipts', { image: same });
  const copy = await driver.post('/api/finance/receipts', { image: same });
  assert.equal((await driver.post(`/api/finance/receipts/${a.body.id}/send`, { ...good(), amount: 777, payee: 'Garage' })).status, 200);
  assert.equal((await driver.post(`/api/finance/receipts/${copy.body.id}/send`, { ...good(), amount: 777, payee: 'Garage' })).status, 409);
  assert.equal((await driver.post('/api/finance/receipts', { image: same })).status, 409);
  const like = await driver.post('/api/finance/receipts', { image: photo() });
  await driver.post(`/api/finance/receipts/${like.body.id}/send`, { ...good(), amount: 777, payee: 'garage' });
  const seen = await bursar.get(`/api/finance/receipts/${like.body.id}`);
  assert.ok(seen.body.checks.some((c: any) => c.code === 'maybe_twice'), JSON.stringify(seen.body.checks));
});

test('ask, answer, reject: each side sees it', async () => {
  const a = await driver.post('/api/finance/receipts', { image: photo() });
  await driver.post(`/api/finance/receipts/${a.body.id}/send`, { ...good(), amount: 1200, payee: 'Duka' });
  assert.equal((await bursar.post(`/api/finance/receipts/${a.body.id}/ask`, { note: '' })).status, 422);
  assert.equal((await bursar.post(`/api/finance/receipts/${a.body.id}/ask`, { note: 'Which bus was this for?' })).status, 200);
  const today = await driver.get('/api/today');
  const card = today.body.cards.find((c: any) => c.kind === 'myReceipt');
  assert.equal(card?.vars.reason, 'Which bus was this for?');
  assert.equal((await driver.post(`/api/finance/receipts/${a.body.id}/send`, { note: 'The green bus' })).body.status, 'pending');
  assert.equal((await bursar.post(`/api/finance/receipts/${a.body.id}/reject`, { note: 'Not for the school' })).body.status, 'rejected');
  assert.equal((await driver.get(`/api/finance/receipts/${a.body.id}`)).body.staffNote, 'Not for the school');
});

test('nobody approves their own receipt, and other staff and parents cannot see it', async () => {
  const own = await bursar.post('/api/finance/receipts', { image: photo() });
  assert.equal((await bursar.post(`/api/finance/receipts/${own.body.id}/send`, { ...good(), amount: 333 })).status, 200);
  for (const what of ['approve', 'reject', 'ask']) assert.equal((await bursar.post(`/api/finance/receipts/${own.body.id}/${what}`, { note: 'hello' })).status, 403, what);
  const teacher = await signIn('teacher@mwangaza.test');
  for (const path of ['', '/image']) assert.equal((await teacher.get(`/api/finance/receipts/${own.body.id}${path}`)).status, 404);
  assert.equal((await teacher.get('/api/finance/receipts')).status, 403);
  assert.equal((await teacher.post(`/api/finance/receipts/${own.body.id}/approve`, {})).status, 403);
  assert.equal((await (await signIn('parent@mwangaza.test')).get('/api/finance/receipts/mine')).status, 403);
});

test('what the AI returns is never trusted as is', () => {
  const r = validateReceipt({ amount: -5, date: '12/05/2026', category: 'Bribes', method: 'gold', confidence: 9, payee: 'x'.repeat(500) }, ['Other']);
  assert.deepEqual([r.amount, r.date, r.category, r.method, r.confidence, r.payee!.length], [null, null, null, null, 1, 120]);
});

test('progress over time: staff see the class line, parents only their own child', async () => {
  const p = await signIn('parent@mwangaza.test');
  const kid = (await sys(
    `select g.student_id as id from student_guardians g join guardians gu on gu.id = g.guardian_id join users u on u.id = gu.user_id where u.email = 'parent@mwangaza.test' and exists (select 1 from assessment_results r where r.student_id = g.student_id) limit 1`,
  )).rows[0].id;
  const other = (await sys(
    `select r.student_id as id from assessment_results r join students s on s.id = r.student_id where s.institution_id = $1 and r.student_id not in (select g.student_id from student_guardians g join guardians gu on gu.id = g.guardian_id join users u on u.id = gu.user_id where u.email = 'parent@mwangaza.test') limit 1`,
    [school],
  )).rows[0].id;
  const mine = await p.get(`/api/assessments/progress/${kid}`);
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.ok(mine.body.results > 0 && mine.body.line.length > 0 && mine.body.subjects.length > 0);
  assert.ok(mine.body.line.every((x: any) => !('classAvg' in x)), 'no class comparison for families');
  assert.ok(mine.body.line.every((x: any) => x.value > 0 && x.value <= mine.body.scale.max));
  assert.ok(mine.body.subjects.every((s: any, i: number, all: any[]) => !i || all[i - 1].avgPoints >= s.avgPoints), 'strongest first');
  assert.equal((await p.get(`/api/assessments/progress/${other}`)).status, 404);
  const head = await (await signIn('principal@mwangaza.test')).get(`/api/assessments/progress/${kid}`);
  assert.equal(head.status, 200);
  assert.ok(head.body.line.some((x: any) => typeof x.classAvg === 'number'));
  assert.equal((await driver.get(`/api/assessments/progress/${kid}`)).status, 403);
});
