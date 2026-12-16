import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem, withTenant } from '../src/core/db/client.js';
import { resetThrottle } from '../src/core/identity/routes.js';
import { resetRateLimits } from '../src/core/identity/security.js';
import { setDocumentReader, validateDocument } from '../src/operations/admissions/document-reader.js';

/** Faster admissions: places, waiting list, reply dates, photos, deposits, transfers and the returning round. */
let app: App;
let mw: string;
let mwId: string;
let lakeId: string;
let year: number;
const levels: Record<string, string> = {};

before(async () => {
  process.env.MPESA_SIM_DELAY_MS = '0';
  app = await setup();
  const i = (await q(`select id, slug from institutions where slug like 'mwangaza%'`))[0];
  mw = i.slug;
  mwId = i.id;
  lakeId = (await idOf(`select id from institutions where slug like 'lakeview%'`))!;
  year = (await q(`select intake_year from admission_settings where institution_id = $1`, [mwId]))[0].intake_year;
  for (const l of await q(`select id, name from levels where institution_id = $1`, [mwId])) levels[l.name] = l.id;
});
beforeEach(() => {
  resetThrottle();
  resetRateLimits();
});
after(() => setDocumentReader(undefined));

const q = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const principal = () => new Client(app).login('principal@mwangaza.test');
const addDays = (n: number) => new Date(Date.now() + 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
let seq = 0;

function form(levelId: string, over: Record<string, any> = {}) {
  seq++;
  return {
    levelId,
    firstName: `Test${String.fromCharCode(64 + (seq % 26) + 1)}`,
    lastName: `Family${seq}`,
    gender: 'female',
    guardian: { fullName: 'Esther Wambua', phone: `07110${String(10000 + seq)}`, relationship: 'mother' },
    consents: { core_records: true, sms_notifications: true },
    ...over,
  };
}
/** Applies through the public form and returns what staff and the parent need to find it. */
async function apply(levelId: string, over: Record<string, any> = {}) {
  const f = form(levelId, over);
  const r = await new Client(app).post(`/api/public/admissions/${mw}/apply`, f);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = (await q(`select id, status from admission_applications where institution_id = $1 and reference = $2`, [mwId, r.body.reference]))[0];
  return { id: row.id as string, status: row.status as string, reference: r.body.reference as string, phone: f.guardian.phone as string, name: `${f.firstName} ${f.lastName}`, body: r.body };
}
/** An otherwise empty grade for one test. */
async function freshLevel(name: string, places: number | null) {
  const id = (await q(`insert into levels (institution_id, name, stage, sort_order) values ($1,$2,'junior',90) returning id`, [mwId, name]))[0].id as string;
  await q(`update admission_settings set level_ids = level_ids || $2::uuid where institution_id = $1`, [mwId, id]);
  const p = await principal();
  const r = await p.put('/api/admissions/places', { intakeYear: year, places: [{ levelId: id, places }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return id;
}
const publicLevel = async (id: string) => (await new Client(app).get(`/api/public/admissions/${mw}`)).body.levels.find((l: any) => l.id === id);
const offer = (c: Client, id: string, extra: object = {}) => c.post(`/api/admissions/applications/${id}/status`, { status: 'offered', ...extra });

// A tiny but real JPEG header followed by padding.
const jpeg = (bytes = 600) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(bytes, 7)]).toString('base64')}`;

test('seed: places, a waiting list with a free place, offers ending, and a returning round', async () => {
  const p = await principal();
  const desk = await p.get('/api/admissions/desk');
  assert.equal(desk.status, 200, JSON.stringify(desk.body));
  assert.equal(desk.body.available, true);
  assert.ok(desk.body.newToReview >= 1);
  assert.ok(desk.body.offersEnding.length >= 1, 'an offer ends soon');
  assert.ok(desk.body.offersExpired.length >= 1, 'an offer has ended');
  assert.ok(desk.body.freePlaces.length >= 1, 'a place is free for someone waiting');
  const r = await p.get('/api/admissions/returning');
  assert.ok(r.body.round.totals.yes > 0 && r.body.round.totals.no > 0 && r.body.round.totals.waiting > 0);
});

test('places: two staff cannot give away the same last place; going over needs a clear yes', async () => {
  const level = await freshLevel('Race Grade', 1);
  const [a, b] = [await apply(level), await apply(level)];
  assert.equal((await publicLevel(level)).left, 1);
  const p1 = await principal();
  const p2 = await principal();
  const res = await Promise.all([offer(p1, a.id), offer(p2, b.id)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409], JSON.stringify(res.map((r) => r.body)));
  const lost = res[0].status === 409 ? a : b;
  const no = res.find((r) => r.status === 409)!;
  assert.match(no.body.error, /full/i);
  assert.ok(no.body.fields?.overPlaces ?? no.body.details?.overPlaces, 'the screen can ask to go over');
  assert.equal((await q(`select status from admission_applications where id = $1`, [lost.id]))[0].status, 'submitted', 'nothing half done');

  // The letter route has the same guard.
  const letter = 'We are pleased to offer your child a place at our school for next year.';
  assert.equal((await p1.post(`/api/admissions/applications/${lost.id}/offer`, { offerText: letter })).status, 409);
  const over = await p1.post(`/api/admissions/applications/${lost.id}/offer`, { offerText: letter, overPlaces: true });
  assert.equal(over.status, 200, JSON.stringify(over.body));
  assert.equal((await q(`select 1 from audit_log where action = 'admission.over_places' and entity_id = $1`, [lost.id])).length, 1);
  const places = (await p1.get(`/api/admissions/places?intakeYear=${year}`)).body.levels.find((l: any) => l.levelId === level);
  assert.deepEqual([places.places, places.taken, places.left], [1, 2, -1]);
  // Accepting an offer that already holds its place is never blocked.
  assert.equal((await p1.post(`/api/admissions/applications/${lost.id}/status`, { status: 'accepted' })).status, 200);
});

test('waiting list: a full grade queues new families, and a freed place goes to the first in line', async () => {
  const level = await freshLevel('Queue Grade', 1);
  const p = await principal();
  const first = await apply(level);
  assert.equal((await offer(p, first.id)).status, 200);
  assert.equal((await publicLevel(level)).left, 0);

  const w1 = await apply(level);
  const w2 = await apply(level);
  assert.equal(w1.status, 'waitlisted');
  assert.equal(w1.body.waitlisted, true);
  await q(`update admission_applications set status_changed_at = now() - interval '2 hours' where id = $1`, [w1.id]);
  const suggestion = async () => (await p.get('/api/admissions/desk')).body.freePlaces.find((f: any) => f.levelId === level);
  assert.equal(await suggestion(), undefined, 'nothing free yet');

  // Declined: the first in line is suggested, and nothing is sent by itself.
  assert.equal((await p.post(`/api/admissions/applications/${first.id}/status`, { status: 'withdrawn' })).status, 200);
  let s = await suggestion();
  assert.equal(s.next.id, w1.id);
  assert.equal(s.next.name, w1.name);
  assert.equal((await q(`select status from admission_applications where id = $1`, [w1.id]))[0].status, 'waitlisted');
  // While people wait, a new family still sees "full".
  assert.equal((await publicLevel(level)).left, 0);
  assert.equal((await offer(p, s.next.id)).status, 200);
  assert.equal(await suggestion(), undefined);

  // Expired: the same, without anyone touching the offer.
  await q(`update admission_applications set offer_reply_by = $2 where id = $1`, [w1.id, addDays(-1)]);
  s = await suggestion();
  assert.equal(s.next.id, w2.id);
  const desk = (await p.get('/api/admissions/desk')).body;
  assert.ok(desk.offersExpired.some((o: any) => o.id === w1.id));
  const detail = (await p.get(`/api/admissions/applications/${w1.id}`)).body;
  assert.equal(detail.offerExpired, true);

  // The next family takes the place, so the late one cannot simply be given more time.
  assert.equal((await offer(p, w2.id)).status, 200);
  assert.equal((await p.put(`/api/admissions/applications/${w1.id}/reply-by`, { replyBy: addDays(7) })).status, 409);
  assert.equal((await p.post(`/api/admissions/applications/${w1.id}/status`, { status: 'accepted' })).status, 409);
  assert.equal((await p.put(`/api/admissions/applications/${w1.id}/reply-by`, { replyBy: addDays(-2), overPlaces: true })).status, 422, 'not a past date');
  assert.equal((await p.put(`/api/admissions/applications/${w1.id}/reply-by`, { replyBy: addDays(7), overPlaces: true })).status, 200);
  assert.equal((await p.get(`/api/admissions/applications/${w1.id}`)).body.offerExpired, false);
});

test('offers carry a reply date in the letter and the message', async () => {
  const level = await freshLevel('Letter Grade', null);
  const p = await principal();
  const a = await apply(level);
  assert.equal((await offer(p, a.id)).status, 200);
  const d = (await p.get(`/api/admissions/applications/${a.id}`)).body;
  assert.equal(d.replyBy, addDays(14));
  const long = (iso: string) => new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  assert.ok(d.offerText.includes(long(addDays(14))));
  assert.ok(d.messages.find((m: any) => m.channel === 'sms' && m.body.includes(long(addDays(14)))), 'the SMS says by when');
  assert.equal((await p.put(`/api/admissions/applications/${a.id}/reply-by`, { replyBy: addDays(20) })).status, 200);
  assert.ok((await p.get(`/api/admissions/applications/${a.id}`)).body.offerText.includes(long(addDays(20))));
});

test('status page: needs both the number and the phone, says little, and is limited', async () => {
  const a = await apply(levels['PP1']);
  const anon = new Client(app);
  const ok = await anon.post(`/api/public/admissions/${mw}/status`, { reference: a.reference.toLowerCase(), phone: a.phone });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'submitted');
  const text = JSON.stringify(ok.body);
  for (const secret of ['Esther', 'Wambua', a.name.split(' ')[1], a.id, a.phone.slice(1)]) assert.ok(!text.includes(secret), `does not reveal ${secret}`);
  const wrongPhone = await anon.post(`/api/public/admissions/${mw}/status`, { reference: a.reference, phone: '0799999999' });
  const wrongRef = await anon.post(`/api/public/admissions/${mw}/status`, { reference: 'APP-2027-99999', phone: a.phone });
  assert.equal(wrongPhone.status, 404);
  assert.deepEqual([wrongPhone.status, wrongPhone.body.error], [wrongRef.status, wrongRef.body.error], 'the same answer either way');
  let last = 0;
  for (let i = 0; i < 14; i++) last = (await anon.post(`/api/public/admissions/${mw}/status`, { reference: a.reference, phone: '0799999999' })).status;
  assert.equal(last, 429, 'guessing phones for one application is stopped');
});

test('photos: consent first, staff only, replaced and cleaned up, and read only to fill in the form', async () => {
  const anon = new Client(app);
  const draft = 'draft-secret-'.padEnd(40, 'x');
  const url = `/api/public/admissions/${mw}/documents`;
  assert.equal((await anon.post(url, { draft, kind: 'birth_certificate', image: jpeg(), consent: false })).status, 422);
  assert.equal((await anon.post(url, { draft, kind: 'birth_certificate', image: 'data:text/html;base64,PGgxPg==', consent: true })).status, 422);
  assert.equal((await anon.post(url, { draft, kind: 'birth_certificate', image: jpeg().replace('jpeg', 'png'), consent: true })).status, 422, 'the bytes must match');
  assert.equal((await anon.post(url, { draft, kind: 'birth_certificate', image: jpeg(1_250_000), consent: true })).status, 422, 'too large');
  assert.equal((await q(`select 1 from admission_documents`)).length, 0);

  const first = await anon.post(url, { draft, kind: 'birth_certificate', image: jpeg(), consent: true });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.reading, null, 'no reader, no pre-fill');
  assert.equal((await new Client(app).get(`/api/public/admissions/${mw}`)).body.readsDocuments, false);

  setDocumentReader({ name: 'fake', read: async () => ({ firstName: 'AMINA', lastName: "ODHIAMBO", otherNames: null, dateOfBirth: '2014-05-02', gender: 'female', previousSchool: null, previousLevel: null, extra: 'ignored' }) });
  const again = await anon.post(url, { draft, kind: 'birth_certificate', image: jpeg(700), consent: true });
  assert.deepEqual([again.body.reading.firstName, again.body.reading.lastName, again.body.reading.dateOfBirth], ['Amina', 'Odhiambo', '2014-05-02']);
  assert.equal((await q(`select 1 from admission_documents`)).length, 1, 'a new photo replaces the old one');
  setDocumentReader({ name: 'broken', read: async () => { throw new Error('down'); } });
  assert.equal((await anon.post(url, { draft, kind: 'report_card', image: jpeg(), consent: true })).body.reading, null, 'a failing reader never blocks the parent');
  setDocumentReader(undefined);
  assert.equal(validateDocument({ firstName: '<script>', dateOfBirth: '2999-01-01', gender: 'x' }).firstName, null);

  // Only the browser that holds the secret can take a photo away.
  const other = await anon.post(`${url}/${first.body.id}/remove`, { draft: 'someone-else-'.padEnd(40, 'y') });
  assert.equal(other.status, 200);
  assert.equal((await q(`select 1 from admission_documents`)).length, 2);

  const a = await apply(levels['PP1'], { draft });
  const p = await principal();
  const photos = (await p.get(`/api/admissions/applications/${a.id}`)).body.photos;
  assert.deepEqual(photos.map((d: any) => d.kind), ['birth_certificate', 'report_card']);
  const img = `/api/admissions/documents/${photos[0].id}/image`;
  assert.equal((await p.get(img)).status, 200);
  assert.equal((await anon.get(img)).status, 401);
  assert.equal((await (await new Client(app).login('teacher@mwangaza.test')).get(img)).status, 403);
  assert.equal((await (await new Client(app).login('parent@mwangaza.test')).get(img)).status, 403);
  assert.equal((await (await new Client(app).login('principal@lakeview.test')).get(img)).status, 404);
  assert.equal((await anon.post(`${url}/${photos[0].id}/remove`, { draft })).status, 200);
  assert.equal((await p.get(img)).status, 200, 'a sent photo can no longer be removed from outside');

  // Four photos at most, and forms that were never sent leave nothing behind.
  const draft2 = 'another-secret-'.padEnd(40, 'z');
  for (let i = 0; i < 4; i++) assert.equal((await anon.post(url, { draft: draft2, kind: 'other', image: jpeg(), consent: true })).status, 201);
  assert.equal((await anon.post(url, { draft: draft2, kind: 'other', image: jpeg(), consent: true })).status, 422);
  await q(`update admission_documents set created_at = now() - interval '3 days' where application_id is null`);
  await p.get('/api/admissions/desk');
  assert.equal((await q(`select 1 from admission_documents where application_id is null`)).length, 0);
  assert.equal((await q(`select 1 from admission_documents where application_id = $1`, [a.id])).length, 2, 'sent photos stay');

  let last = 0;
  for (let i = 0; i < 17; i++) last = (await anon.post(url, { draft: draft2, kind: 'passport_photo', image: jpeg(), consent: true })).status;
  assert.equal(last, 429);
});

test('a deposit recorded by the office holds the place and becomes one fee payment on enrolment', async () => {
  const level = await freshLevel('Deposit Grade', 1);
  await q(`insert into classes (institution_id, level_id, name, capacity) values ($1,$2,'Deposit Grade A',40)`, [mwId, level]);
  const classId = (await idOf(`select id from classes where name = 'Deposit Grade A'`))!;
  const p = await principal();
  const a = await apply(level);
  const rec = { amount: 5000, method: 'mpesa', reference: 'tlk4h2j9qx' };
  assert.equal((await p.post(`/api/admissions/applications/${a.id}/deposit`, rec)).status, 409, 'offer first');
  assert.equal((await offer(p, a.id)).status, 200);
  assert.equal((await p.post(`/api/admissions/applications/${a.id}/deposit`, { amount: 5000, method: 'bank' })).status, 422, 'needs the slip number');
  const ok = await p.post(`/api/admissions/applications/${a.id}/deposit`, rec);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await p.post(`/api/admissions/applications/${a.id}/deposit`, rec)).status, 409, 'the same code twice');
  const pay = (await q(`select * from payments where id = $1`, [ok.body.id]))[0];
  assert.deepEqual([pay.status, pay.student_id, pay.reference, pay.account_ref], ['unmatched', null, 'TLK4H2J9QX', a.reference.replace(/-/g, '')]);

  // Finance sees the money at once, and the place is kept even after the reply date.
  const bursar = await new Client(app).login('bursar@mwangaza.test');
  assert.ok((await bursar.get('/api/finance/unmatched')).body.some((x: any) => x.id === pay.id));
  await q(`update admission_applications set offer_reply_by = $2 where id = $1`, [a.id, addDays(-3)]);
  const d = (await p.get(`/api/admissions/applications/${a.id}`)).body;
  assert.equal(d.offerExpired, false);
  assert.equal(d.place.left, 0);
  const st = await new Client(app).post(`/api/public/admissions/${mw}/status`, { reference: a.reference, phone: a.phone });
  assert.deepEqual([st.body.deposit.due, st.body.deposit.paid], [0, 5000]);

  const before = (await bursar.get('/api/finance/unmatched')).body.length;
  const [e1, e2] = await Promise.all([1, 2].map(() => p.post(`/api/admissions/applications/${a.id}/enrol`, { classId, createInvoice: false })));
  assert.deepEqual([e1.status, e2.status].sort(), [201, 409]);
  const enrolled = e1.status === 201 ? e1 : e2;
  assert.equal(enrolled.body.deposits.length, 1);
  const rows = await q(`select id, status, amount, receipt_no from payments where student_id = $1`, [enrolled.body.studentId]);
  assert.equal(rows.length, 1, 'exactly one payment');
  assert.deepEqual([rows[0].id, rows[0].status, rows[0].amount], [pay.id, 'confirmed', 5000]);
  assert.ok(rows[0].receipt_no);
  assert.equal((await bursar.get('/api/finance/unmatched')).body.length, before - 1);
  const statement = await bursar.get(`/api/finance/payments/${pay.id}/trail`);
  assert.equal(statement.status, 200);
  assert.equal(statement.body.payment.status, 'confirmed');
  for (const action of ['payment.received', 'payment.confirmed', 'payment.matched']) assert.equal((await q(`select 1 from audit_log where action = $1 and entity_id = $2`, [action, pay.id])).length, 1, action);
  assert.equal((await bursar.post(`/api/finance/unmatched/${pay.id}/assign`, { studentId: enrolled.body.studentId })).status, 409, 'cannot be used again');
});

test('a deposit paid from the phone waits without a learner, then joins the fees', async () => {
  const level = await freshLevel('Phone Deposit Grade', null);
  const p = await principal();
  const a = await apply(level);
  const anon = new Client(app);
  const who = { reference: a.reference, phone: a.phone, payPhone: '0712345678' };
  assert.equal((await anon.post(`/api/public/admissions/${mw}/deposit`, who)).status, 409, 'no offer yet');
  await offer(p, a.id);
  const st = (await anon.post(`/api/public/admissions/${mw}/status`, { reference: a.reference, phone: a.phone })).body;
  assert.deepEqual([st.deposit.due, st.deposit.byPhone], [5000, true]);
  assert.equal((await anon.post(`/api/public/admissions/${mw}/deposit`, { ...who, phone: '0799999999' })).status, 404);
  const r = await anon.post(`/api/public/admissions/${mw}/deposit`, who);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await anon.post(`/api/public/admissions/${mw}/deposit`, who)).status, 409, 'one request, or already paid');
  let paid: any;
  for (let i = 0; i < 40 && paid?.body.status !== 'paid'; i++) {
    await new Promise((f) => setTimeout(f, 50));
    paid = await anon.get(`/api/public/admissions/${mw}/deposit/${r.body.id}`);
  }
  assert.equal(paid.body.status, 'paid', JSON.stringify(paid.body));
  const row = (await q(`select status, student_id, reference from payments where id = $1`, [r.body.id]))[0];
  assert.equal(row.status, 'unmatched');
  assert.ok(row.reference);
  const cls = (await p.get(`/api/admissions/applications/${a.id}`)).body.classes[0];
  const e = await p.post(`/api/admissions/applications/${a.id}/enrol`, { classId: cls.id, createInvoice: false });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  const rows = await q(`select status, amount from payments where student_id = $1`, [e.body.studentId]);
  assert.deepEqual(rows, [{ status: 'confirmed', amount: 5000 }]);
});

test('transfer: nothing moves without consent; one use, 14 days, and no fees, notes or health', async () => {
  const p = await principal();
  const lake = await new Client(app).login('principal@lakeview.test');
  const lakeLevel = (await idOf(`select id from levels where institution_id = $1 order by sort_order limit 1`, [lakeId]))!;
  // A learner with results, whose parents have no account.
  const s = (
    await q(`select s.id, s.first_name, s.last_name from students s where s.institution_id = $1 and s.status = 'active'
       and not exists (select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id and g.user_id is not null)
       and exists (select 1 from student_guardians sg where sg.student_id = s.id) and exists (select 1 from assessment_results r where r.student_id = s.id) order by s.admission_no limit 1`, [mwId])
  )[0];
  await q(`insert into learner_health (institution_id, student_id, conditions, allergies, severe) values ($1,$2,'SecretAsthma','{SecretPeanut}',true) on conflict (student_id) do update set conditions = 'SecretAsthma', allergies = '{SecretPeanut}'`, [mwId, s.id]);

  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.post(`/api/students/${s.id}/transfer`)).status, 403);
  assert.equal((await lake.post(`/api/students/${s.id}/transfer`)).status, 404);
  const pack = await p.post(`/api/students/${s.id}/transfer`);
  assert.equal(pack.status, 201, JSON.stringify(pack.body));
  assert.equal((await p.post(`/api/students/${s.id}/transfer`)).status, 409, 'one at a time');
  assert.equal((await p.post(`/api/admissions/transfers/${pack.body.id}/code`)).status, 409, 'no consent, no code');
  assert.equal((await q(`select snapshot from transfer_packs where id = $1`, [pack.body.id]))[0].snapshot, null, 'nothing copied yet');
  assert.equal((await lake.post(`/api/admissions/transfers/${pack.body.id}/consent`, { method: 'phone', givenBy: 'Someone Else' })).status, 404);
  assert.equal((await p.post(`/api/admissions/transfers/${pack.body.id}/consent`, { method: 'signed_form', givenBy: 'Mary Parent' })).status, 200);

  const old = await p.post(`/api/admissions/transfers/${pack.body.id}/code`);
  assert.equal(old.status, 201, JSON.stringify(old.body));
  const fresh = await p.post(`/api/admissions/transfers/${pack.body.id}/code`);
  assert.match(fresh.body.code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const stored = (await q(`select code_hash, snapshot::text as snap from transfer_packs where id = $1`, [pack.body.id]))[0];
  assert.ok(!JSON.stringify(stored).includes(fresh.body.code.replace('-', '')), 'only the hash is kept');
  for (const word of ['Secret', 'fee', 'balance', 'invoice', 'discipline', 'comment', 'note']) assert.ok(!stored.snap.toLowerCase().includes(word.toLowerCase()), `the copy has no ${word}`);
  assert.equal(JSON.parse(stored.snap).health, null);

  const claim = (c: Client, code: string) => c.post('/api/admissions/transfers/claim', { code, levelId: c === p ? levels['PP1'] : lakeLevel });
  assert.equal((await claim(p, fresh.body.code)).status, 404, 'not at the same school');
  assert.equal((await claim(lake, old.body.code)).status, 404, 'a replaced code is dead');
  // RLS: before the code is used the new school sees no packs at all.
  const lakeUser = (await idOf(`select id from users where email = 'principal@lakeview.test'`))!;
  const visible = () => withTenant({ institutionId: lakeId, userId: lakeUser }, async (tx) => (await tx.query('select id from transfer_packs')).rows.length);
  assert.equal(await visible(), 0);
  await q(`update transfer_packs set expires_at = now() - interval '1 minute' where id = $1`, [pack.body.id]);
  assert.equal((await claim(lake, fresh.body.code)).status, 404, 'expired');
  assert.equal((await p.get(`/api/students/${s.id}/transfer`)).body.pack.status, 'expired');
  assert.equal((await p.post(`/api/students/${s.id}/transferred-out`)).status, 409, 'not received yet');

  const code = (await p.post(`/api/admissions/transfers/${pack.body.id}/code`)).body.code;
  const uses = await Promise.all([claim(lake, code.toLowerCase()), claim(lake, code)]);
  assert.deepEqual(uses.map((u) => u.status).sort(), [201, 404], JSON.stringify(uses.map((u) => u.body)));
  const got = uses.find((u) => u.status === 201)!;
  const d = (await lake.get(`/api/admissions/applications/${got.body.id}`)).body;
  assert.deepEqual([d.firstName, d.lastName, d.source], [s.first_name, s.last_name, 'transfer']);
  assert.ok(d.transfer.results.subjects.length > 0);
  assert.equal(d.transfer.health, null);
  assert.ok(!JSON.stringify(d).includes('Secret'));
  assert.equal(await visible(), 1);

  const after = (await p.get(`/api/students/${s.id}/transfer`)).body.pack;
  assert.equal(after.status, 'received');
  assert.match(after.receivedBy, /Lakeview/);
  assert.equal((await p.post(`/api/admissions/transfers/${pack.body.id}/cancel`)).status, 409, 'too late to stop');
  assert.equal((await p.get(`/api/students/${s.id}`)).body.status, 'active', 'leaving is a separate tap');
  assert.equal((await p.post(`/api/students/${s.id}/transferred-out`)).status, 200);
  assert.equal((await q(`select status from students where id = $1`, [s.id]))[0].status, 'transferred');
  assert.equal((await q(`select 1 from audit_log where institution_id = $1 and action = 'transfer.received' and entity_id = $2`, [mwId, s.id])).length, 1);
  assert.equal((await q(`select 1 from audit_log where institution_id = $1 and action = 'transfer.claimed'`, [lakeId])).length, 1);

  // Guessing codes is slow.
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await claim(lake, 'AAAAA-AAAAA')).status;
  assert.equal(last, 429);
});

test('transfer: a parent with an account decides in the app, and can share health details', async () => {
  const p = await principal();
  const parent = await new Client(app).login('parent@mwangaza.test');
  const kid = (
    await q(`select s.id, s.first_name from students s join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id join users u on u.id = g.user_id where u.email = 'parent@mwangaza.test' and s.status = 'active' order by s.first_name limit 1`)
  )[0];
  await q(`insert into learner_health (institution_id, student_id, allergies) values ($1,$2,'{Peanuts}') on conflict (student_id) do update set allergies = '{Peanuts}'`, [mwId, kid.id]);
  const pack = (await p.post(`/api/students/${kid.id}/transfer`)).body;
  assert.equal((await p.post(`/api/admissions/transfers/${pack.id}/consent`, { method: 'phone', givenBy: 'A Parent' })).status, 409, 'staff cannot answer for them');
  assert.deepEqual((await parent.get('/api/portal/transfers')).body.map((t: any) => [t.id, t.state]), [[pack.id, 'ask']]);

  // Another family's transfer is invisible.
  const stranger = (await q(`select s.id from students s where s.institution_id = $1 and s.status = 'active' and not exists (select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id and g.user_id is not null) limit 1`, [mwId]))[0];
  const otherPack = (await p.post(`/api/students/${stranger.id}/transfer`)).body;
  assert.equal((await parent.post(`/api/portal/transfers/${otherPack.id}/answer`, { agree: true })).status, 404);

  assert.equal((await parent.post(`/api/portal/transfers/${pack.id}/answer`, { agree: true, includeHealth: true })).status, 200);
  const code = (await p.post(`/api/admissions/transfers/${pack.id}/code`)).body.code;
  const snap = (await q(`select snapshot from transfer_packs where id = $1`, [pack.id]))[0].snapshot;
  assert.deepEqual(snap.health.allergies, ['Peanuts']);
  // The parent changes their mind: the code dies and the copy is wiped.
  assert.equal((await parent.post(`/api/portal/transfers/${pack.id}/answer`, { agree: false })).status, 200);
  assert.equal((await q(`select snapshot from transfer_packs where id = $1`, [pack.id]))[0].snapshot, null);
  const lake = await new Client(app).login('principal@lakeview.test');
  const lakeLevel = (await idOf(`select id from levels where institution_id = $1 limit 1`, [lakeId]))!;
  assert.equal((await lake.post('/api/admissions/transfers/claim', { code, levelId: lakeLevel })).status, 404);
});

test('returning: parents answer for their own child only, until the date; staff see counts and remind on purpose', async () => {
  const p = await principal();
  const parent = await new Client(app).login('parent@mwangaza.test');
  const cards = (await parent.get('/api/portal/returning')).body;
  assert.ok(cards.length >= 1 && cards.every((c: any) => c.answer === null && c.forYear === year));
  const mine = cards[0].studentId;
  const round = async () => (await p.get('/api/admissions/returning')).body.round;
  const start = (await round()).totals;
  assert.equal((await parent.put(`/api/portal/returning/${mine}`, { answer: 'yes' })).status, 200);
  assert.equal((await parent.put(`/api/portal/returning/${mine}`, { answer: 'no' })).status, 200, 'can be changed');
  assert.equal((await parent.get('/api/portal/returning')).body.find((c: any) => c.studentId === mine).answer, 'no');
  const now = await round();
  assert.deepEqual([now.totals.no, now.totals.waiting, now.totals.yes], [start.no + 1, start.waiting - 1, start.yes]);
  const other = (await idOf(`select s.id from students s where s.institution_id = $1 and s.status = 'active' and s.id <> all($2::uuid[]) limit 1`, [mwId, cards.map((c: any) => c.studentId)]))!;
  assert.equal((await parent.put(`/api/portal/returning/${other}`, { answer: 'no' })).status, 404);
  assert.equal((await parent.get('/api/admissions/returning')).status, 403);

  // The answers feed the places table as a hint.
  const hints = (await p.get(`/api/admissions/places?intakeYear=${year}`)).body.levels.filter((l: any) => l.hint);
  assert.ok(hints.length > 0);
  for (const l of hints) assert.equal(l.hint.free, Math.max(0, l.hint.seats - l.hint.movingUp));

  const sms = async () => (await q<{ n: number }>(`select count(*)::int as n from notifications where template = 'returning_reminder'`))[0].n;
  const preview = await p.post(`/api/admissions/returning/${now.id}/remind`, {});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.ok(preview.body.people > 0);
  assert.match(preview.body.samples[0].body, new RegExp(String(year)));
  assert.equal(await sms(), 0, 'looking sends nothing');
  const sent = await p.post(`/api/admissions/returning/${now.id}/remind`, { send: true });
  assert.equal(sent.body.sent, preview.body.people);
  assert.equal(await sms(), preview.body.people);
  assert.equal((await p.post(`/api/admissions/returning/${now.id}/remind`, { send: true })).status, 409, 'not twice in a day');

  // After the date the answer is final for parents.
  await q(`update returning_rounds set reply_by = current_date - 2 where id = $1`, [now.id]);
  assert.equal((await parent.put(`/api/portal/returning/${mine}`, { answer: 'yes' })).status, 409);
  assert.deepEqual((await parent.get('/api/portal/returning')).body, []);
});

test('tables: tenants are isolated and only their own admissions staff can change places', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  const level = levels['PP1'];
  assert.equal((await lake.put('/api/admissions/places', { intakeYear: year, places: [{ levelId: level, places: 5 }] })).status, 422);
  assert.ok((await lake.get(`/api/admissions/places?intakeYear=${year}`)).body.levels.every((l: any) => l.levelId !== level));
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  for (const path of ['/api/admissions/places', '/api/admissions/desk', '/api/admissions/returning']) assert.equal((await teacher.get(path)).status, 403, path);
  const lakeUser = (await idOf(`select id from users where email = 'principal@lakeview.test'`))!;
  for (const t of ['admission_places', 'admission_documents', 'admission_deposits', 'returning_rounds', 'returning_answers']) {
    const n = await withTenant({ institutionId: lakeId, userId: lakeUser }, async (tx) => (await tx.query(`select 1 from ${t} where institution_id <> $1`, [lakeId])).rows.length);
    assert.equal(n, 0, t);
  }
});
