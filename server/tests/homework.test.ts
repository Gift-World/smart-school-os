import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { localDate, addDays } from '../src/core/lib/time.js';
import { withSystem } from '../src/core/db/client.js';

let app: App;
before(async () => {
  app = await setup();
});

const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const mwangaza = () => idOf(`select id from institutions where name like 'Mwangaza%' limit 1`);
const today = () => localDate();
const studentByEmail = (email: string) => idOf(`select s.id from students s join users u on u.id = s.user_id where u.email = $1`, [email]);

async function teacherPairs() {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const meta = await teacher.get('/api/homework/meta');
  assert.equal(meta.status, 200, JSON.stringify(meta.body));
  return { teacher, meta: meta.body };
}

async function setFor(client: Client, classId: string, subjectId: string, extra: Record<string, unknown> = {}) {
  const r = await client.post('/api/homework', { classIds: [classId], subjectId, title: 'Test work', dueOn: addDays(today(), 2), grading: 'score', maxScore: 10, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.items[0];
}

test('seeded homework: demo children have due, overdue and returned work; teacher has work to mark', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const mine = await parent.get('/api/homework/mine');
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.equal(mine.body.learners.length, 2);
  for (const l of mine.body.learners) {
    assert.ok(l.counts.dueSoon > 0, `${l.firstName} has something due`);
    assert.ok(l.counts.overdue > 0, `${l.firstName} has something missing`);
    assert.ok(l.items.some((i: any) => i.status === 'returned' && i.feedback), `${l.firstName} has feedback`);
  }
  const { teacher } = await teacherPairs();
  const ov = await teacher.get('/api/homework/overview');
  assert.equal(ov.status, 200);
  assert.ok(ov.body.totals.toMark > 0, 'teacher has a To mark queue');
  assert.ok(ov.body.dueThisWeek.length > 0);

  // Every sample school got homework and a published exam session with invigilated papers.
  const perSchool = await sys(
    `select i.name, (select count(*)::int from homework h where h.institution_id = i.id) as hw,
       (select count(*)::int from exam_papers p join exam_sessions es on es.id = p.session_id where p.institution_id = i.id and es.status = 'published') as papers,
       (select count(*)::int from exam_invigilators e where e.institution_id = i.id) as inv
     from institutions i where exists (select 1 from homework h where h.institution_id = i.id)`,
  );
  assert.ok(perSchool.length >= 5, `homework in ${perSchool.length} schools`);
  for (const s of perSchool) {
    assert.ok(s.papers > 0, `${s.name} has exam papers`);
    assert.ok(s.inv > 0, `${s.name} has invigilators`);
  }
  // Seeded exams have no clashes.
  const clash = await sys(`select 1 from exam_papers a join exam_papers b on a.class_id = b.class_id and a.date = b.date and a.id < b.id and a.starts_at < b.ends_at and b.starts_at < a.ends_at`);
  assert.equal(clash.length, 0);
});

test('a teacher sets work for a class they teach, but gets 403 for another; parents cannot set work', async () => {
  const { teacher, meta } = await teacherPairs();
  const own = meta.pairs.find((p: any) => p.mine);
  assert.ok(own, 'teacher teaches something');
  const hw = await setFor(teacher, own.classId, own.subjectId);
  assert.equal(hw.classId, own.classId);
  assert.equal(hw.status, 'open');

  const staffId = await idOf(`select s.id from staff s join users u on u.id = s.user_id where u.email = 'teacher@mwangaza.test'`);
  const other = (
    await sys(
      `select cs.class_id, cs.subject_id from class_subjects cs join classes c on c.id = cs.class_id
       where cs.institution_id = $1 and cs.teacher_id is distinct from $2 and c.class_teacher_id is distinct from $2 limit 1`,
      [await mwangaza(), staffId],
    )
  )[0];
  const denied = await teacher.post('/api/homework', { classIds: [other.class_id], subjectId: other.subject_id, title: 'Not mine', dueOn: addDays(today(), 2) });
  assert.equal(denied.status, 403);

  const parent = await new Client(app).login('parent@mwangaza.test');
  assert.equal((await parent.post('/api/homework', { classIds: [own.classId], subjectId: own.subjectId, title: 'Nope', dueOn: addDays(today(), 2) })).status, 403);

  // Close and reopen.
  assert.equal((await teacher.post(`/api/homework/${hw.id}/close`)).body.status, 'closed');
  assert.equal((await teacher.post(`/api/homework/${hw.id}/reopen`)).body.status, 'open');
  const edited = await teacher.patch(`/api/homework/${hw.id}`, { title: 'Edited title' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.title, 'Edited title');
});

test('learners submit only their own work; late and missing statuses; marking returns feedback', async () => {
  const { teacher, meta } = await teacherPairs();
  const baraka = await studentByEmail('student@mwangaza.test');
  const zawadi = await studentByEmail('learner@mwangaza.test');
  const classId = await idOf(`select class_id as id from students where id = $1`, [baraka]);
  const pair = meta.pairs.find((p: any) => p.classId === classId);
  assert.ok(pair, 'the demo teacher teaches Baraka’s class');

  const onTime = await setFor(teacher, classId, pair.subjectId, { dueOn: addDays(today(), 3) });
  const overdue = await setFor(teacher, classId, pair.subjectId, { setOn: addDays(today(), -3), dueOn: addDays(today(), -1) });
  const missing = await setFor(teacher, classId, pair.subjectId, { setOn: addDays(today(), -3), dueOn: addDays(today(), -1), title: 'Nobody handed this in' });

  const learner = await new Client(app).login('student@mwangaza.test');
  const s1 = await learner.post(`/api/homework/${onTime.id}/submit`, { studentId: baraka, body: 'My answers: 1) 12 2) 7' });
  assert.equal(s1.status, 200, JSON.stringify(s1.body));
  assert.equal(s1.body.status, 'submitted');
  const s2 = await learner.post(`/api/homework/${overdue.id}/submit`, { studentId: baraka, link: 'https://docs.example.com/d/abc' });
  assert.equal(s2.body.status, 'late');
  // Not for a sibling, and not empty.
  assert.equal((await learner.post(`/api/homework/${onTime.id}/submit`, { studentId: zawadi, body: 'hi' })).status, 404);
  assert.equal((await learner.post(`/api/homework/${onTime.id}/submit`, { studentId: baraka })).status, 422);

  const roster = await teacher.get(`/api/homework/${missing.id}`);
  assert.equal(roster.status, 200);
  assert.equal(roster.body.view, 'staff');
  assert.equal(roster.body.roster.find((r: any) => r.studentId === baraka).status, 'missing');
  const lateRoster = await teacher.get(`/api/homework/${overdue.id}`);
  assert.equal(lateRoster.body.roster.find((r: any) => r.studentId === baraka).status, 'late');

  // Marked but not yet returned: the learner doesn't see the score.
  const draft = await teacher.post(`/api/homework/${onTime.id}/mark`, { studentId: baraka, score: 8, feedback: 'Great work, check question 2.', returnNow: false });
  assert.equal(draft.status, 200, JSON.stringify(draft.body));
  let mine = await learner.get(`/api/homework/${onTime.id}`);
  assert.equal(mine.body.view, 'portal');
  assert.equal(mine.body.status, 'submitted');
  assert.equal(mine.body.submission.feedback, null);
  assert.equal((await teacher.post(`/api/homework/${onTime.id}/mark`, { studentId: baraka, score: 11 })).status, 422);
  const ret = await teacher.post(`/api/homework/${onTime.id}/return-all`);
  assert.equal(ret.body.returned, 1);
  mine = await learner.get(`/api/homework/${onTime.id}`);
  assert.equal(mine.body.status, 'returned');
  assert.equal(mine.body.submission.feedback, 'Great work, check question 2.');
  assert.equal(mine.body.submission.score, 8);
  // Returned work can't be resubmitted.
  assert.equal((await learner.post(`/api/homework/${onTime.id}/submit`, { studentId: baraka, body: 'again' })).status, 409);

  // Paper hand-ins: bulk tick everyone who hasn't handed in.
  const paper = await setFor(teacher, classId, pair.subjectId, { submissionType: 'paper' });
  assert.equal((await learner.post(`/api/homework/${paper.id}/submit`, { studentId: baraka, body: 'x' })).status, 409);
  const ticked = await teacher.post(`/api/homework/${paper.id}/paper`, { all: true });
  assert.ok(ticked.body.updated > 5);
  const after = await teacher.get(`/api/homework/${paper.id}`);
  assert.ok(after.body.roster.every((r: any) => r.status === 'submitted' && r.onPaper));

  // Overdue reminders go to guardians with SMS consent, once.
  const r1 = await teacher.post(`/api/homework/${missing.id}/remind`, {});
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.ok(r1.body.missing > 0);
  assert.ok(r1.body.queued >= 1, 'Baraka’s mother consented to SMS');
  const r2 = await teacher.post(`/api/homework/${missing.id}/remind`, {});
  assert.equal(r2.body.queued, 0);
  assert.equal((await teacher.post(`/api/homework/${onTime.id}/remind`, {})).status, 409);
});

test('parents see their own children’s work only (404 otherwise) and may hand in for a young learner', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const zawadi = await studentByEmail('learner@mwangaza.test');
  const baraka = await studentByEmail('student@mwangaza.test');
  const stranger = await idOf(`select id from students x where institution_id = $1 and status = 'active'
     and not exists (select 1 from students k where k.class_id = x.class_id and k.id = any($2::uuid[])) limit 1`, [await mwangaza(), [zawadi, baraka]]);
  assert.equal((await parent.get(`/api/homework/mine?studentId=${stranger}`)).status, 404);
  const one = await parent.get(`/api/homework/mine?studentId=${zawadi}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.learners.length, 1);
  assert.equal(one.body.learners[0].young, true);

  const strangerHw = await idOf(`select h.id from homework h join students s on s.class_id = h.class_id where s.id = $1 limit 1`, [stranger]);
  assert.equal((await parent.get(`/api/homework/${strangerHw}?studentId=${stranger}`)).status, 404);
  assert.equal((await parent.get(`/api/homework/${strangerHw}`)).status, 404);

  const due = one.body.learners[0].items.find((i: any) => i.status === 'not_started' && i.submissionType === 'online');
  assert.ok(due, 'Zawadi has online work due');
  const sub = await parent.post(`/api/homework/${due.id}/submit`, { studentId: zawadi, body: 'Zawadi did this with me at home.' });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  const roster = (await (await new Client(app).login('deputy@mwangaza.test')).get(`/api/homework/${due.id}`)).body.roster;
  assert.equal(roster.find((r: any) => r.studentId === zawadi).byGuardian, true);
  // An older learner with their own account hands in their own work.
  const big = (await parent.get(`/api/homework/mine?studentId=${baraka}`)).body.learners[0];
  assert.equal(big.canSubmit, false);
  const hw = big.items.find((i: any) => i.submissionType === 'online' && i.status === 'not_started');
  if (hw) assert.equal((await parent.post(`/api/homework/${hw.id}/submit`, { studentId: baraka, body: 'x' })).status, 403);
});

test('exam timetable: clashes are refused with a 409 naming the clash', async () => {
  const deputy = await new Client(app).login('deputy@mwangaza.test');
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const start = addDays(today(), 60);
  assert.equal((await teacher.post('/api/exams/sessions', { name: 'Nope', startsOn: start, endsOn: addDays(start, 4) })).status, 403);
  const s = await deputy.post('/api/exams/sessions', { name: 'Clash test exams', startsOn: start, endsOn: addDays(start, 4) });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const meta = (await deputy.get('/api/exams/meta')).body;
  const [a, b, c] = meta.classes.filter((x: any) => x.subjects.length >= 2);
  const [t1, t2] = meta.staff.filter((x: any) => x.isTeaching);
  const add = (body: any) => deputy.post(`/api/exams/sessions/${s.body.id}/papers`, body);
  const base = { date: start, startsAt: '09:00', endsAt: '11:00' };

  const first = await add({ ...base, classIds: [a.id], subjectId: a.subjects[0].id, room: 'Hall A', invigilatorIds: [t1.id] });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const classClash = await add({ date: start, startsAt: '10:00', endsAt: '12:00', classIds: [a.id], subjectId: a.subjects[1].id, room: 'Lab 1' });
  assert.equal(classClash.status, 409);
  assert.match(classClash.body.error, new RegExp(`${a.name} already sits`));
  const roomClash = await add({ ...base, classIds: [b.id], subjectId: b.subjects.find((x: any) => x.id !== a.subjects[0].id).id, room: 'hall a' });
  assert.equal(roomClash.status, 409);
  assert.match(roomClash.body.error, /Hall A is already booked/);
  const invClash = await add({ date: start, startsAt: '09:30', endsAt: '10:30', classIds: [c.id], subjectId: c.subjects[0].id, room: 'Lab 2', invigilatorIds: [t1.id] });
  assert.equal(invClash.status, 409);
  assert.match(invClash.body.error, /already invigilating/);
  // The same paper sat together in one hall is fine (joint sitting).
  if (b.subjects.some((x: any) => x.id === a.subjects[0].id)) {
    const joint = await add({ ...base, classIds: [b.id], subjectId: a.subjects[0].id, room: 'Hall A', invigilatorIds: [t1.id, t2.id] });
    assert.equal(joint.status, 201, JSON.stringify(joint.body));
  }
  // Editing into a clash is refused too.
  const later = await add({ date: start, startsAt: '14:00', endsAt: '16:00', classIds: [a.id], subjectId: a.subjects[1].id, room: 'Lab 1' });
  assert.equal(later.status, 201);
  assert.equal((await deputy.patch(`/api/exams/papers/${later.body.papers[0].id}`, { startsAt: '10:00', endsAt: '12:00' })).status, 409);
});

test('suggested exam timetable is clash-free and published sessions are visible to learners only once published', async () => {
  const deputy = await new Client(app).login('deputy@mwangaza.test');
  const start = addDays(today(), 90);
  const s = (await deputy.post('/api/exams/sessions', { name: 'Grade 8 mocks', startsOn: start, endsOn: addDays(start, 11) })).body;
  const baraka = await studentByEmail('student@mwangaza.test');
  const classId = await idOf(`select class_id as id from students where id = $1`, [baraka]);
  const preview = await deputy.post(`/api/exams/sessions/${s.id}/suggest`, { classIds: [classId] });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.applied, false);
  assert.ok(preview.body.papers.length > 3);
  const perDay = new Map<string, number>();
  for (const p of preview.body.papers) perDay.set(p.date, (perDay.get(p.date) ?? 0) + 1);
  assert.ok([...perDay.values()].every((n) => n <= 2), 'at most two papers a day');
  const applied = await deputy.post(`/api/exams/sessions/${s.id}/suggest`, { classIds: [classId], apply: true });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));

  const learner = await new Client(app).login('student@mwangaza.test');
  const parent = await new Client(app).login('parent@mwangaza.test');
  const seesSession = async (c: Client) => (await c.get('/api/exams/mine')).body.learners.some((l: any) => l.sessions.some((x: any) => x.id === s.id));
  assert.equal(await seesSession(learner), false);
  assert.equal((await learner.get(`/api/exams/sessions/${s.id}`)).status, 404);
  assert.equal((await deputy.post(`/api/exams/sessions/${s.id}/publish`, { publish: true })).body.status, 'published');
  assert.equal(await seesSession(learner), true);
  assert.equal(await seesSession(parent), true);
  const detail = await learner.get(`/api/exams/sessions/${s.id}`);
  assert.equal(detail.status, 200);
  assert.ok(detail.body.papers.every((p: any) => p.classId === classId));

  // Teachers see their invigilation duties in published sessions.
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const mine = await teacher.get('/api/exams/mine');
  assert.equal(mine.status, 200);
  assert.ok(Array.isArray(mine.body.duties));
});

test('tenant isolation: another school cannot see or touch Mwangaza homework or exams', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  const hw = await idOf(`select id from homework where institution_id = $1 limit 1`, [await mwangaza()]);
  const session = await idOf(`select id from exam_sessions where institution_id = $1 limit 1`, [await mwangaza()]);
  assert.equal((await lake.get(`/api/homework/${hw}`)).status, 404);
  assert.equal((await lake.post(`/api/homework/${hw}/close`)).status, 404);
  assert.equal((await lake.get(`/api/exams/sessions/${session}`)).status, 404);
  const list = await lake.get('/api/homework');
  assert.equal(list.status, 200);
  assert.ok(!list.body.items.some((i: any) => i.id === hw));
  const sessions = await lake.get('/api/exams/sessions');
  assert.ok(!sessions.body.sessions.some((x: any) => x.id === session));
});
