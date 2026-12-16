import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem, withTenant } from '../src/core/db/client.js';
import { resetThrottle } from '../src/core/identity/routes.js';
import { resetRateLimits } from '../src/core/identity/security.js';
import { cleanApplicants } from '../src/operations/opportunities/jobs.js';

/** Support for learners, scholarships and jobs: above all, that nothing public says who a learner is. */
let app: App;
let mw: string;
let mwId: string;
let lakeId: string;
let seeded: number;
let child: { id: string; first: string; last: string; adm: string; klass: string; level: string; guardian: string; gender: string };

const q = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const as = (who: string) => new Client(app).login(`${who}@mwangaza.test`);
const lake = async () => new Client(app).login((await q<{ email: string }>(`select u.email from users u join memberships m on m.user_id = u.id join roles r on r.id = m.role_id where m.institution_id = $1 and 'institution.manage' = any(r.permissions) limit 1`, [lakeId]))[0].email);
const anon = () => new Client(app);
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const addDays = (n: number) => new Date(Date.now() + 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);

before(async () => {
  app = await setup();
  seeded = (await q(`select count(*)::int as n from support_needs`))[0].n; // written by the ordinary seed hook
  // Part one: the database before migration 0037. Must come first, because a "ready" answer is remembered.
  await withSystem((tx) =>
    tx.exec(`drop function eduos_offer_nominations(uuid); drop function eduos_answer_nomination(uuid, boolean);
      drop table opportunity_reports, job_files, job_applications, job_openings, support_nominations, support_offers, support_receipts, support_pledges, support_needs cascade;`),
  );
  const i = (await q(`select id, slug from institutions where slug like 'mwangaza%'`))[0];
  mw = i.slug;
  mwId = i.id;
  lakeId = (await idOf(`select id from institutions where slug like 'lakeview%'`))!;
  child = (
    await q(
      `select s.id, s.first_name as first, s.last_name as last, s.admission_no as adm, s.gender, c.name as klass, l.name as level, g.full_name as guardian
       from students s join classes c on c.id = s.class_id join levels l on l.id = c.level_id join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id
       where s.institution_id = $1 and l.stage = 'upper_primary' and s.status = 'active' order by s.admission_no limit 1`,
      [mwId],
    )
  )[0];
});
beforeEach(() => {
  resetThrottle();
  resetRateLimits();
});

test('without migration 0037: lists are empty, pages say so, nothing breaks', async () => {
  const pub = await anon().get(`/api/public/opportunities?school=${mw}`);
  assert.equal(pub.status, 200);
  assert.deepEqual(pub.body, { needs: [], jobs: [], offers: [] });
  assert.equal((await anon().get('/api/public/support')).body.available, false);
  assert.equal((await anon().get('/api/public/jobs')).body.available, false);
  const p = await as('principal');
  assert.equal((await p.get('/api/support/needs')).body.available, false);
  assert.equal((await p.get('/api/support/offers')).body.available, false);
  assert.equal((await p.get('/api/jobs')).body.available, false);
  assert.equal((await p.post('/api/jobs', { title: 'Cook', employmentType: 'contract' })).status, 503);
  assert.equal((await anon().get(`/api/public/support/${mwId}`)).status, 503);
  // The rest of the app is untouched.
  assert.equal((await p.get('/api/students')).status, 200);
});

test('migration 0037 applies to that database, twice, and the demo seed passes its own privacy check', async () => {
  const sql = readFileSync(new URL('../migrations/0037_support_and_jobs.sql', import.meta.url), 'utf8');
  await withSystem((tx) => tx.exec(sql));
  await withSystem((tx) => tx.exec(sql));
  const { seedOpportunities } = await import('../src/operations/opportunities/seed.js');
  const user = async (e: string) => (await idOf(`select id from users where email = $1`, [`${e}@mwangaza.test`]))!;
  // Looked up first: the in-memory database runs one transaction at a time, so nothing may be nested.
  const users = { principal: await user('principal'), deputy: await user('deputy'), bursar: await user('bursar') };
  await withSystem((tx) => seedOpportunities(tx, { institutionId: mwId, type: 'comprehensive', schoolName: 'Mwangaza Comprehensive School', today: today(), parentChildren: [], users } as any));
  const p = await as('principal');
  const needs = (await p.get('/api/support/needs')).body;
  assert.equal(needs.available, true);
  assert.equal(needs.needs.length, 3);
  assert.equal(seeded, 3, 'the ordinary demo seed writes the same posts');
  assert.equal((await p.get('/api/jobs')).body.jobs.length, 2);
});

const need = (over: object = {}) => ({ scope: 'learner', kind: 'fees', studentId: child.id, title: 'School fees for this year', story: 'A hard-working learner who loves science.', needed: 10000, deadline: addDays(20), ...over });
const consent = () => ({ by: child.guardian, relationship: 'mother', method: 'signed_form', on: today() });

/** Nothing in `json` may point at the child. */
function assertSafe(json: unknown, where: string) {
  const s = JSON.stringify(json).toLowerCase();
  const parts = [child.id, child.first, child.last, child.adm, child.klass, ...child.guardian.split(' ').filter((w) => w.length > 3)];
  for (const x of parts) assert.ok(!new RegExp(`(^|[^a-z0-9])${x.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}([^a-z0-9]|$)`).test(s), `${where} contains "${x}"`);
  for (const k of ['studentid', 'consent', 'guardian', 'admissionno', 'classname', 'photo']) assert.ok(!s.includes(`"${k}`), `${where} has the field ${k}`);
}

test('consent: a learner need cannot be published without it, in the app or in the database', async () => {
  const p = await as('principal');
  const no = await p.post('/api/support/needs', need({ publish: true }));
  assert.equal(no.status, 422, JSON.stringify(no.body));
  assert.match(no.body.error, /must agree/);
  const draft = await p.post('/api/support/needs', need());
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  assert.equal((await anon().get(`/api/public/support/${draft.body.id}`)).status, 404, 'a draft is not public');
  await assert.rejects(() => withTenant({ institutionId: mwId, userId: '' }, (tx) => tx.query(`update support_needs set status = 'open' where id = $1`, [draft.body.id])), /support_needs_consent/);
  const future = await p.put(`/api/support/needs/${draft.body.id}`, need({ publish: true, consent: { ...consent(), on: addDays(3) } }));
  assert.equal(future.status, 422);
  const ok = await p.put(`/api/support/needs/${draft.body.id}`, need({ publish: true, consent: consent() }));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const row = (await q(`select consent_by, consent_method, consent_on::text as on, consent_recorded_by from support_needs where id = $1`, [draft.body.id]))[0];
  assert.equal(row.consent_by, child.guardian);
  assert.equal(row.consent_method, 'signed_form');
  assert.equal(row.on, today());
  assert.ok(row.consent_recorded_by);

  // The family changes its mind: gone at once.
  assert.equal((await anon().get(`/api/public/support/${draft.body.id}`)).status, 200);
  assert.equal((await p.post(`/api/support/needs/${draft.body.id}/withdraw-consent`)).status, 200);
  assert.equal((await anon().get(`/api/public/support/${draft.body.id}`)).status, 404);
  assert.ok(!(await anon().get(`/api/public/opportunities?school=${mw}`)).body.needs.some((n: any) => n.id === draft.body.id));
});

test('publishing is refused when the words say who the learner is', async () => {
  const p = await as('principal');
  const refused = async (over: object, field: string, why: RegExp) => {
    const r = await p.post('/api/support/needs', need({ publish: true, consent: consent(), ...over }));
    assert.equal(r.status, 422, `${JSON.stringify(over)} → ${JSON.stringify(r.body)}`);
    assert.match(JSON.stringify(r.body.fields[field] ?? r.body), why);
  };
  await refused({ story: `${child.first} needs help` }, 'story', /who the learner is/);
  await refused({ title: `Fees for ${child.last.toUpperCase()}'s term` }, 'title', /who the learner is/);
  const g = child.guardian.split(' ').filter((w) => w.length > 3).pop()!;
  await refused({ story: `Please speak to ${g}.` }, 'story', /who the learner is/);
  await refused({ story: `Admission ${child.adm}` }, 'story', /admission number/);
  await refused({ story: `In ${child.klass}` }, 'story', /class/);
  await refused({ story: 'Call 0712 345 678 to help' }, 'story', /phone/);
  await refused({ story: 'Call +254-712-345-678' }, 'story', /phone/);
  await refused({ story: 'See www.help.example' }, 'story', /links/);
  await refused({ story: 'Send money to paybill 123456' }, 'story', /payment/);
  await refused({ story: 'An orphan who needs help' }, 'story', /family/);
  await refused({ story: 'Ni yatima na mgonjwa' }, 'story', /health|family/);
  await refused({ story: 'Lives in a village far away' }, 'story', /where the learner lives/);
  // Another learner's full name, in a post that is not about a learner.
  const other = (await q(`select first_name || ' ' || last_name as n from students where institution_id = $1 and id <> $2 limit 1`, [mwId, child.id]))[0].n;
  const r = await p.post('/api/support/needs', { scope: 'school', kind: 'books', title: 'Books for our library', story: `Ask ${other} about it`, needed: 10, unit: 'books', publish: true });
  assert.equal(r.status, 422, JSON.stringify(r.body));
  // An edit cannot slip a name in later.
  const ok = await p.post('/api/support/needs', need({ publish: true, consent: consent() }));
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await p.put(`/api/support/needs/${ok.body.id}`, need({ consent: consent(), story: `For ${child.first}` }))).status, 422);
  assert.equal((await p.post(`/api/support/needs/${ok.body.id}/thank-you`, { text: `${child.first} says thank you` })).status, 422);
});

test('everything public about a learner is safe, and shows a wide group instead of the class', async () => {
  const p = await as('principal');
  const id = (await p.post('/api/support/needs', need({ publish: true, consent: consent() }))).body.id;
  const page = await anon().get(`/api/public/support/${id}`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assertSafe(page.body, 'the page');
  assert.match(page.body.need.who, /^A (girl|boy|learner), .+ – .+$/);
  assertSafe((await anon().get('/api/public/support')).body, 'the list');
  assertSafe((await anon().get(`/api/public/support?school=${mw}`)).body, 'the school list');
  const feed = (await anon().get(`/api/public/opportunities?school=${mw}`)).body;
  assertSafe(feed, 'the website feed');
  const item = feed.needs.find((n: any) => n.id === id);
  assert.deepEqual(Object.keys(item).sort(), ['deadline', 'id', 'kind', 'needed', 'pledged', 'received', 'summary', 'title', 'unit', 'url']);
  assert.deepEqual(Object.keys(feed.jobs[0]).sort(), ['deadline', 'id', 'kind', 'title', 'type', 'url']);
  assert.equal(item.url, `/support/${id}`);
});

test('small groups: fewer than five such learners hides girl or boy', async () => {
  const p = await as('principal');
  const stage = (await q(`select l.stage from students s join classes c on c.id = s.class_id join levels l on l.id = c.level_id where s.id = $1`, [child.id]))[0].stage;
  const same = await q<{ id: string }>(`select s.id from students s join classes c on c.id = s.class_id join levels l on l.id = c.level_id where s.institution_id = $1 and l.stage = $2 and s.gender = $3 and s.id <> $4 and s.status = 'active'`, [mwId, stage, child.gender, child.id]);
  const ids = same.slice(3).map((x) => x.id);
  await q(`update students set status = 'transferred' where id = any($1::uuid[])`, [ids]);
  try {
    const r = await p.get(`/api/support/learners?q=${encodeURIComponent(`${child.first} ${child.last}`)}`);
    const me = r.body.find((x: any) => x.id === child.id);
    assert.match(me.who, /^A learner, /, me.who);
  } finally {
    await q(`update students set status = 'active' where id = any($1::uuid[])`, [ids]);
  }
});

test('pledge: the school is told, the sponsor’s contacts stay private, received is separate from pledged', async () => {
  const p = await as('principal');
  const id = (await p.post('/api/support/needs', need({ publish: true, consent: consent() }))).body.id;
  const bad = await anon().post(`/api/public/support/${id}/pledge`, { name: 'Wema Tester', amount: 4000 });
  assert.equal(bad.status, 422, 'needs a way to reach them');
  assert.equal((await anon().post(`/api/public/support/${id}/pledge`, { name: 'Wema Tester', phone: '0722000999', amount: 99999999 })).status, 422);
  const r = await anon().post(`/api/public/support/${id}/pledge`, { name: 'Wema Tester', phone: '0722000999', email: 'wema@example.test', amount: 4000, message: 'With love' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assertSafe(r.body, 'the pledge answer');
  const note = (await q(`select n.template, n.body, u.email from notifications n join users u on u.id = n.to_user_id where n.template = 'support_pledge' and n.entity_id in (select id::text from support_pledges where need_id = $1)`, [id]));
  assert.ok(note.some((n) => n.email === 'principal@mwangaza.test') && note.some((n) => n.email === 'bursar@mwangaza.test'));
  assert.ok(!note.some((n) => n.email === 'teacher@mwangaza.test'));
  const bell = (await p.get('/api/me/notifications')).body.items.find((i: any) => i.topic === 'support');
  assert.equal(bell.link, '/app/support');

  let page = (await anon().get(`/api/public/support/${id}`)).body;
  assert.equal(page.need.pledged, 4000);
  assert.equal(page.need.received, 0);
  assert.ok(!JSON.stringify(page).includes('Wema') && !JSON.stringify(page).includes('722000999'), 'no sponsor name before the school has spoken to them');

  // The bursar puts it on the fee account through the ordinary payment path.
  const b = await as('bursar');
  const d = (await b.get(`/api/support/needs/${id}`)).body;
  const pl = d.pledges[0];
  assert.equal(pl.phone, '+254722000999');
  assert.equal(d.canRecordFees, true);
  const before = (await q(`select count(*)::int as n from payments where student_id = $1`, [child.id]))[0].n;
  assert.equal((await b.post(`/api/support/pledges/${pl.id}/receive`, { amount: 2500, on: today(), fees: { method: 'mpesa' } })).status, 422, 'needs the code');
  const rec = await b.post(`/api/support/pledges/${pl.id}/receive`, { amount: 2500, on: today(), fees: { method: 'mpesa', reference: 'TLK4H2J9QX' } });
  assert.equal(rec.status, 201, JSON.stringify(rec.body));
  assert.ok(rec.body.receiptNo);
  assert.equal((await b.post(`/api/support/pledges/${pl.id}/receive`, { amount: 2500, on: today(), fees: { method: 'mpesa', reference: 'TLK4H2J9QX' } })).status, 409, 'never twice');
  const pays = await q(`select id, amount::float8 as amount, payer_name from payments where student_id = $1 order by created_at desc`, [child.id]);
  assert.equal(pays.length, before + 1);
  assert.equal(pays[0].payer_name, 'Wema Tester');

  page = (await anon().get(`/api/public/support/${id}`)).body;
  assert.equal(page.need.pledged, 4000);
  assert.equal(page.need.received, 2500);
  assert.deepEqual(page.sponsors.names, ['Wema Tester']);

  // A payment already in Fees can be linked once, and a reversed one stops counting.
  const f = await b.post('/api/finance/payments', { studentId: child.id, amount: 1500, method: 'cash', paidOn: today() });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  assert.ok((await b.get(`/api/support/needs/${id}`)).body.payments.some((x: any) => x.id === f.body.id));
  assert.equal((await b.post(`/api/support/pledges/${pl.id}/receive`, { paymentId: f.body.id, on: today() })).status, 201);
  assert.equal((await b.post(`/api/support/pledges/${pl.id}/receive`, { paymentId: f.body.id, on: today() })).status, 409);
  assert.equal((await anon().get(`/api/public/support/${id}`)).body.need.received, 4000);
  await q(`update payments set status = 'reversed' where id = $1`, [f.body.id]);
  assert.equal((await anon().get(`/api/public/support/${id}`)).body.need.received, 2500);
});

test('a sponsor who wants to stay unknown is never named, and a full need leaves the lists', async () => {
  const p = await as('principal');
  const id = (await p.post('/api/support/needs', { scope: 'school', kind: 'desks', title: 'Ten desks for a new class', story: 'Strong wooden desks.', needed: 10, unit: 'desks', publish: true })).body.id;
  assert.ok(id);
  assert.equal((await anon().post(`/api/public/support/${id}/pledge`, { name: 'Siri Kubwa', phone: '0733000111', amount: 1.5 })).status, 422);
  assert.equal((await anon().post(`/api/public/support/${id}/pledge`, { name: 'Siri Kubwa', phone: '0733000111', amount: 10, hideName: true })).status, 201);
  const pl = (await p.get(`/api/support/needs/${id}`)).body.pledges[0];
  assert.equal((await p.post(`/api/support/pledges/${pl.id}/receive`, { amount: 10, on: today() })).status, 201);
  const page = (await anon().get(`/api/public/support/${id}`)).body;
  assert.deepEqual(page.sponsors, { names: [], unnamed: 1 });
  assert.equal(page.need.met, true);
  assert.ok(!(await anon().get('/api/public/support')).body.needs.some((n: any) => n.id === id));
  assert.equal((await anon().post(`/api/public/support/${id}/pledge`, { name: 'Late Person', phone: '0733000112', amount: 1 })).status, 409);
});

test('permissions: teachers and parents cannot open support; only staff.manage runs jobs', async () => {
  const t = await as('teacher');
  const par = await as('parent');
  for (const c of [t, par]) {
    assert.equal((await c.get('/api/support/needs')).status, 403);
    assert.equal((await c.get('/api/support/offers')).status, 403);
    assert.equal((await c.post('/api/support/needs', need())).status, 403);
    assert.equal((await c.post('/api/jobs', { title: 'Cook', employmentType: 'contract' })).status, 403);
  }
  assert.equal((await par.get('/api/jobs')).status, 403);
  const seen = (await t.get('/api/jobs')).body;
  assert.equal(seen.canManage, false);
  assert.ok(seen.jobs.length >= 2 && seen.jobs.every((j: any) => j.state === 'open' && j.applicants === undefined));
  assert.equal((await t.get(`/api/jobs/${seen.jobs[0].id}/applicants`)).status, 403);
  const b = await as('bursar');
  assert.equal((await b.get('/api/support/needs')).status, 200);
  assert.equal((await b.post('/api/jobs', { title: 'Cook', employmentType: 'contract' })).status, 403);
  assert.equal((await anon().get('/api/support/needs')).status, 401);
});

test('another school sees none of it', async () => {
  const l = await lake();
  const mine = (await q(`select id from support_needs where institution_id = $1 limit 1`, [mwId]))[0].id;
  const job = (await q(`select id from job_openings where institution_id = $1 limit 1`, [mwId]))[0].id;
  const applicant = (await q(`select id from job_applications where institution_id = $1 limit 1`, [mwId]))[0].id;
  const pledge = (await q(`select id from support_pledges where institution_id = $1 limit 1`, [mwId]))[0].id;
  assert.equal((await l.get('/api/support/needs')).body.needs.length, 0);
  assert.equal((await l.get(`/api/support/needs/${mine}`)).status, 404);
  assert.equal((await l.post(`/api/support/needs/${mine}/close`)).status, 404);
  assert.equal((await l.post(`/api/support/pledges/${pledge}/status`, { status: 'cancelled' })).status, 404);
  assert.equal((await l.get(`/api/jobs/${job}/applicants`)).status, 404);
  assert.equal((await l.post(`/api/jobs/applicants/${applicant}/stage`, { stage: 'hired' })).status, 404);
  await withTenant({ institutionId: lakeId, userId: '' }, async (tx) => {
    for (const t of ['support_needs', 'support_pledges', 'support_receipts', 'support_offers', 'job_openings', 'job_applications', 'job_files'])
      assert.equal((await tx.query<{ n: number }>(`select count(*)::int as n from ${t} where institution_id = $1`, [mwId])).rows[0].n, 0, t);
  });
  await assert.rejects(() => withTenant({ institutionId: mwId, userId: '' }, (tx) => tx.query(`select * from opportunity_reports`)), /permission denied/);
});

test('scholarship across two schools: no name until it is accepted and the family agrees', async () => {
  const p = await as('principal');
  const l = await lake();
  const made = await l.post('/api/support/offers', { title: 'Lake bursary', sponsorName: 'Lake old students', sponsorKind: 'alumni', whoCanGet: 'Learners who work hard', value: 'Fees for one year', places: 1, requirements: ['Good attendance'], deadline: addDays(30), publish: true });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const offer = made.body.id;
  assert.ok((await p.get('/api/support/offers')).body.others.some((o: any) => o.id === offer));
  assert.equal((await p.post(`/api/support/offers/${offer}/nominate`, { studentId: child.id, reason: 'Works hard in class' })).status, 422, 'consent first');
  assert.equal((await p.post(`/api/support/offers/${offer}/nominate`, { studentId: child.id, reason: `${child.first} works hard`, consent: consent() })).status, 422, 'no names');
  const n = await p.post(`/api/support/offers/${offer}/nominate`, { studentId: child.id, reason: 'Works hard in class and is always on time', consent: consent() });
  assert.equal(n.status, 201, JSON.stringify(n.body));
  assert.equal((await p.post(`/api/support/offers/${offer}/nominate`, { studentId: child.id, reason: 'Again please', consent: consent() })).status, 409);

  const look = async () => (await l.get(`/api/support/offers/${offer}/nominations`)).body;
  let seen = await look();
  assert.equal(seen.length, 1);
  assertSafe(seen, 'before accepting');
  assert.ok(!JSON.stringify(seen).includes('Mwangaza'), 'not even the school');
  await withTenant({ institutionId: lakeId, userId: '' }, async (tx) => assert.equal((await tx.query(`select * from support_nominations`)).rows.length, 0, 'the row itself is out of reach'));
  assert.equal((await p.post(`/api/support/nominations/${n.body.id}/share`, { by: child.guardian, method: 'phone' })).status, 409, 'not accepted yet');
  assert.equal((await p.post(`/api/support/nominations/${n.body.id}/answer`, { yes: true })).status, 404, 'a school cannot accept for another');
  assert.deepEqual((await p.get(`/api/support/offers/${offer}/nominations`)).body, []);

  assert.equal((await l.post(`/api/support/nominations/${n.body.id}/answer`, { yes: true })).status, 200);
  seen = await look();
  assertSafe(seen, 'accepted, family not asked yet');
  assert.equal(seen[0].shared, null);
  assert.equal((await p.post(`/api/support/nominations/${n.body.id}/share`, { by: child.guardian, method: 'phone' })).status, 200);
  seen = await look();
  assert.equal(seen[0].shared.learner, `${child.first} ${child.last}`);
  assert.ok(!JSON.stringify(seen).includes(child.guardian), 'the family’s own contacts stay with the school');

  // One place only.
  const second = (await q(`select s.id from students s where s.institution_id = $1 and s.id <> $2 and s.class_id is not null and s.status = 'active' limit 1`, [mwId, child.id]))[0].id;
  const m = await p.post(`/api/support/offers/${offer}/nominate`, { studentId: second, reason: 'Always on time', consent: { by: 'Some Guardian', method: 'in_person', on: today() } });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  assert.equal((await l.post(`/api/support/nominations/${m.body.id}/answer`, { yes: true })).status, 409);
  // Taking it back wipes the shared name.
  assert.equal((await p.post(`/api/support/nominations/${n.body.id}/withdraw`)).status, 200);
  assert.ok(!(await look()).some((x: any) => x.id === n.body.id));
});

test('a sponsor without an account suggests a scholarship; only the school sees it until it is published', async () => {
  const form = { school: mw, title: 'Fees for two learners', sponsorName: 'Sample Family', sponsorKind: 'person', whoCanGet: 'Two learners who need it most', value: 'Lunch for a year', places: 2, contactName: 'Sample Person', contactPhone: '0733123123' };
  const r = await anon().post('/api/public/support/offers', form);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = (await q(`select id, status from support_offers where title = $1`, [form.title]))[0];
  assert.equal(row.status, 'proposed');
  assert.equal((await anon().get(`/api/public/support/offers/${row.id}`)).status, 404);
  const p = await as('principal');
  const mine = (await p.get('/api/support/offers')).body.mine.find((o: any) => o.id === row.id);
  assert.equal(mine.contactPhone, '+254733123123');
  assert.equal((await p.put(`/api/support/offers/${row.id}`, { ...form, publish: true })).status, 200);
  const pub = await anon().get(`/api/public/support/offers/${row.id}`);
  assert.equal(pub.status, 200);
  assert.ok(!JSON.stringify(pub.body).includes('733123123') && !JSON.stringify(pub.body).includes('Sample Person'));
});

// ───────────────────────── Jobs
const jpeg = (n = 600) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]).toString('base64')}`;
const pdf = (inside = '', n = 400) => `data:application/pdf;base64,${Buffer.from(`%PDF-1.4\n${inside}${'x'.repeat(n)}\n%%EOF`).toString('base64')}`;
const job = (over: object = {}) => ({ title: 'Kiswahili teacher', isTeaching: true, subjects: ['Kiswahili'], employmentType: 'bom', requirements: ['TSC number', 'Bachelor of Education'], askTsc: true, deadline: addDays(10), ...over });

test('jobs: draft, open, apply with papers, stages, notes, hire, status', async () => {
  const p = await as('principal');
  const id = (await p.post('/api/jobs', job())).body.id;
  assert.equal((await anon().get(`/api/public/jobs/${id}`)).status, 404);
  assert.equal((await p.put(`/api/jobs/${id}`, job({ about: 'Pay 500 to till number 12345', publish: true }))).status, 422, 'no payment details in a job');
  assert.equal((await p.put(`/api/jobs/${id}`, job({ publish: true, tellStaff: true }))).status, 200);
  assert.ok((await (await as('teacher')).get('/api/me/notifications')).body.items.some((i: any) => i.topic === 'jobs' && i.link === '/app/support?tab=jobs'));
  const page = await anon().get(`/api/public/jobs/${id}`);
  assert.equal(page.body.keepMonths, 12);
  assert.ok((await anon().get('/api/public/jobs?kind=teaching&q=kiswahili')).body.jobs.some((j: any) => j.id === id));
  assert.ok(!(await anon().get('/api/public/jobs?kind=other')).body.jobs.some((j: any) => j.id === id));

  const draft = 'd'.repeat(32);
  const up = (file: string, name = 'CV.pdf') => anon().post(`/api/public/jobs/${id}/files`, { draft, name, file });
  assert.equal((await up('data:application/pdf;base64,' + Buffer.from('<html>not a pdf</html>'.repeat(10)).toString('base64'))).status, 422, 'a web page called a PDF');
  assert.equal((await up('data:text/html;base64,PGI+')).status, 422);
  assert.equal((await up(pdf('/OpenAction << /S /JavaScript /JS (app.alert(1)) >>'))).status, 422, 'a PDF with a program inside');
  assert.equal((await up('data:image/png;base64,' + jpeg().split(',')[1])).status, 422, 'a JPEG called a PNG');
  const f = await up(pdf());
  assert.equal(f.status, 201, JSON.stringify(f.body));
  assert.equal((await up(jpeg(), 'cert.jpg')).status, 201);
  assert.equal((await p.get(`/api/jobs/files/${f.body.id}`)).status, 404, 'unsent papers are nobody’s business');

  const form = { name: 'Neema Testperson', phone: '0744000111', email: 'neema@example.test', tscNo: '123456', meets: ['TSC number', 'I made this up'], note: 'I love teaching', draft, agree: true };
  assert.equal((await anon().post(`/api/public/jobs/${id}/apply`, { ...form, agree: false })).status, 422);
  const a = await anon().post(`/api/public/jobs/${id}/apply`, form);
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal((await anon().post(`/api/public/jobs/${id}/apply`, form)).status, 409, 'once per phone');

  const list = (await p.get(`/api/jobs/${id}/applicants`)).body.applicants;
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].meets, ['TSC number'], 'only requirements of this job');
  assert.equal(list[0].files.length, 2);
  const got = await app.request(`/api/jobs/files/${f.body.id}`, { headers: { cookie: p.cookie } });
  assert.equal(got.status, 200);
  assert.match(got.headers.get('content-disposition')!, /^attachment/);
  assert.equal((await (await as('teacher')).get(`/api/jobs/files/${f.body.id}`)).status, 403);
  assert.equal((await anon().get(`/api/jobs/files/${f.body.id}`)).status, 401);

  assert.equal((await p.post(`/api/jobs/applicants/${list[0].id}/note`, { text: 'Very good' })).status, 201);
  assert.equal((await p.post(`/api/jobs/applicants/${list[0].id}/stage`, { stage: 'interview' })).status, 200);
  const st = await anon().post('/api/public/jobs/status', { reference: a.body.reference.toLowerCase(), phone: '+254 744 000 111' });
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.equal(st.body.stage, 'interview');
  assert.ok(!JSON.stringify(st.body).includes('Very good'));
  assert.equal((await anon().post('/api/public/jobs/status', { reference: a.body.reference, phone: '0744000112' })).status, 404);

  const s = await p.post('/api/staff', { fullName: form.name, phone: form.phone, tscNo: form.tscNo, jobTitle: 'Teacher', employmentType: 'bom', invite: false });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal((await p.post(`/api/jobs/applicants/${list[0].id}/staff`, { staffId: s.body.id })).status, 200);
  const after = (await p.get(`/api/jobs/${id}/applicants`)).body.applicants[0];
  assert.equal(after.stage, 'hired');
  assert.equal(after.staffId, s.body.id);
});

test('jobs close by themselves after the last day, and applicants are deleted after 12 months', async () => {
  const p = await as('principal');
  const id = (await p.post('/api/jobs', job({ title: 'Music teacher', publish: true }))).body.id;
  assert.equal((await anon().post(`/api/public/jobs/${id}/apply`, { name: 'Old Applicant', phone: '0744000222', agree: true })).status, 201);
  await q(`update job_openings set deadline = $2 where id = $1`, [id, addDays(-1)]);
  assert.ok(!(await anon().get('/api/public/jobs')).body.jobs.some((j: any) => j.id === id));
  assert.equal((await anon().post(`/api/public/jobs/${id}/apply`, { name: 'Late Applicant', phone: '0744000223', agree: true })).status, 409);
  assert.equal((await p.get('/api/jobs')).body.jobs.find((j: any) => j.id === id).state, 'ended');
  await q(`update job_applications set created_at = now() - interval '13 months' where job_id = $1`, [id]);
  await cleanApplicants(true);
  assert.equal((await q(`select 1 from job_applications where job_id = $1`, [id])).length, 0);
  assert.ok((await q(`select 1 from job_applications`)).length > 0, 'newer ones stay');
});

test('limits: pledges, applications, status tries and reports from one place', async () => {
  const p = await as('principal');
  const id = (await p.post('/api/support/needs', { scope: 'school', kind: 'books', title: 'Story books', story: '', needed: 500, unit: 'books', publish: true })).body.id;
  let last = 0;
  for (let i = 0; i < 21; i++) last = (await anon().post(`/api/public/support/${id}/pledge`, { name: 'Many Times', phone: `07550001${String(i).padStart(2, '0')}`, amount: 1 })).status;
  assert.equal(last, 429);
  resetRateLimits();
  for (let i = 0; i < 7; i++) last = (await anon().post(`/api/public/support/${id}/pledge`, { name: 'Same Phone', phone: '0755000999', amount: 1 })).status;
  assert.equal(last, 429);
  const jobId = (await q(`select id from job_openings where status = 'open' and institution_id = $1 and deadline > now() limit 1`, [mwId]))[0].id;
  for (let i = 0; i < 31; i++) last = (await anon().post(`/api/public/jobs/${jobId}/apply`, { name: 'A', agree: true })).status;
  assert.equal(last, 429);
  for (let i = 0; i < 21; i++) last = (await anon().post('/api/public/jobs/status', { reference: 'JB-XXXXXX', phone: '0712345678' })).status;
  assert.equal(last, 429);
  for (let i = 0; i < 11; i++) last = (await anon().post('/api/public/report', { kind: 'need', id, reason: 'other' })).status;
  assert.equal(last, 429);
});

test('anyone can report a post; only Owlbrain can take it down, and the school cannot put it back', async () => {
  const p = await as('principal');
  const id = (await p.post('/api/support/needs', { scope: 'school', kind: 'water', title: 'A water tank', story: 'Clean water.', needed: 60000, publish: true })).body.id;
  assert.equal((await anon().post('/api/public/report', { kind: 'need', id, reason: 'asks_money', detail: 'Someone called me' })).status, 201);
  assert.equal((await p.get('/api/platform/opportunities')).status, 403);
  assert.equal((await p.post(`/api/platform/opportunities/need/${id}`, { action: 'take_down', reason: 'x' })).status, 403);
  await q(`update users set is_platform_admin = true where email = 'deputy@mwangaza.test'`);
  const admin = await as('deputy');
  const posts = (await admin.get('/api/platform/opportunities')).body.posts;
  assert.equal(posts.find((x: any) => x.id === id).why[0].detail, 'Someone called me');
  assertSafe(posts, 'the platform list');
  assert.equal((await admin.post(`/api/platform/opportunities/need/${id}`, { action: 'take_down' })).status, 422);
  assert.equal((await admin.post(`/api/platform/opportunities/need/${id}`, { action: 'take_down', reason: 'We are checking it' })).status, 200);
  assert.equal((await anon().get(`/api/public/support/${id}`)).status, 404);
  assert.equal((await p.put(`/api/support/needs/${id}`, { scope: 'school', kind: 'water', title: 'A water tank', needed: 60000, publish: true })).status, 409);
  assert.equal((await admin.post(`/api/platform/opportunities/need/${id}`, { action: 'restore' })).status, 200);
  assert.equal((await anon().get(`/api/public/support/${id}`)).status, 200);
  await q(`update users set is_platform_admin = false where email = 'deputy@mwangaza.test'`);
});
