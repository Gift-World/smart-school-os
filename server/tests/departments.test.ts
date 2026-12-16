import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

let app: App;
const as = async (email: string) => new Client(app).login(email);
let principal: Client, deputy: Client, mary: Client, caroline: Client, rose: Client, bursar: Client, nurse: Client, librarian: Client, driver: Client, parent: Client;
let MW: string;

before(async () => {
  app = await setup();
  [principal, deputy, mary, caroline, rose, bursar, nurse, librarian, driver, parent] = await Promise.all(
    ['principal', 'deputy', 'teacher', 'caroline.rotich', 'rose.onyango', 'bursar', 'nurse', 'librarian', 'driver', 'parent'].map((n) => as(`${n}@mwangaza.test`)),
  );
  MW = (await idOf(`select id from institutions where name like 'Mwangaza%'`))!;
});
const dept = async (c: Client, name: string) => (await c.get('/api/departments')).body.departments.find((d: any) => d.name === name);
const userId = (email: string) => idOf(`select id from users where email = $1`, [email]);

test('every department has its learning areas, people and a head', async () => {
  const r = await principal.get('/api/departments');
  assert.equal(r.status, 200);
  const hum = r.body.departments.find((d: any) => d.name === 'Humanities');
  assert.ok(hum.subjects.some((s: any) => s.name === 'Social Studies'));
  assert.ok(hum.head?.name);
  assert.ok(hum.score.avgPoints > 0);
  assert.equal(r.body.comparesAll, true);
  assert.deepEqual(r.body.noDepartment, []);
});

test('a head sees results for their own department only; members and others do not', async () => {
  const sciences = await dept(caroline, 'Sciences');
  assert.equal(sciences.myRole, 'head');
  assert.ok(sciences.score.avgPoints);
  assert.equal((await dept(caroline, 'Humanities')).score, null);
  const mine = await caroline.get(`/api/departments/${sciences.id}`);
  assert.ok(mine.body.results.subjects.length >= 2);
  assert.ok(mine.body.results.teachers.length >= 2);
  assert.ok(mine.body.results.line.length >= 2);
  // Caroline belongs to Mathematics but does not lead it; Mary is an ordinary member of Languages.
  const maths = await caroline.get(`/api/departments/${(await dept(caroline, 'Mathematics')).id}`);
  assert.equal(maths.status, 200);
  assert.equal(maths.body.myRole, 'member');
  assert.equal(maths.body.results, null);
  const languages = await dept(mary, 'Languages');
  assert.equal(languages.myRole, 'member');
  assert.equal((await mary.get(`/api/departments/${languages.id}`)).body.results, null);
  assert.equal((await bursar.get(`/api/departments/${sciences.id}`)).body.results, null);
  assert.equal((await parent.get('/api/departments')).status, 403);
});

test('leaders set a department up; a learning area has one home and one head', async () => {
  const people = (await principal.get('/api/departments/setup/people')).body;
  const rid = people.staff.find((s: any) => s.name.startsWith('Rose')).id;
  const cid = people.staff.find((s: any) => s.name.startsWith('Caroline')).id;
  const made = await principal.post('/api/departments', { name: 'Clubs and Culture' });
  assert.equal(made.status, 201);
  assert.equal((await principal.post('/api/departments', { name: 'Clubs and Culture' })).status, 409);
  assert.equal((await mary.post('/api/departments', { name: 'Mine' })).status, 403);
  const art = people.subjects.find((s: any) => s.name === 'Creative Arts');
  const set = (members: any[], subjectIds = [art.id]) => principal.patch(`/api/departments/${made.body.id}`, { subjectIds, members });
  assert.equal((await set([{ staffId: rid, role: 'head' }, { staffId: cid, role: 'head' }])).status, 422);
  assert.equal((await set([{ staffId: rid, role: 'head' }, { staffId: cid, role: 'member' }])).status, 200);
  assert.equal((await dept(principal, 'Creative Arts & Sports')).subjects.some((s: any) => s.id === art.id), false);
  // The head changes hands in one save.
  assert.equal((await set([{ staffId: rid, role: 'member' }, { staffId: cid, role: 'head' }])).status, 200);
  const now = (await principal.get(`/api/departments/${made.body.id}`)).body;
  assert.equal(now.people.find((p: any) => p.role === 'head').name.startsWith('Caroline'), true);
  assert.equal((await principal.del(`/api/departments/${made.body.id}`)).status, 200);
  const back = await dept(principal, 'Creative Arts & Sports');
  assert.equal((await principal.patch(`/api/departments/${back.id}`, { subjectIds: [...back.subjects.map((s: any) => s.id), art.id] })).status, 200);
});

test('each job sees its own part of a learner', async () => {
  const learner = (await idOf(`select s.id from students s join classes c on c.id = s.class_id join staff t on t.id = c.class_teacher_id join users u on u.id = t.user_id where u.email = 'teacher@mwangaza.test' and s.status = 'active' order by s.id limit 1`))!;
  await withSystem((tx) => tx.query(`insert into learner_health (institution_id, student_id, conditions, allergies, severe) values ($1,$2,'Asthma','{peanuts}',true) on conflict (student_id) do update set conditions = 'Asthma'`, [MW, learner]).catch(() => {}));
  const see = async (c: Client) => (await c.get(`/api/students/${learner}`)).body;

  const all = await see(principal);
  assert.equal(all.access.everything, true);
  assert.ok(all.guardians.length && all.attendance.length);

  const money = await see(bursar);
  assert.ok(money.guardians.length, 'a bursar can call the family');
  assert.equal(money.access.fees, true);
  assert.deepEqual([money.attendance, money.consents, money.term, money.dateOfBirth], [[], [], null, null]);
  assert.equal((await bursar.get(`/api/assessments/progress/${learner}`)).status, 403);
  const bc = (await bursar.get(`/api/campus/learners/${learner}`)).body;
  assert.deepEqual([bc.health, bc.visits, bc.loans], [null, [], []]);

  const ill = await see(nurse);
  assert.ok(ill.guardians.length && ill.dateOfBirth !== undefined);
  assert.equal(ill.access.fees, false);
  assert.equal(ill.access.results, null);
  assert.equal((await nurse.get(`/api/finance/learners/${learner}`)).status, 403);
  assert.ok((await nurse.get(`/api/campus/learners/${learner}`)).body.health);

  const books = await see(librarian);
  assert.deepEqual([books.guardians, books.attendance, books.siblings], [[], [], []]);
  assert.equal((await librarian.get(`/api/campus/learners/${learner}`)).body.health, null);

  const own = await see(mary); // class teacher
  assert.ok(own.guardians.length && own.attendance.length);
  assert.equal(own.access.results, 'all');
  assert.equal(own.access.fees, false);
  const ct = (await mary.get(`/api/campus/learners/${learner}`)).body;
  assert.ok(ct.health, 'a class teacher must know about allergies');
  assert.deepEqual(ct.visits, []);

  assert.equal((await driver.get(`/api/students/${learner}`)).status, 403);
  assert.equal((await driver.get(`/api/assessments/progress/${learner}`)).status, 403);
});

test('a head reads results in their learning areas, in classes they do not teach, and nothing else', async () => {
  // A class Caroline neither looks after nor teaches.
  const s = (await withSystem(async (tx) => (await tx.query<any>(
    `select s.id, c.id as "classId" from students s join classes c on c.id = s.class_id where s.institution_id = $1 and s.status = 'active' and c.class_teacher_id is distinct from (select id from staff where full_name like 'Caroline%' and institution_id = $1)
       and not exists (select 1 from class_subjects cs join staff t on t.id = cs.teacher_id where cs.class_id = c.id and t.full_name like 'Caroline%')
       and exists (select 1 from assessment_results r where r.student_id = s.id) limit 1`, [MW])).rows[0]))!;
  const got = await caroline.get(`/api/students/${s.id}`);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.guardians, []);
  assert.ok(Array.isArray(got.body.access.results) && got.body.access.results.length);
  const names = (await caroline.get(`/api/assessments/progress/${s.id}`)).body.subjects.map((x: any) => x.name);
  const own = (await dept(caroline, 'Sciences')).subjects.map((x: any) => x.name);
  assert.ok(names.length && names.every((n: string) => own.includes(n)), names.join());
  const card = (await caroline.get(`/api/report-cards/${s.id}`)).body;
  assert.equal(card.limited, true);
  assert.equal(card.overall, null);
  assert.ok(card.areas.every((a: any) => own.includes(a.name)));
  const cls = (await caroline.get(`/api/assessments/class-summary?classId=${s.classId}`));
  if (cls.status === 200) assert.ok(cls.body.subjects.every((x: any) => own.includes(x.name)));
  // Rose teaches creative arts only and heads that department, so no sciences for her.
  const r = await rose.get(`/api/assessments/progress/${s.id}`);
  if (r.status === 200) assert.ok(r.body.subjects.every((x: any) => !own.includes(x.name)));
});

test('titles come from the school, not from the person', async () => {
  const me = (await caroline.get('/api/people/me/profile')).body;
  assert.equal(me.card.titles[0], 'Science & Technology teacher' === me.card.titles[0] ? me.card.titles[0] : 'Director of Studies');
  assert.ok(me.card.titles.includes('Director of Studies'));
  assert.ok(me.card.titles.some((t: string) => t.startsWith('Head of') || t.endsWith('teacher')));
  const p = { ...me.profile, headline: 'Principal of everything' };
  assert.equal((await caroline.put('/api/people/me/profile', p)).status, 422);
  assert.equal((await caroline.put('/api/people/me/profile', { ...p, headline: 'I love practicals', qualifications: [{ title: 'BEd', place: 'Moi', year: 2012 }] })).status, 200);
  const ask = await caroline.post('/api/people/me/titles', { title: 'Deputy Principal' });
  assert.equal(ask.body.status, 'asked');
  assert.equal((await caroline.get('/api/people/me/profile')).body.card.titles.includes('Deputy Principal'), false);
  assert.equal((await mary.post(`/api/people/titles/${ask.body.id}/answer`, { yes: true })).status, 403);
  assert.ok((await principal.get('/api/people/titles/asked')).body.some((t: any) => t.title === 'Deputy Principal'));
  assert.equal((await principal.post(`/api/people/titles/${ask.body.id}/answer`, { yes: false })).status, 200);
  assert.equal((await caroline.get('/api/people/me/profile')).body.card.titles.includes('Deputy Principal'), false);
  assert.equal((await parent.get('/api/people')).status, 403);
});

test('teachers at other schools: only those who chose to be found, and only after both agree', async () => {
  const joseph = await as('principal@imara.test').catch(() => null);
  const grace = (await userId('principal@mwangaza.test'))!;
  const m = (await userId('teacher@mwangaza.test'))!;
  const other = joseph ?? (await as('principal@hekima.test'));
  const list = (await other.get('/api/people?where=others')).body;
  assert.ok(list.people.some((p: any) => p.userId === m));
  assert.ok(list.people.every((p: any) => p.email === undefined && p.phone === undefined));
  const rosa = (await userId('rose.onyango@mwangaza.test'))!; // never turned it on
  assert.equal(list.people.some((p: any) => p.userId === rosa), false);
  assert.equal((await other.get(`/api/people/${rosa}`)).status, 404);
  assert.equal((await other.post(`/api/people/${rosa}/connect`, {})).status, 404);

  const before = (await other.get(`/api/people/${m}`)).body;
  assert.equal(before.relation, 'none');
  assert.equal(before.canChat, false);
  assert.equal(before.phone, null);
  assert.equal((await other.post(`/api/people/${m}/connect`, { note: 'Could we share reading ideas?' })).body.status, 'asked');
  const mine = (await mary.get('/api/people/connections')).body;
  const req = mine.waiting.find((w: any) => w.note === 'Could we share reading ideas?');
  assert.ok(req);
  // The one who asked cannot say yes to themselves, and nobody else sees it.
  assert.equal((await other.post(`/api/people/connections/${req.id}/answer`, { answer: 'accept' })).status, 409);
  assert.equal((await caroline.post(`/api/people/connections/${req.id}/answer`, { answer: 'accept' })).status, 404);
  assert.equal((await mary.post(`/api/people/connections/${req.id}/answer`, { answer: 'accept' })).status, 200);
  assert.equal((await other.get(`/api/people/${m}`)).body.canChat, true);
  // Blocking hides them from each other.
  assert.equal((await mary.post(`/api/people/connections/${req.id}/answer`, { answer: 'block' })).status, 200);
  assert.equal((await other.get(`/api/people/${m}`)).status, 404);
  assert.equal((await other.post(`/api/people/connections/${req.id}/answer`, { answer: 'unblock' })).status, 404);
  assert.equal((await mary.post(`/api/people/connections/${req.id}/answer`, { answer: 'unblock' })).status, 200);
  assert.ok(grace);
  // A school that is not listed sees nobody and is seen by nobody.
  const lake = await as('principal@lakeview.test');
  assert.deepEqual((await lake.get('/api/people?where=others')).body.people, []);
  assert.equal((await lake.get(`/api/people/${m}`)).status, 404);
});

test('connect: shared subjects come first, one tap to be found, and a profile shows only people you may see', async () => {
  const winnie = await as('teacher@imara.test'); // teaches English, like Mary
  const list = (await winnie.get('/api/people?where=others')).body;
  assert.equal(list.visible, true);
  const m = (await userId('teacher@mwangaza.test'))!;
  assert.match(list.people.find((p: any) => p.userId === m).why, /Also teaches .*English/);
  const why = list.people.map((p: any) => (p.why?.startsWith('Also teaches') ? 0 : p.why ? 1 : 2));
  assert.deepEqual(why, [...why].sort());

  const rosa = (await userId('rose.onyango@mwangaza.test'))!; // never turned it on
  const page = (await winnie.get(`/api/people/${m}`)).body;
  assert.ok(page.counts.classes > 0);
  assert.equal([...page.also, ...page.both].some((p: any) => p.userId === rosa), false);
  assert.ok([...page.also, ...page.both].every((p: any) => p.email === undefined && p.phone === undefined));
  assert.ok((await caroline.get(`/api/people/${m}`)).body.also.length > 0); // colleagues do see each other

  // Turning it off hides the person, and leaves the rest of the profile alone.
  const me = (await userId('teacher@imara.test'))!;
  const before = (await winnie.get('/api/people/me/profile')).body.profile;
  assert.equal((await winnie.put('/api/people/me/visible', { on: false })).status, 200);
  assert.equal((await mary.get(`/api/people/${me}`)).status, 404);
  assert.deepEqual({ ...(await winnie.get('/api/people/me/profile')).body.profile, updatedAt: 0 }, { ...before, visibleToSchools: false, updatedAt: 0 });
  assert.equal((await winnie.put('/api/people/me/visible', { on: true })).status, 200);
  assert.equal((await mary.get(`/api/people/${me}`)).status, 200);
  const parent = await as('parent@mwangaza.test');
  assert.equal((await parent.put('/api/people/me/visible', { on: true })).status, 403);
});

test('recognition: leaders see suggestions first; nothing is public until they share it', async () => {
  assert.equal((await mary.get('/api/recognition/suggestions')).status, 403);
  const s = (await principal.get('/api/recognition/suggestions')).body;
  assert.ok(s.suggestions.length, 'suggestions from the demo results');
  assert.ok(s.suggestions.filter((x: any) => x.basis === 'improved').every((x: any) => x.change > 0));
  assert.deepEqual((await mary.get('/api/recognition')).body.items, []);
  const kid = (await idOf(`select s.id from students s join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id join users u on u.id = g.user_id where u.email = 'parent@mwangaza.test' limit 1`))!;
  const stranger = (await idOf(`select id from students where institution_id = $1 and id not in (select sg.student_id from student_guardians sg join guardians g on g.id = sg.guardian_id join users u on u.id = g.user_id where u.email = 'parent@mwangaza.test') limit 1`, [MW]))!;
  const share = (kind: string, id: string, showFamilies: boolean) => principal.post('/api/recognition', { kind, id, title: 'Most improved learner', reason: 'Worked hard all term.', showFamilies });
  assert.equal((await share('learner', kid, true)).status, 201);
  assert.equal((await share('learner', stranger, true)).status, 201);
  const cls = (await idOf(`select id from classes where institution_id = $1 limit 1`, [MW]))!;
  assert.equal((await share('class', cls, false)).status, 201);
  assert.equal((await mary.post('/api/recognition', { kind: 'class', id: cls, title: 'Best', reason: 'x y' })).status, 403);
  assert.equal((await mary.get('/api/recognition')).body.items.length, 3);
  const fam = (await parent.get('/api/recognition')).body.items;
  assert.deepEqual(fam.map((f: any) => f.studentId), [kid]);
  const item = (await principal.get('/api/recognition')).body.items[0];
  assert.equal((await deputy.del(`/api/recognition/${item.id}`)).status, 200);
});
