import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { resetThrottle } from '../src/core/identity/routes.js';
import { resetRateLimits } from '../src/core/identity/security.js';

let app: App;
before(async () => {
  app = await setup();
});
beforeEach(() => {
  resetThrottle();
  resetRateLimits();
});

const q = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const slugOf = async (like: string) => (await q<{ slug: string }>(`select slug from institutions where slug like $1 limit 1`, [like]))[0].slug;
const principal = () => new Client(app).login('principal@mwangaza.test');

function form(levelId: string, over: Record<string, any> = {}) {
  return {
    levelId,
    firstName: 'Zuri',
    lastName: 'Wambua',
    gender: 'female',
    dateOfBirth: '2021-03-14',
    previousSchool: 'Little Lambs Kindergarten',
    guardian: { fullName: 'Esther Mwikali Wambua', phone: '0712 345 678', email: 'esther.wambua@example.com', relationship: 'mother' },
    documents: [{ name: 'Birth certificate', url: 'https://drive.example.com/zuri-bc.pdf' }],
    consents: { core_records: true, sms_notifications: true, parent_portal: true, photos: false },
    website: '',
    ...over,
  };
}

test('seed: every sample school has admissions open with a realistic pipeline', async () => {
  const rows = await q<{ name: string; n: number; statuses: number; interviews: number; offers: number }>(
    `select i.name, count(a.id)::int as n, count(distinct a.status)::int as statuses,
       count(*) filter (where a.status = 'interview_scheduled' and a.interview_at < now() + interval '7 days')::int as interviews,
       count(*) filter (where a.status = 'offered')::int as offers
     from admission_settings s join institutions i on i.id = s.institution_id left join admission_applications a on a.institution_id = i.id
     where s.is_open group by i.name`,
  );
  assert.ok(rows.length >= 6, `schools with admissions: ${rows.map((r) => r.name).join(', ')}`);
  for (const r of rows) {
    assert.ok(r.n >= 15 && r.n <= 30, `${r.name}: ${r.n} applications`);
    assert.ok(r.statuses >= 6, `${r.name}: spread across statuses`);
    assert.ok(r.interviews >= 1 && r.offers >= 1, `${r.name}: interviews and offers`);
  }
  const uni = await q<{ programme: string; level_name: string }>(
    `select a.programme, a.level_name from admission_applications a join institutions i on i.id = a.institution_id where i.institution_type = 'university' limit 5`,
  );
  assert.ok(uni.length && uni.every((u) => u.programme && /Year/.test(u.level_name)), 'university uses programmes and years');
  const tvet = await q<{ programme: string; level_name: string }>(`select a.programme, a.level_name from admission_applications a join institutions i on i.id = a.institution_id where i.institution_type = 'tvet' limit 5`);
  assert.ok(tvet.every((u) => u.programme && /^Level/.test(u.level_name)), 'TVET uses courses and levels');
  // Lakeview (the isolation tenant) never opened admissions.
  assert.equal((await q(`select 1 from admission_settings s join institutions i on i.id = s.institution_id where i.slug like 'lakeview%'`)).length, 0);
});

test('public apply works only where admissions are open; honeypot and validation reject', async () => {
  const anon = new Client(app);
  const mw = await slugOf('mwangaza%');
  const lake = await slugOf('lakeview%');

  const info = await anon.get(`/api/public/admissions/${mw}`);
  assert.equal(info.status, 200);
  assert.equal(info.body.open, true);
  assert.ok(info.body.levels.length >= 1);
  assert.ok(info.body.intakeYear > new Date().getFullYear() - 1);
  const levelId = info.body.levels[0].id;

  const closed = await anon.get(`/api/public/admissions/${lake}`);
  assert.equal(closed.status, 200);
  assert.equal(closed.body.open, false);
  assert.equal((await anon.get('/api/public/admissions/no-such-school')).status, 404);

  const lakeLevel = await idOf(`select l.id from levels l join institutions i on i.id = l.institution_id where i.slug = $1 limit 1`, [lake]);
  assert.equal((await anon.post(`/api/public/admissions/${lake}/apply`, form(lakeLevel!))).status, 403);

  const before = (await q<{ n: number }>(`select count(*)::int as n from admission_applications`))[0].n;
  const bot = await anon.post(`/api/public/admissions/${mw}/apply`, form(levelId, { website: 'http://spam.example' }));
  assert.equal(bot.status, 400);
  const noConsent = await anon.post(`/api/public/admissions/${mw}/apply`, form(levelId, { consents: { core_records: false, sms_notifications: true, parent_portal: false, photos: false } }));
  assert.equal(noConsent.status, 422);
  const badPhone = await anon.post(`/api/public/admissions/${mw}/apply`, form(levelId, { guardian: { fullName: 'Esther Wambua', phone: '123', relationship: 'mother' } }));
  assert.equal(badPhone.status, 422);
  const wrongLevel = await anon.post(`/api/public/admissions/${mw}/apply`, form(lakeLevel!));
  assert.equal(wrongLevel.status, 422);
  assert.equal((await q<{ n: number }>(`select count(*)::int as n from admission_applications`))[0].n, before, 'nothing created');

  const ok = await anon.post(`/api/public/admissions/${mw}/apply`, form(levelId));
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.match(ok.body.reference, /^APP-\d{4}-\d{5}$/);
  assert.equal(ok.body.confirmationSent, true);
  const row = (await q(`select a.* from admission_applications a join institutions i on i.id = a.institution_id where a.reference = $1 and i.slug = $2`, [ok.body.reference, mw]))[0];
  assert.equal(row.guardian_phone, '+254712345678');
  assert.equal(row.status, 'submitted');
  const sent = await q<{ channel: string; body: string }>(`select channel, body from notifications where entity = 'admission_application' and entity_id = $1`, [row.id]);
  assert.deepEqual(sent.map((s) => s.channel).sort(), ['email', 'sms']);
  assert.ok(sent.find((s) => s.channel === 'sms')!.body.includes(ok.body.reference));

  const dup = await anon.post(`/api/public/admissions/${mw}/apply`, form(levelId));
  assert.equal(dup.status, 409, 'same child twice');
});

test('staff pipeline: review, interview, offer, accept, then enrol creates learner + guardian', async () => {
  const p = await principal();
  const mw = await slugOf('mwangaza%');
  const info = await new Client(app).get(`/api/public/admissions/${mw}`);
  const applied = await new Client(app).post(`/api/public/admissions/${mw}/apply`, form(info.body.levels[0].id, { firstName: 'Tumaini', lastName: 'Kilonzo', guardian: { fullName: 'Paul Kilonzo Musyoka', phone: '0733 100 200', email: '', relationship: 'father' } }));
  assert.equal(applied.status, 201, JSON.stringify(applied.body));

  const list = await p.get('/api/admissions/applications?q=tumaini');
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 1);
  const id = list.body[0].id;

  const review = await p.post(`/api/admissions/applications/${id}/status`, { status: 'reviewing', note: 'Looks good' });
  assert.equal(review.status, 200, JSON.stringify(review.body));
  assert.equal((await p.post(`/api/admissions/applications/${id}/status`, { status: 'accepted' })).status, 409, 'cannot skip the offer');
  assert.equal((await p.post(`/api/admissions/applications/${id}/status`, { status: 'enrolled' })).status, 422);

  const nextWeek = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const interview = await p.post(`/api/admissions/applications/${id}/interview`, { at: `${nextWeek}T10:30`, location: 'Library', panel: 'Principal and Grade 1 teacher' });
  assert.equal(interview.status, 200, JSON.stringify(interview.body));
  assert.equal(interview.body.notified.sms, true);

  assert.equal((await p.post(`/api/admissions/applications/${id}/notes`, { body: 'Bright and confident at the interview.' })).status, 201);
  const draft = await p.get(`/api/admissions/applications/${id}/offer-draft`);
  assert.match(draft.body.text, /OFFER OF ADMISSION: TUMAINI KILONZO/);
  const offer = await p.post(`/api/admissions/applications/${id}/offer`, { offerText: draft.body.text });
  assert.equal(offer.status, 200, JSON.stringify(offer.body));
  const accepted = await p.post(`/api/admissions/applications/${id}/status`, { status: 'accepted' });
  assert.equal(accepted.status, 200);

  const detail = await p.get(`/api/admissions/applications/${id}`);
  assert.equal(detail.body.status, 'accepted');
  assert.ok(detail.body.events.some((e: any) => e.kind === 'note'));
  assert.ok(detail.body.events.some((e: any) => e.kind === 'interview'));
  assert.ok(detail.body.messages.length >= 3);
  const cls = detail.body.classes.find((c: any) => c.matchesLevel) ?? detail.body.classes[0];

  const enrol = await p.post(`/api/admissions/applications/${id}/enrol`, { classId: cls.id, createInvoice: true });
  assert.equal(enrol.status, 201, JSON.stringify(enrol.body));
  assert.ok(enrol.body.studentId);
  assert.equal(enrol.body.guardianReused, false);
  assert.ok(enrol.body.invoice || enrol.body.invoiceNote, 'invoice made or explained');

  const learner = await p.get(`/api/students/${enrol.body.studentId}`);
  assert.equal(learner.status, 200);
  assert.equal(learner.body.firstName, 'Tumaini');
  assert.equal(learner.body.guardians[0].phone, '+254733100200');
  assert.equal(learner.body.consents.find((c: any) => c.purpose === 'core_records').granted, true);
  assert.equal((await p.get(`/api/admissions/applications/${id}`)).body.status, 'enrolled');
  assert.equal((await p.post(`/api/admissions/applications/${id}/enrol`, { classId: cls.id })).status, 409, 'enrol once');

  // A sibling: the guardian already on file (same phone) is reused.
  const sib = await new Client(app).post(`/api/public/admissions/${mw}/apply`, form(info.body.levels[0].id, { firstName: 'Neema', lastName: 'Kilonzo', guardian: { fullName: 'Paul Kilonzo', phone: '+254733100200', relationship: 'father' } }));
  assert.equal(sib.status, 201);
  const sid = (await p.get('/api/admissions/applications?q=neema kilonzo')).body[0].id;
  await p.post(`/api/admissions/applications/${sid}/status`, { status: 'offered', notify: false });
  const enrol2 = await p.post(`/api/admissions/applications/${sid}/enrol`, { classId: cls.id, createInvoice: false });
  assert.equal(enrol2.status, 201, JSON.stringify(enrol2.body));
  assert.equal(enrol2.body.guardianReused, true);
  const guardians = await q(`select id from guardians where phone = '+254733100200'`);
  assert.equal(guardians.length, 1);

  const stats = await p.get('/api/admissions/stats');
  assert.equal(stats.status, 200);
  assert.ok(stats.body.total >= 15);
  assert.ok(stats.body.byStatus.enrolled >= 2);
  assert.ok(stats.body.byLevel.length >= 1);
  assert.ok(stats.body.conversionRate > 0);
  assert.ok(stats.body.avgDaysToDecision > 0);
});

test('guardian updates respect the consent given on the form', async () => {
  const p = await principal();
  const mw = await slugOf('mwangaza%');
  const info = await new Client(app).get(`/api/public/admissions/${mw}`);
  const r = await new Client(app).post(`/api/public/admissions/${mw}/apply`, form(info.body.levels[0].id, { firstName: 'Kimani', lastName: 'Gitau', guardian: { fullName: 'Ruth Gitau', phone: '0722 555 101', relationship: 'mother' }, consents: { core_records: true, sms_notifications: false, parent_portal: false, photos: false } }));
  assert.equal(r.status, 201);
  assert.equal(r.body.confirmationSent, false);
  const id = (await p.get('/api/admissions/applications?q=kimani gitau')).body[0].id;
  const moved = await p.post(`/api/admissions/applications/${id}/status`, { status: 'reviewing' });
  assert.ok(moved.body.notified.skipped);
  assert.equal((await p.post(`/api/admissions/applications/${id}/message`, { body: 'Please call the office.' })).status, 409);
  assert.equal((await q(`select 1 from notifications where entity = 'admission_application' and entity_id = $1`, [id])).length, 0);
});

test('settings: staff open and close admissions', async () => {
  const p = await principal();
  const s = await p.get('/api/admissions/settings');
  assert.equal(s.status, 200);
  assert.equal(s.body.settings.isOpen, true);
  assert.ok(s.body.publicUrl.includes('/apply/'));
  const put = await p.put('/api/admissions/settings', { ...s.body.settings, isOpen: false });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const mw = await slugOf('mwangaza%');
  assert.equal((await new Client(app).get(`/api/public/admissions/${mw}`)).body.open, false);
  assert.equal((await p.put('/api/admissions/settings', { ...s.body.settings, isOpen: true, levelIds: [] })).status, 422);
  assert.equal((await p.put('/api/admissions/settings', s.body.settings)).status, 200);
  assert.equal((await new Client(app).get(`/api/public/admissions/${mw}`)).body.open, true);
});

test('only admissions staff see the pipeline, and only their own school', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.get('/api/admissions/applications')).status, 403);
  assert.equal((await teacher.get('/api/admissions/stats')).status, 403);
  const parent = await new Client(app).login('parent@mwangaza.test');
  assert.equal((await parent.get('/api/admissions/settings')).status, 403);

  const mwApp = await idOf(`select a.id from admission_applications a join institutions i on i.id = a.institution_id where i.slug like 'mwangaza%' limit 1`);
  const lake = await new Client(app).login('principal@lakeview.test');
  const list = await lake.get('/api/admissions/applications');
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 0, 'Lakeview sees none of Mwangaza’s applicants');
  assert.equal((await lake.get(`/api/admissions/applications/${mwApp}`)).status, 404);
  assert.equal((await lake.post(`/api/admissions/applications/${mwApp}/status`, { status: 'rejected' })).status, 404);
  assert.equal((await lake.get('/api/admissions/stats')).body.total, 0);
});
