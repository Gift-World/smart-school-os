import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { SMS, smsDate } from '../src/core/messaging/lang.js';
import { smsSegments } from '../src/core/messaging/templates.js';
import { emailLayout } from '../src/core/messaging/outbox.js';

let app: App;
const q = async <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);

before(async () => {
  app = await setup();
});

test('language preference: /auth/me returns it and PUT /me/language changes it', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const me = await parent.get('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.language, 'en', 'English by default');

  const r = await parent.put('/api/me/language', { language: 'sw' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.language, 'sw');
  assert.equal((await parent.get('/api/auth/me')).body.user.language, 'sw');
  // Stored on the account, so a new session sees it too.
  assert.equal((await (await new Client(app).login('parent@mwangaza.test')).get('/api/auth/me')).body.user.language, 'sw');

  assert.equal((await parent.put('/api/me/language', { language: 'fr' })).status, 422);
  assert.equal((await new Client(app).put('/api/me/language', { language: 'sw' })).status, 401);

  assert.equal((await parent.put('/api/me/language', { language: 'en' })).status, 200);
  assert.equal((await parent.get('/api/auth/me')).body.user.language, 'en');
});

test('a guardian who chose Kiswahili gets the absence alert in Kiswahili', async () => {
  const principal = await new Client(app).login('principal@mwangaza.test');
  const g8 = await idOf(`select c.id from classes c join institutions i on i.id = c.institution_id where i.slug like 'mwangaza%' and c.name = 'Grade 8 Blue'`);
  const baraka = await idOf(`select id from students where first_name = 'Baraka' and last_name = 'Odhiambo'`);
  await q(`update users set language = 'sw' where email = 'parent@mwangaza.test'`);
  try {
    const date = (await principal.get('/api/dashboard/teacher')).body?.today ?? (await q(`select to_char(now() at time zone 'Africa/Nairobi', 'YYYY-MM-DD') as d`))[0].d;
    await q(`delete from notifications where entity = 'absence_alert' and entity_id = $1`, [`${baraka}:${date}`]);
    const r = await principal.post('/api/attendance/register', { classId: g8, date, entries: [{ studentId: baraka, status: 'absent' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.guardianNotifications.queued, 1);
    const msg = (await q(`select body from notifications where entity = 'absence_alert' and entity_id = $1`, [`${baraka}:${date}`]))[0];
    assert.match(msg.body, /^Mpendwa Jane, Baraka amerekodiwa kuwa hayupo shuleni Mwangaza (leo|siku ya)/);
    assert.equal(smsSegments(msg.body).encoding, 'GSM-7', 'Kiswahili SMS stays in the cheap GSM alphabet');
  } finally {
    await q(`update users set language = 'en' where email = 'parent@mwangaza.test'`);
  }
});

test('Kiswahili SMS and email templates; English wording unchanged', () => {
  assert.equal(
    SMS.feeReminder('en', { guardian: 'Jane', learner: 'Baraka Odhiambo', balance: 'KES 5,000', admissionNo: 'A1', paybill: null, school: 'Mwangaza' }),
    "Dear Jane, a friendly reminder that Baraka Odhiambo's fee balance is KES 5,000. Use admission number A1 as the account when paying. Thank you. Mwangaza",
  );
  const sw = SMS.feeReminder('sw', { guardian: 'Jane', learner: 'Baraka Odhiambo', balance: 'KES 5,000', admissionNo: 'A1', paybill: '123456', note: 'Muhula unaanza Jumatatu.', school: 'Mwangaza' });
  assert.equal(sw, 'Mpendwa Jane, tunakukumbusha kwa heshima kwamba salio la ada la Baraka Odhiambo ni KES 5,000. Lipa kupitia M-Pesa Paybill 123456, akaunti A1. Muhula unaanza Jumatatu. Asante. Mwangaza');

  const receipt = (balance: number) => SMS.receipt('sw', { guardian: 'Jane', amount: 'KES 2,000', learner: 'Baraka Odhiambo', admissionNo: 'A1', receiptNo: 'R-1', balance, balanceText: 'KES 3,000', school: 'Mwangaza' });
  assert.match(receipt(3000), /tumepokea KES 2,000 .* Salio: KES 3,000\. Asante\./);
  assert.match(receipt(0), /Ada imelipwa kikamilifu\./);
  assert.match(SMS.receipt('en', { guardian: 'Jane', amount: 'KES 2,000', learner: 'B O', admissionNo: 'A1', receiptNo: 'R-1', balance: -50, balanceText: 'KES 50', school: 'M' }), /^Dear Jane, we have received KES 2,000 for B O \(Adm A1\)\. Receipt R-1\. Credit: KES 50\. Thank you\. M$/);

  assert.equal(smsDate('2026-12-08', '2026-12-08', 'en'), 'today (8 Dec)');
  assert.match(smsDate('2026-12-08', '2026-12-08', 'sw'), /^leo \(8 /);
  assert.match(smsDate('2026-12-07', '2026-12-08', 'sw'), /^siku ya Jumatatu 7 /);

  const mail = emailLayout({ heading: 'Habari', paragraphs: ['x'], button: { label: 'Fungua', url: 'https://example.test' }, lang: 'sw' });
  assert.match(mail.html, /Au bandika kiungo hiki/);
  assert.match(mail.html, /Imetumwa kupitia Owlbrain/);
  assert.match(emailLayout({ heading: 'Hi', paragraphs: ['x'] }).html, /Sent with Owlbrain/);
});

test('sign-up code email follows the language chosen on the page', async () => {
  const c = new Client(app);
  const r = await c.post('/api/auth/signup/send-code', { email: 'mwalimu.mkuu@shule.test', language: 'sw' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.devNote, /Barua pepe bado haijaunganishwa/);
  const en = await new Client(app).post('/api/auth/signup/send-code', { email: 'head@school.test' });
  assert.match(en.body.devNote, /^Email is not connected yet/);
});
