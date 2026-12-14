import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

process.env.MPESA_SIM_DELAY_MS = '600000'; // tests drive the callbacks themselves
process.env.APP_URL = 'https://school.example';
delete process.env.MPESA_CONSUMER_KEY; // platform keys off: simulator unless a school has its own

let app: App;
const realFetch = globalThis.fetch;
/** Every request the code sends to Safaricom (nothing leaves the test). */
const daraja: { url: string; body: any; auth: string | null }[] = [];
let oauthOk = true;
before(async () => {
  app = await setup();
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input?.url ?? input);
    if (!url.includes('safaricom.co.ke')) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    daraja.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null, auth: headers.get('authorization') });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url.includes('/oauth/')) return oauthOk ? json(200, { access_token: 'tok-123', expires_in: '3599' }) : json(400, { errorMessage: 'Invalid Credentials' });
    if (url.includes('/registerurl')) return json(200, { OriginatorCoversationID: 'x', ResponseCode: '0', ResponseDescription: 'Success' });
    if (url.includes('/stkpush/')) return json(200, { MerchantRequestID: 'm-1', CheckoutRequestID: `ws_CO_TEST_${daraja.length}`, ResponseCode: '0', CustomerMessage: 'Success. Request accepted for processing' });
    return json(404, {});
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

// One sign-in per person (sign-ins are rate limited).
const once = (email: string) => {
  let c: Promise<Client> | null = null;
  return () => (c ??= new Client(app).login(email));
};
const bursar = once('bursar@mwangaza.test');
const lakeview = once('principal@lakeview.test');
const teacherOnce = once('teacher@mwangaza.test');
const anon = () => new Client(app);
const mwangaza = () => idOf(`select id from institutions where slug like 'mwangaza%' limit 1`);
const SECRETS = { consumerKey: 'ck_live_ABCDEFGH1234', consumerSecret: 'cs_SECRET_zyxw9876', passkey: 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919' };

async function learnerOf(slug: string, offset = 0) {
  return withSystem(async (tx) =>
    (
      await tx.query<{ id: string; admission_no: string; first_name: string; last_name: string }>(
        `select s.id, s.admission_no, s.first_name, s.last_name from students s join institutions i on i.id = s.institution_id
         where i.slug like $1 and s.status = 'active' order by s.admission_no offset $2 limit 1`,
        [`${slug}%`, offset],
      )
    ).rows[0],
  );
}
async function guardianName(studentId: string) {
  return withSystem(async (tx) => (await tx.query<{ n: string }>(`select g.full_name as n from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 limit 1`, [studentId])).rows[0]?.n);
}
const c2b = (o: Record<string, unknown>) => ({
  TransactionType: 'Pay Bill', TransID: 'TLA0000001', TransTime: '20261208101530', TransAmount: '5000', BusinessShortCode: '522522',
  BillRefNumber: '', OrgAccountBalance: '125000.00', MSISDN: '2547 ***** 126', FirstName: 'JANE', MiddleName: '', LastName: 'DOE', ...o,
});
const tokenFrom = (url: string) => url.match(/\/c2b\/([^/]+)\//)![1];
let mwToken = '';

test('simulator keeps working without any keys', async () => {
  const b = await bursar();
  const s = await b.get('/api/finance/mpesa/settings');
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.mode, 'simulator');
  assert.equal((await b.get('/api/finance/options')).body.mpesa, 'simulator');
  const learner = (await b.get('/api/finance/learners?filter=owing')).body[0];
  const stk = await b.post('/api/finance/mpesa/stk', { studentId: learner.id, amount: 500, phone: '0712345678' });
  assert.equal(stk.status, 201, JSON.stringify(stk.body));
  assert.equal(stk.body.mode, 'simulator');
  assert.match(stk.body.checkoutRequestId, /^ws_CO_SIM_/);
  assert.equal(daraja.length, 0, 'no call to Safaricom');
  // Demo Paybill payment goes through the real confirmation path.
  const l = await learnerOf('mwangaza', 3);
  const sim = await b.post('/api/finance/mpesa/simulate-c2b', { account: `adm ${l.admission_no}`, amount: 1500 });
  assert.equal(sim.status, 201, JSON.stringify(sim.body));
  assert.equal(sim.body.matched, true);
});

test('per-school settings: secrets encrypted, never returned; other schools cannot read or change them', async () => {
  const b = await bursar();
  const teacher = await teacherOnce();
  assert.equal((await teacher.put('/api/finance/mpesa/settings', { shortcode: '522522', shortcodeType: 'paybill', environment: 'sandbox' })).status, 403);
  const bad = await b.put('/api/finance/mpesa/settings', { shortcode: '12', shortcodeType: 'paybill', environment: 'sandbox' });
  assert.equal(bad.status, 422);
  const r = await b.put('/api/finance/mpesa/settings', { shortcode: '522522', shortcodeType: 'paybill', environment: 'sandbox', ...SECRETS });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const text = JSON.stringify(r.body) + JSON.stringify((await b.get('/api/finance/mpesa/settings')).body);
  for (const v of Object.values(SECRETS)) assert.ok(!text.includes(v), 'secret never sent back');
  assert.deepEqual(r.body.consumerKey, { set: true, last4: '1234' });
  assert.deepEqual(r.body.passkey, { set: true, last4: 'c919' });
  assert.equal(r.body.complete, true);
  assert.equal(r.body.mode, 'school');
  assert.match(r.body.urls.confirmation, /^https:\/\/school\.example\/api\/finance\/c2b\/[A-Za-z0-9_-]{30,}\/confirmation$/);
  assert.ok(!/mpesa|safaricom/i.test(r.body.urls.confirmation + r.body.urls.validation + r.body.urls.stk), 'Daraja refuses these words in URLs');
  // At rest: ciphertext only, token stored as a hash.
  const mw = await mwangaza();
  const row = await withSystem(async (tx) => (await tx.query<any>(`select * from mpesa_settings where institution_id = $1`, [mw])).rows[0]);
  const stored = JSON.stringify(row);
  for (const v of Object.values(SECRETS)) assert.ok(!stored.includes(v), 'no plaintext secret in the database');
  assert.match(row.consumer_key_enc, /^v1\./);
  assert.equal(row.callback_token_hash.length, 64);
  // Saving again without secrets keeps them.
  const again = await b.put('/api/finance/mpesa/settings', { shortcode: '522522', shortcodeType: 'paybill', environment: 'sandbox', rejectUnknownAccounts: false });
  assert.deepEqual(again.body.consumerSecret, { set: true, last4: '9876' });
  assert.equal(again.body.urls.confirmation, r.body.urls.confirmation, 'token is stable');
  mwToken = tokenFrom(r.body.urls.confirmation);
  // Another school sees only its own (empty) settings, and saving its own leaves ours alone.
  const lake = await lakeview();
  const theirs = await lake.get('/api/finance/mpesa/settings');
  assert.equal(theirs.status, 200, JSON.stringify(theirs.body));
  assert.equal(theirs.body.shortcode, null);
  const lr = await lake.put('/api/finance/mpesa/settings', { shortcode: '600111', shortcodeType: 'till', storeNumber: '600100', environment: 'sandbox', ...SECRETS, consumerKey: 'lake_key_0000' });
  assert.equal(lr.status, 200, JSON.stringify(lr.body));
  assert.equal((await b.get('/api/finance/mpesa/settings')).body.shortcode, '522522');
  assert.notEqual(tokenFrom(lr.body.urls.confirmation), mwToken);
  assert.equal((await b.get('/api/finance/options')).body.paybill, '522522');
});

test('test connection and register payment alerts call Daraja with the school keys', async () => {
  const b = await bursar();
  daraja.length = 0;
  oauthOk = false;
  const fail = await b.post('/api/finance/mpesa/settings/test');
  assert.equal(fail.status, 200);
  assert.equal(fail.body.ok, false);
  assert.match(fail.body.message, /did not accept the consumer key or secret/);
  oauthOk = true;
  const ok = await b.post('/api/finance/mpesa/settings/test');
  assert.equal(ok.body.ok, true);
  assert.equal(daraja[1].auth, `Basic ${Buffer.from(`${SECRETS.consumerKey}:${SECRETS.consumerSecret}`).toString('base64')}`);
  assert.match(daraja[1].url, /^https:\/\/sandbox\.safaricom\.co\.ke\/oauth/);
  const reg = await b.post('/api/finance/mpesa/settings/register');
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  assert.equal(reg.body.ok, true);
  assert.ok(reg.body.settings.registered.at);
  const call = daraja.find((d) => d.url.includes('/mpesa/c2b/v2/registerurl'))!;
  assert.equal(call.body.ShortCode, '522522');
  assert.equal(call.body.ResponseType, 'Completed');
  assert.equal(call.body.ConfirmationURL, `https://school.example/api/finance/c2b/${mwToken}/confirmation`);
  assert.equal(call.body.ValidationURL, `https://school.example/api/finance/c2b/${mwToken}/validation`);
  const mw = await mwangaza();
  const trail = await withSystem(async (tx) => (await tx.query(`select action from audit_log where action like 'mpesa.%' and institution_id = $1`, [mw])).rows.map((r: any) => r.action));
  assert.ok(trail.includes('mpesa.settings_updated') && trail.includes('mpesa.connection_tested') && trail.includes('mpesa.urls_registered'));
});

test('C2B confirmation: token checked, matched by admission number, idempotent on TransID, raw payload kept', async () => {
  const b = await bursar();
  const l = await learnerOf('mwangaza');
  const before = (await b.get(`/api/finance/learners/${l.id}`)).body.balance;
  assert.equal((await anon().post('/api/finance/c2b/not-a-real-token-at-all-xyz/confirmation', c2b({}))).status, 403);
  const g = (await guardianName(l.id)) ?? `${l.first_name} ${l.last_name}`;
  const [first, ...rest] = g.toUpperCase().split(' ');
  const body = c2b({ TransID: 'TLB1000001', BillRefNumber: ` ADM${l.admission_no} `, FirstName: first, LastName: rest.at(-1) ?? '' });
  const r = await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, body);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ResultCode, 0);
  // Safaricom sends it again: nothing new.
  assert.equal((await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, body)).status, 200);
  const rows = await withSystem(async (tx) => (await tx.query<any>(`select * from payments where reference = 'TLB1000001'`)).rows);
  assert.equal(rows.length, 1);
  const p = rows[0];
  assert.equal(p.status, 'confirmed');
  assert.equal(p.student_id, l.id);
  assert.equal(p.match_rule, 'admission');
  assert.equal(p.raw.MSISDN, '2547 ***** 126');
  assert.equal(p.raw.OrgAccountBalance, '125000.00');
  assert.equal(p.trans_time, '20261208101530');
  assert.equal(new Date(p.paid_at).toISOString(), '2026-12-08T07:15:30.000Z');
  assert.equal((await b.get(`/api/finance/learners/${l.id}`)).body.balance, before - 5000);
  const trail = await b.get(`/api/finance/payments/${p.id}/trail`);
  assert.equal(trail.status, 200, JSON.stringify(trail.body));
  const kinds = trail.body.events.map((e: any) => e.kind);
  assert.ok(kinds.includes('received') && kinds.includes('matched_auto') && kinds.includes('confirmed'), kinds.join());
  assert.equal(trail.body.events.find((e: any) => e.kind === 'matched_auto').data.confidence, 'high');
  assert.ok(!trail.body.flags.some((f: any) => f.code === 'payer_name'), 'guardian paid: no name flag');
  // Same code, different amount: blocked and flagged on the original.
  await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, { ...body, TransAmount: '9000' });
  const again = await b.get(`/api/finance/payments/${p.id}/trail`);
  assert.ok(again.body.flags.some((f: any) => f.code === 'duplicate_blocked'));
  assert.ok(again.body.events.some((e: any) => e.kind === 'duplicate_blocked'));
  // "#2284" style also matches.
  const hash = await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, c2b({ TransID: 'TLB1000002', BillRefNumber: `#${l.admission_no}`, TransAmount: '100' }));
  assert.equal(hash.status, 200);
  assert.equal((await idOf(`select student_id as id from payments where reference = 'TLB1000002'`)), l.id);
});

test('payer name that matches no guardian is flagged amber', async () => {
  const b = await bursar();
  const l = await learnerOf('mwangaza', 1);
  await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, c2b({ TransID: 'TLC2000001', BillRefNumber: l.admission_no, FirstName: 'QWERTY', LastName: 'ZXCVBN', TransAmount: '2000' }));
  const id = await idOf(`select id from payments where reference = 'TLC2000001'`);
  const t = await b.get(`/api/finance/payments/${id}/trail`);
  const flag = t.body.flags.find((f: any) => f.code === 'payer_name');
  assert.ok(flag, JSON.stringify(t.body.flags));
  assert.equal(flag.tone, 'warn');
  const attention = await b.get('/api/finance/checks?view=attention');
  assert.ok(attention.body.rows.some((r: any) => r.id === id));
});

test('unmatched account → needs a learner → assign issues a receipt; not ours leaves the queue', async () => {
  const b = await bursar();
  const r = await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, c2b({ TransID: 'TLD3000001', BillRefNumber: 'SCHOOL FEES', TransAmount: '3000' }));
  assert.equal(r.status, 200);
  const id = await idOf(`select id from payments where reference = 'TLD3000001'`);
  const queue = await b.get('/api/finance/checks?view=learner');
  assert.ok(queue.body.rows.some((x: any) => x.id === id && x.flags.some((f: any) => f.code === 'no_learner')));
  const l = await learnerOf('mwangaza', 2);
  const a = await b.post(`/api/finance/unmatched/${id}/assign`, { studentId: l.id });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.match(a.body.receiptNo, /^RCT-/);
  const t = await b.get(`/api/finance/payments/${id}/trail`);
  const m = t.body.events.find((e: any) => e.kind === 'matched_by_user');
  assert.equal(m.by, 'Faith Chebet Rono');
  // Another one that is not for this school.
  await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, c2b({ TransID: 'TLD3000002', BillRefNumber: 'RENT', TransAmount: '700' }));
  const other = await idOf(`select id from payments where reference = 'TLD3000002'`);
  const no = await b.post(`/api/finance/unmatched/${other}/not-ours`, { reason: 'Rent for another business' });
  assert.equal(no.status, 200, JSON.stringify(no.body));
  assert.ok(!(await b.get('/api/finance/unmatched')).body.some((x: any) => x.id === other));
  const nt = await b.get(`/api/finance/payments/${other}/trail`);
  assert.ok(nt.body.events.some((e: any) => e.kind === 'not_ours' && e.by === 'Faith Chebet Rono'));
  assert.equal((await b.post(`/api/finance/payments/${other}/restore`)).status, 200);
  assert.ok((await b.get('/api/finance/unmatched')).body.some((x: any) => x.id === other));
});

test('validation accepts everything by default; optional rejection of unknown accounts', async () => {
  const b = await bursar();
  const l = await learnerOf('mwangaza');
  const v1 = await anon().post(`/api/finance/c2b/${mwToken}/validation`, c2b({ BillRefNumber: 'nonsense' }));
  assert.equal(v1.body.ResultCode, '0');
  await b.put('/api/finance/mpesa/settings', { shortcode: '522522', shortcodeType: 'paybill', environment: 'sandbox', rejectUnknownAccounts: true });
  const v2 = await anon().post(`/api/finance/c2b/${mwToken}/validation`, c2b({ BillRefNumber: 'nonsense' }));
  assert.equal(v2.body.ResultCode, 'C2B00012');
  const v3 = await anon().post(`/api/finance/c2b/${mwToken}/validation`, c2b({ BillRefNumber: `adm ${l.admission_no}` }));
  assert.equal(v3.body.ResultCode, '0');
  await b.put('/api/finance/mpesa/settings', { shortcode: '522522', shortcodeType: 'paybill', environment: 'sandbox', rejectUnknownAccounts: false });
  assert.equal((await anon().post('/api/finance/c2b/bogus-token-bogus-token-bogus/validation', c2b({}))).status, 403);
});

test('STK push uses the school shortcode and passkey; the school callback completes it', async () => {
  const b = await bursar();
  daraja.length = 0;
  const learner = (await b.get('/api/finance/learners?filter=owing')).body[0];
  const stk = await b.post('/api/finance/mpesa/stk', { studentId: learner.id, amount: 750, phone: '0712345678' });
  assert.equal(stk.status, 201, JSON.stringify(stk.body));
  assert.equal(stk.body.mode, 'daraja');
  const call = daraja.find((d) => d.url.includes('/stkpush/'))!;
  assert.equal(call.body.BusinessShortCode, '522522');
  assert.equal(call.body.TransactionType, 'CustomerPayBillOnline');
  assert.equal(call.body.CallBackURL, `https://school.example/api/finance/c2b/${mwToken}/stk`);
  assert.equal(Buffer.from(call.body.Password, 'base64').toString(), `522522${SECRETS.passkey}${call.body.Timestamp}`);
  const cb = { Body: { stkCallback: { MerchantRequestID: 'm-1', CheckoutRequestID: stk.body.checkoutRequestId, ResultCode: 0, ResultDesc: 'OK', CallbackMetadata: { Item: [{ Name: 'Amount', Value: 750 }, { Name: 'MpesaReceiptNumber', Value: 'TLE4000001' }, { Name: 'PhoneNumber', Value: 254712345678 }] } } } };
  // Another school's token cannot complete our payment.
  const lakeToken = tokenFrom((await (await lakeview()).get('/api/finance/mpesa/settings')).body.urls.stk);
  await anon().post(`/api/finance/c2b/${lakeToken}/stk`, cb);
  assert.equal((await b.get(`/api/finance/payments/${stk.body.id}`)).body.status, 'pending');
  const ok = await anon().post(`/api/finance/c2b/${mwToken}/stk`, cb);
  assert.equal(ok.status, 200);
  const paid = await b.get(`/api/finance/payments/${stk.body.id}`);
  assert.equal(paid.body.status, 'confirmed');
  assert.equal(paid.body.reference, 'TLE4000001');
  // Parent "Pay now" keeps working through the same path.
  const parent = await new Client(app).login('parent@mwangaza.test');
  const kid = (await parent.get('/api/finance/my/children')).body.children[0];
  const ps = await parent.post(`/api/finance/my/children/${kid.id}/mpesa`, { amount: 100, phone: '0711222333' });
  assert.equal(ps.status, 201, JSON.stringify(ps.body));
  assert.equal(ps.body.mode, 'daraja');
});

test("tenant isolation: one school's callback token cannot post into another school", async () => {
  const lake = await lakeview();
  const lakeToken = tokenFrom((await lake.get('/api/finance/mpesa/settings')).body.urls.confirmation);
  const mwLearner = await learnerOf('mwangaza');
  const r = await anon().post(`/api/finance/c2b/${lakeToken}/confirmation`, c2b({ TransID: 'TLF5000001', BillRefNumber: mwLearner.admission_no, TransAmount: '4321' }));
  assert.equal(r.status, 200);
  const row = await withSystem(async (tx) => (await tx.query<any>(`select p.status, p.student_id, i.slug from payments p join institutions i on i.id = p.institution_id where reference = 'TLF5000001'`)).rows[0]);
  assert.ok(row.slug.startsWith('lakeview'), row.slug);
  assert.ok(row.student_id === null || row.student_id !== mwLearner.id, 'never credited to the other school\'s learner');
  const b = await bursar();
  assert.ok(!(await b.get('/api/finance/checks?view=learner')).body.rows.some((x: any) => x.reference === 'TLF5000001'));
  const lakeId = await idOf(`select id from payments where reference = 'TLF5000001'`);
  assert.equal((await b.get(`/api/finance/payments/${lakeId}/trail`)).status, 404);
  assert.equal((await b.post(`/api/finance/payments/${lakeId}/check`)).status, 404);
});

test('daily reconciliation: missing, not in statement, amount mismatch; totals', async () => {
  const b = await bursar();
  const l = await learnerOf('mwangaza', 4);
  // Two payments received today through Paybill.
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const nairobi = new Date(now.getTime() + 3 * 3600_000);
  const stamp = `${nairobi.getUTCFullYear()}${p(nairobi.getUTCMonth() + 1)}${p(nairobi.getUTCDate())}0805${p(now.getUTCSeconds())}`;
  const day = `${nairobi.getUTCFullYear()}-${p(nairobi.getUTCMonth() + 1)}-${p(nairobi.getUTCDate())}`;
  await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, c2b({ TransID: 'TLG6000001', TransTime: stamp, BillRefNumber: l.admission_no, TransAmount: '1000' }));
  await anon().post(`/api/finance/c2b/${mwToken}/confirmation`, c2b({ TransID: 'TLG6000002', TransTime: stamp, BillRefNumber: l.admission_no, TransAmount: '2000' }));
  const statement = [
    { receipt: 'TLG6000001', time: `${day} 08:05:10`, amount: '1,000.00', account: l.admission_no, payer: '2547***126 - JANE DOE', status: 'Completed' },
    { receipt: 'TLG6000002', time: `${day} 08:05:10`, amount: '2500', account: l.admission_no, payer: '2547***126 - JANE DOE', status: 'Completed' },
    { receipt: 'TLG6000003', time: `${day} 09:00:00`, amount: '800', account: `ADM ${l.admission_no}`, payer: '2547***999 - JOHN DOE', status: 'Completed' },
    { receipt: 'TLG6000004', time: `${day} 09:10:00`, amount: '0', account: '', payer: '', status: 'Completed' },
  ];
  const r = await b.post('/api/finance/mpesa/reconcile', { rows: statement });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = (code: string) => r.body.rows.find((x: any) => x.receipt === code);
  assert.equal(by('TLG6000001').result, 'ok');
  assert.equal(by('TLG6000002').result, 'amount_mismatch');
  assert.equal(by('TLG6000003').result, 'missing');
  assert.equal(by('TLG6000003').learner.id, l.id, 'suggested by the same matching');
  assert.equal(r.body.skipped, 1);
  assert.equal(r.body.totals.statement, 4300);
  // Anything else received today by M-Pesa that is not on the statement is flagged.
  assert.ok(r.body.totals.notInStatement >= 1);
  const flagged = r.body.notInStatement[0].id;
  const ft = await b.get(`/api/finance/payments/${flagged}/trail`);
  assert.ok(ft.body.flags.some((f: any) => f.code === 'not_in_statement'));
  const mismatch = await b.get(`/api/finance/payments/${by('TLG6000002').paymentId}/trail`);
  assert.ok(mismatch.body.flags.some((f: any) => f.code === 'amount_mismatch' && f.data.statement === 2500));
  // Record the missing line.
  const rec = await b.post('/api/finance/mpesa/reconcile/record', { rows: [statement[2]] });
  assert.equal(rec.status, 201, JSON.stringify(rec.body));
  assert.equal(rec.body.recorded, 1);
  assert.equal(rec.body.matched, 1);
  const row = await withSystem(async (tx) => (await tx.query<any>(`select status, student_id, statement_status from payments where reference = 'TLG6000003'`)).rows[0]);
  assert.deepEqual(row, { status: 'confirmed', student_id: l.id, statement_status: 'ok' });
  const again = await b.post('/api/finance/mpesa/reconcile', { rows: statement });
  assert.equal(again.body.rows.find((x: any) => x.receipt === 'TLG6000003').result, 'ok');
});

test('mark as checked: one, and all shown for a day, recorded in the audit log', async () => {
  const b = await bursar();
  const id = await idOf(`select id from payments where reference = 'TLB1000001'`);
  const r = await b.post(`/api/finance/payments/${id}/check`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.payment.checkedBy, 'Faith Chebet Rono');
  assert.ok(r.body.events.some((e: any) => e.kind === 'checked' && e.by === 'Faith Chebet Rono'));
  assert.equal((await b.post(`/api/finance/payments/${id}/check`)).status, 409);
  const teacher = await teacherOnce();
  assert.equal((await teacher.post(`/api/finance/payments/${id}/check`)).status, 403);
  const day = await b.get('/api/finance/checks?view=day&date=2026-12-08');
  assert.equal(day.status, 200);
  const ids = day.body.rows.filter((x: any) => !x.checkedAt && x.status === 'confirmed').map((x: any) => x.id);
  assert.ok(ids.length >= 1);
  const all = await b.post('/api/finance/checks/check-all', { ids, date: '2026-12-08' });
  assert.equal(all.body.checked, ids.length);
  const audits = await withSystem(async (tx) => (await tx.query<any>(`select count(*)::int as n from audit_log where action = 'payment.checked' and entity_id = any($1::text[])`, [ids])).rows[0].n);
  assert.equal(audits, ids.length);
  // A manual duplicate attempt is blocked and shows on the original.
  const l = await learnerOf('mwangaza');
  const dup = await b.post('/api/finance/payments', { studentId: l.id, amount: 100, method: 'mpesa', reference: 'TLB1000002' });
  assert.equal(dup.status, 409);
  const t = await b.get(`/api/finance/payments/${await idOf(`select id from payments where reference = 'TLB1000002'`)}/trail`);
  assert.ok(t.body.flags.some((f: any) => f.code === 'duplicate_blocked'));
});
