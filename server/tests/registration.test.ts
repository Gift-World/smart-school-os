import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { localDate, addDays } from '../src/core/lib/time.js';
import { finalMark, gpa, gradeFor, standingFor, UNIVERSITY_SCALE, TVET_SCALE } from '../src/operations/registration/grading.js';

let app: App;
before(async () => {
  app = await setup();
});
const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);

test('grading: weighted final mark, letter grades and credit-weighted GPA', () => {
  assert.equal(finalMark(60, 80, 30, 70), 74);
  assert.equal(finalMark(null, 80, 30, 70), null);
  assert.equal(gradeFor(70, UNIVERSITY_SCALE)!.letter, 'A');
  assert.equal(gradeFor(69.99, UNIVERSITY_SCALE)!.letter, 'B');
  assert.equal(gradeFor(40, UNIVERSITY_SCALE)!.letter, 'D');
  assert.equal(gradeFor(39, UNIVERSITY_SCALE)!.letter, 'E');
  assert.equal(gradeFor(49, TVET_SCALE)!.label, 'Not yet competent');
  // A (4) in a 6-credit project + C (2) in a 3-credit unit = (24 + 6) / 9 = 3.33, not the plain mean 3.
  assert.equal(gpa([{ credits: 6, points: 4 }, { credits: 3, points: 2 }]).gpa, 3.33);
  assert.equal(gpa([{ credits: 3, points: null }]).gpa, null);
  assert.equal(standingFor(1.8, 0, 2), 'probation');
  assert.equal(standingFor(2.5, 1, 2), 'supplementary');
  assert.equal(standingFor(3.1, 0, 2), 'good');
});

test('seed: every Kilele and Mlima student is registered; past grades give GPAs and probation cases', async () => {
  const rows = await sys(`select i.name,
      (select count(*)::int from students s where s.institution_id = i.id and s.status = 'active') as students,
      (select count(distinct r.student_id)::int from unit_registrations r join unit_offerings o on o.id = r.offering_id join academic_periods p on p.id = o.period_id where r.institution_id = i.id and p.is_current) as registered,
      (select count(*)::int from unit_registrations r where r.institution_id = i.id and r.grade is not null) as graded
    from institutions i where i.name in ('Kilele University', 'Mlima Technical and Vocational College')`);
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.registered, r.students, `${r.name}: all students registered`);
    assert.ok(r.graded > 50, `${r.name}: graded units`);
  }
  assert.equal((await sys(`select count(*)::int as n from unit_offerings o join institutions i on i.id = o.institution_id where i.institution_type not in ('university','tvet','college')`))[0].n, 0);
  const principal = await new Client(app).login('principal@kilele.test');
  const ov = await principal.get('/api/registration/overview');
  assert.equal(ov.status, 200, JSON.stringify(ov.body));
  assert.ok(ov.body.probation.length >= 2, 'probation cases exist');
  assert.ok(ov.body.supplementary.length >= 2, 'supplementary list exists');
  assert.equal(ov.body.window.state, 'open');
  assert.ok(ov.body.stats.pending > 0);
  const tvet = await new Client(app).login('principal@mlima.test');
  const tv = await tvet.get('/api/registration/overview');
  assert.equal(tv.status, 200);
  assert.ok(tv.body.settings.gradeScale.some((g: any) => g.label === 'Distinction'));
});

test('schools get 404 for registration, my units and transcripts', async () => {
  const principal = await new Client(app).login('principal@hekima.test');
  assert.equal((await principal.get('/api/registration/overview')).status, 404);
  const parent = await new Client(app).login('parent@hekima.test');
  assert.equal((await parent.get('/api/registration/mine')).status, 404);
  const sid = await idOf(`select s.id from students s join institutions i on i.id = s.institution_id where i.name like 'Hekima%' limit 1`);
  assert.equal((await principal.get(`/api/registration/transcripts/${sid}`)).status, 404);
});

test('student registration: window, credit limit, capacity, drop; registrar approves and overrides', async () => {
  const student = await new Client(app).login('student@kilele.test');
  const registrar = await new Client(app).login('principal@kilele.test');
  const mine = await student.get('/api/registration/mine');
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.equal(mine.body.canRegister, true);
  const elective = mine.body.available.find((o: any) => !o.mine && !o.classId);
  assert.ok(elective, 'an open elective to register for');
  const periodId = mine.body.period.id;

  // Capacity: shrink the elective to its current size → full.
  assert.equal((await registrar.patch(`/api/registration/offerings/${elective.id}`, { capacity: elective.registered })).status, 200);
  const full = await student.post('/api/registration/my/register', { offeringId: elective.id });
  assert.equal(full.status, 422);
  assert.match(full.body.error, /full/);
  assert.equal((await registrar.patch(`/api/registration/offerings/${elective.id}`, { capacity: elective.registered + 5 })).status, 200);

  // Credit limit: lower the maximum below current load + 3.
  const meta = await registrar.get('/api/registration/meta');
  const s = meta.body.settings;
  const credits = mine.body.current.registeredCredits;
  const put = (max: number) => registrar.put('/api/registration/settings', { catWeight: s.catWeight, minCredits: Math.min(s.minCredits, max), maxCredits: max, probationBelow: s.probationBelow, gradeScale: s.gradeScale });
  assert.equal((await put(credits + 1)).status, 200);
  const over = await student.post('/api/registration/my/register', { offeringId: elective.id });
  assert.equal(over.status, 422);
  assert.match(over.body.error, /limit/);
  assert.equal((await put(s.maxCredits)).status, 200);

  // Window closed → refused; reopen → registered (pending), duplicate refused, then drop.
  assert.equal((await registrar.put('/api/registration/window', { periodId, opensOn: addDays(localDate(), -30), closesOn: addDays(localDate(), -1) })).status, 200);
  const closed = await student.post('/api/registration/my/register', { offeringId: elective.id });
  assert.equal(closed.status, 422);
  assert.match(closed.body.error, /closed/);
  assert.equal((await registrar.put('/api/registration/window', { periodId, opensOn: addDays(localDate(), -30), closesOn: addDays(localDate(), 7) })).status, 200);
  const ok = await student.post('/api/registration/my/register', { offeringId: elective.id });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'pending');
  assert.equal((await student.post('/api/registration/my/register', { offeringId: elective.id })).status, 409);
  // Another cohort's unit is refused.
  const otherCohort = (await sys(`select o.id from unit_offerings o join academic_periods p on p.id = o.period_id where o.class_id is not null and o.class_id <> (select class_id from students where id = $1) and p.id = $2 limit 1`, [mine.body.student.id, periodId]))[0];
  assert.equal((await student.post('/api/registration/my/register', { offeringId: otherCohort.id })).status, 403);

  // Registrar approves it; the student then drops it inside the window.
  assert.equal((await registrar.post(`/api/registration/registrations/${ok.body.id}/decide`, { decision: 'approve' })).status, 200);
  assert.equal((await student.post(`/api/registration/my/${ok.body.id}/drop`)).status, 200);
  // Registrar override after the window: registered and approved regardless.
  assert.equal((await registrar.put('/api/registration/window', { periodId, opensOn: addDays(localDate(), -30), closesOn: addDays(localDate(), -1) })).status, 200);
  const ov = await registrar.post('/api/registration/registrations', { studentId: mine.body.student.id, offeringId: otherCohort.id });
  assert.equal(ov.status, 201);
  assert.equal((await sys(`select status, override from unit_registrations where id = $1`, [ov.body.id]))[0].override, true);
  // Students cannot use registrar endpoints; sponsors cannot register.
  assert.equal((await student.get('/api/registration/overview')).status, 403);
  const sponsor = await new Client(app).login('parent@kilele.test');
  assert.equal((await sponsor.post('/api/registration/my/register', { offeringId: elective.id })).status, 403);
  const sm = await sponsor.get('/api/registration/mine');
  assert.equal(sm.status, 200);
  assert.ok(sm.body.current.units.length > 0, 'sponsor sees registered units');
});

test('marks: pulled from assessments, weighted, graded; GPA/CGPA credit-weighted on the transcript', async () => {
  const registrar = await new Client(app).login('principal@kilele.test');
  const ov = await registrar.get('/api/registration/overview');
  const off = ov.body.offerings.find((o: any) => o.classId && o.registered > 0);
  assert.equal((await registrar.post(`/api/registration/offerings/${off.id}/pull-marks`)).status, 200);
  const d = await registrar.get(`/api/registration/offerings/${off.id}`);
  const r = d.body.roster.find((x: any) => x.status === 'approved');
  assert.equal((await registrar.put(`/api/registration/offerings/${off.id}/marks`, { marks: [{ registrationId: r.id, cat: 60, exam: 80 }] })).status, 200);
  const after = (await sys(`select final_mark::float8 as f, grade, grade_points::float8 as p from unit_registrations where id = $1`, [r.id]))[0];
  assert.deepEqual(after, { f: 74, grade: 'A', p: 4 });

  // CGPA = Σ(points × credits) / Σ credits over published, approved units.
  const sid = r.studentId;
  const t = await registrar.get(`/api/registration/transcripts/${sid}`);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const rows = await sys(`select o.credit_hours::float8 as c, r.grade_points::float8 as p from unit_registrations r join unit_offerings o on o.id = r.offering_id where r.student_id = $1 and r.status = 'approved' and o.results_published and r.grade_points is not null`, [sid]);
  const expected = Math.round((rows.reduce((s, x) => s + x.c * x.p, 0) / rows.reduce((s, x) => s + x.c, 0)) * 100) / 100;
  assert.equal(t.body.cgpa, expected);
  assert.ok(t.body.periods.length >= 2);
  for (const p of t.body.periods) {
    const g = Math.round((p.units.reduce((s: number, u: any) => s + u.credits * u.points, 0) / p.units.reduce((s: number, u: any) => s + u.credits, 0)) * 100) / 100;
    assert.equal(p.gpa, g);
  }
  assert.match(t.body.verification.code, /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  // Unpublished current-semester grades stay off the transcript.
  assert.ok(t.body.periods.every((p: any) => p.periodId !== ov.body.period.id));
});

test('transcript access: student own only, sponsor own child only, other tenants 404', async () => {
  const student = await new Client(app).login('student@kilele.test');
  const mine = (await student.get('/api/registration/mine')).body.student.id;
  assert.equal((await student.get(`/api/registration/transcripts/${mine}`)).status, 200);
  const classmate = await idOf(`select s.id from students s join institutions i on i.id = s.institution_id where i.name = 'Kilele University' and s.id <> $1 limit 1`, [mine]);
  assert.equal((await student.get(`/api/registration/transcripts/${classmate}`)).status, 404);
  const sponsor = await new Client(app).login('parent@kilele.test');
  assert.equal((await sponsor.get(`/api/registration/transcripts/${mine}`)).status, 200);
  assert.equal((await sponsor.get(`/api/registration/transcripts/${classmate}`)).status, 404);
  const teacher = await new Client(app).login('teacher@kilele.test');
  assert.equal((await teacher.get(`/api/registration/transcripts/${mine}`)).status, 403);
  // Mlima's registrar cannot see a Kilele transcript or offering.
  const other = await new Client(app).login('principal@mlima.test');
  assert.equal((await other.get(`/api/registration/transcripts/${mine}`)).status, 404);
  const kOff = await idOf(`select o.id from unit_offerings o join institutions i on i.id = o.institution_id where i.name = 'Kilele University' limit 1`);
  assert.equal((await other.get(`/api/registration/offerings/${kOff}`)).status, 404);
  assert.equal((await other.post(`/api/registration/offerings/${kOff}/publish`, { published: false })).status, 404);
});
