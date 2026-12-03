import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';

let app: App;
let teacher: Client;
let principal: Client;
let maryStaff: string;
before(async () => {
  app = await setup();
  teacher = await new Client(app).login('teacher@mwangaza.test');
  principal = await new Client(app).login('principal@mwangaza.test');
  maryStaff = (await idOf(`select id from staff where email = 'teacher@mwangaza.test'`))!;
});

const ownPair = () => idOf(`select cs.class_id || ':' || cs.subject_id as id from class_subjects cs join classes c on c.id = cs.class_id where cs.teacher_id = $1 and c.name = 'Grade 8 Blue' limit 1`, [maryStaff]);
const otherPair = () =>
  idOf(
    `select cs.class_id || ':' || cs.subject_id as id from class_subjects cs join classes c on c.id = cs.class_id
     where cs.teacher_id is distinct from $1 and c.class_teacher_id is distinct from $1
       and not exists (select 1 from class_subjects x where x.class_id = cs.class_id and x.teacher_id = $1) limit 1`,
    [maryStaff],
  );

test('teacher records for own class, gets 403 elsewhere; bulk upsert is idempotent', async () => {
  const [classId, subjectId] = (await ownPair())!.split(':');
  const created = await teacher.post('/api/assessments', { classId, subjectId, kind: 'written_test', title: 'Reading comprehension quiz', maxScore: 20 });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const detail = await teacher.get(`/api/assessments/${created.body.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.canEdit, true);
  assert.equal(detail.body.recorded, 0);
  const learners = detail.body.learners as any[];
  const results = learners.map((l, i) => (i === 0 ? { studentId: l.studentId, score: 19 } : i === 1 ? { studentId: l.studentId, score: 3 } : { studentId: l.studentId, levelCode: 'ME', comment: i === 2 ? 'Good work' : null }));
  const r1 = await teacher.put(`/api/assessments/${created.body.id}/results`, { results });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.recorded, learners.length);
  const r2 = await teacher.put(`/api/assessments/${created.body.id}/results`, { results });
  assert.equal(r2.body.recorded, learners.length, 'same payload twice → same count');
  const after = await teacher.get(`/api/assessments/${created.body.id}`);
  const byId = new Map((after.body.learners as any[]).map((l) => [l.studentId, l]));
  assert.equal(byId.get(learners[0].studentId).levelCode, 'EE', '19/20 maps to EE');
  assert.equal(byId.get(learners[1].studentId).levelCode, 'BE', '3/20 maps to BE');
  assert.equal(byId.get(learners[2].studentId).comment, 'Good work');
  // Score above the maximum and unknown levels are rejected.
  assert.equal((await teacher.put(`/api/assessments/${created.body.id}/results`, { results: [{ studentId: learners[0].studentId, score: 25 }] })).status, 422);
  assert.equal((await teacher.put(`/api/assessments/${created.body.id}/results`, { results: [{ studentId: learners[0].studentId, levelCode: 'XX' }] })).status, 422);

  // Class the teacher does not teach.
  const [oc, os] = (await otherPair())!.split(':');
  assert.equal((await teacher.post('/api/assessments', { classId: oc, subjectId: os, kind: 'formative', title: 'Not mine' })).status, 403);
  const foreign = await idOf(`select id from assessments where class_id = $1 and subject_id = $2 limit 1`, [oc, os]);
  if (foreign) {
    const one = await idOf(`select id from students where class_id = $1 limit 1`, [oc]);
    assert.equal((await teacher.put(`/api/assessments/${foreign}/results`, { results: [{ studentId: one, levelCode: 'EE' }] })).status, 403);
    assert.equal((await teacher.get(`/api/assessments/summary?classId=${oc}`)).status, 403);
  }
  // A principal can create anywhere.
  assert.equal((await principal.post('/api/assessments', { classId: oc, subjectId: os, kind: 'observation', title: 'Leadership walk' })).status, 201);
});

test('report card levels are computed from average points', async () => {
  // A fresh learner in Grade 8 Blue with known results in one area: EE(4) + ME(3) + AE(2) + EE(4) = 3.25 → ME; strand avg checks.
  const classId = (await idOf(`select id from classes where name = 'Grade 8 Blue'`))!;
  const subjectId = (await idOf(`select subject_id as id from class_subjects where class_id = $1 and teacher_id = $2 limit 1`, [classId, maryStaff]))!;
  const learner = await principal.post('/api/students', {
    firstName: 'Test', lastName: 'Learner', gender: 'female', classId,
    guardian: { fullName: 'Test Guardian', phone: '0700123987' },
    consents: { core_records: true, parent_portal: false, sms_notifications: false, photos: false },
  });
  assert.equal(learner.status, 201, JSON.stringify(learner.body));
  const sid = learner.body.id;
  for (const lv of ['EE', 'ME', 'AE', 'EE']) {
    const a = await teacher.post('/api/assessments', { classId, subjectId, kind: 'formative', title: `Check ${lv}` });
    assert.equal((await teacher.put(`/api/assessments/${a.body.id}/results`, { results: [{ studentId: sid, levelCode: lv }] })).status, 200);
  }
  const card = await teacher.get(`/api/report-cards/${sid}`);
  assert.equal(card.status, 200, JSON.stringify(card.body));
  const area = card.body.areas.find((a: any) => a.subjectId === subjectId);
  assert.equal(area.assessments, 4);
  assert.equal(area.overall.avgPoints, 3.25);
  assert.equal(area.overall.level, 'ME');
  assert.equal(card.body.overall.level, 'ME');
  assert.ok(card.body.remarks.classTeacher.includes('Test'));
  assert.equal(card.body.remarks.classTeacherIsDraft, true);
  assert.equal(card.body.canEdit.classTeacher, true, 'Mary is class teacher of Grade 8 Blue');
  // Class teacher edits the remark; it then persists and is no longer a draft.
  assert.equal((await teacher.patch(`/api/report-cards/${sid}`, { classTeacherRemark: 'A lovely term.' })).status, 200);
  assert.equal((await teacher.patch(`/api/report-cards/${sid}`, { principalRemark: 'Nope' })).status, 403);
  const again = await teacher.get(`/api/report-cards/${sid}`);
  assert.equal(again.body.remarks.classTeacher, 'A lovely term.');
  assert.equal(again.body.remarks.classTeacherIsDraft, false);
});

test('parents see only their own children; learners see themselves', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const kids = (await idOf(`select string_agg(s.id::text, ',') as id from students s join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id join users u on u.id = g.user_id where u.email = 'parent@mwangaza.test'`))!.split(',');
  assert.equal(kids.length, 2);
  for (const k of kids) {
    const r = await parent.get(`/api/report-cards/${k}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.areas.length > 0);
    assert.ok(r.body.areas.every((a: any) => a.overall), 'demo children have complete results');
    assert.equal(r.body.canEdit.classTeacher, false);
    assert.ok(r.body.attendance.total > 0);
  }
  const stranger = await idOf(`select id from students where id <> all($1::uuid[]) and class_id is not null limit 1`, [kids]);
  assert.ok([403, 404].includes((await parent.get(`/api/report-cards/${stranger}`)).status));
  assert.equal((await parent.get('/api/assessments/overview')).status, 403);
  assert.equal((await parent.patch(`/api/report-cards/${kids[0]}`, { classTeacherRemark: 'x' })).status, 403);

  const learner = await new Client(app).login('learner@mwangaza.test');
  const me = await idOf(`select s.id from students s join users u on u.id = s.user_id where u.email = 'learner@mwangaza.test'`);
  assert.equal((await learner.get(`/api/report-cards/${me}`)).status, 200);
  const sibling = kids.find((k) => k !== me);
  assert.equal((await learner.get(`/api/report-cards/${sibling}`)).status, 404);
});

test('KNEC SBA CSV export', async () => {
  const classId = await idOf(`select id from classes where name = 'Grade 4 East'`);
  const res = await principal.req('GET', `/api/assessments/export?classId=${classId}`);
  assert.equal(res.status, 200);
  const raw = await app.request(`/api/assessments/export?classId=${classId}`, { headers: { cookie: principal.cookie } });
  assert.match(raw.headers.get('content-type') ?? '', /text\/csv/);
  assert.match(raw.headers.get('content-disposition') ?? '', /attachment; filename="SBA-Grade-4-East-Term-3\.csv"/);
  const lines = (res.body as string).replace(/^﻿/, '').trim().split('\r\n');
  assert.match(lines[0], /^Admission No,UPI \/ Assessment No,Learner Name,Gender,/);
  assert.ok(lines.length > 20);
  assert.ok(lines.some((l) => l.includes('Zawadi Odhiambo')));
  assert.ok(/,(EE|ME|AE|BE)(,|$)/.test(lines[1]));
});

test('summary, overview and insights', async () => {
  const ov = await teacher.get('/api/assessments/overview');
  assert.equal(ov.status, 200);
  assert.ok(ov.body.areas.length > 0 && ov.body.areas.every((a: any) => a.mine), 'teacher sees only own learning areas');
  const all = await principal.get('/api/assessments/overview');
  assert.ok(all.body.areas.length > ov.body.areas.length);
  assert.ok(all.body.totals.coveragePct > 50);

  const ins = await principal.get('/api/assessments/insights');
  assert.equal(ins.status, 200, JSON.stringify(ins.body));
  assert.ok(ins.body.counts.learnersBelowExpectation > 0);
  assert.ok(ins.body.learnersBelowExpectation.every((l: any) => l.areas.length >= 2));
  assert.ok(ins.body.staleAreas.some((s: any) => s.className === 'Grade 9 Blue' && s.lastAssessedOn === null));
  assert.ok(ins.body.staleAreas.some((s: any) => s.className === 'Grade 6 East' && s.subjectName === 'Creative Arts'));
  assert.ok(ins.body.pendingRecording.some((p: any) => p.className === 'Grade 8 Blue' && p.subjectName === 'English'));
  assert.equal((await teacher.get('/api/assessments/insights')).status, 200);

  const classId = await idOf(`select id from classes where name = 'Grade 8 Blue'`);
  const sum = await teacher.get(`/api/assessments/summary?classId=${classId}`);
  assert.equal(sum.status, 200);
  assert.ok(sum.body.learners.length > 20 && sum.body.subjects.length > 5);
  assert.ok(sum.body.learners.some((l: any) => l.flagged));
});

test('rubric switching, strands and portfolio', async () => {
  const rubrics = await principal.get('/api/assessments/rubrics');
  assert.deepEqual(rubrics.body.map((r: any) => r.scale).sort(), ['cbe4', 'jss8']);
  assert.equal((await teacher.put('/api/assessments/rubrics/active', { scale: 'jss8' })).status, 403);

  const maths = await idOf(`select id from subjects where name = 'Mathematics' and institution_id = (select id from institutions where slug like 'mwangaza%')`);
  const strands = await principal.get(`/api/assessments/strands?subjectId=${maths}`);
  assert.ok(strands.body.some((s: any) => s.name === 'Numbers' && s.subStrands.length > 0));
  const added = await principal.post('/api/assessments/strands', { subjectId: maths, name: 'Financial literacy' });
  assert.equal(added.status, 201);
  assert.equal((await teacher.post('/api/assessments/strands', { subjectId: maths, name: 'Nope' })).status, 403);
  assert.equal((await principal.req('DELETE', `/api/assessments/strands/${added.body.id}`)).status, 200);

  const [classId, subjectId] = (await ownPair())!.split(':');
  const sid = await idOf(`select id from students where class_id = $1 limit 1`, [classId]);
  const item = await teacher.post('/api/assessments/portfolio', { studentId: sid, subjectId, title: 'Poem recital', note: 'Recited with expression', linkUrl: 'https://example.com/v' });
  assert.equal(item.status, 201, JSON.stringify(item.body));
  assert.equal((await teacher.post('/api/assessments/portfolio', { studentId: sid, subjectId, title: 'Bad link', linkUrl: 'javascript:alert(1)' })).status, 422);
  const list = await teacher.get(`/api/assessments/portfolio?studentId=${sid}`);
  assert.ok(list.body.some((p: any) => p.title === 'Poem recital' && p.addedBy === 'Mary Wanjiru Kamau'));

  // Switching to the 8-point scale rescales existing results for reporting.
  assert.equal((await principal.put('/api/assessments/rubrics/active', { scale: 'jss8' })).status, 200);
  const card = await principal.get(`/api/report-cards/${sid}`);
  assert.equal(card.body.rubric.scale, 'jss8');
  assert.ok(card.body.areas.some((a: any) => a.overall && /^(EE|ME|AE|BE)[12]$/.test(a.overall.level)));
  assert.equal((await principal.put('/api/assessments/rubrics/active', { scale: 'cbe4' })).status, 200);
});

test('tenant isolation: Lakeview cannot read Mwangaza assessments', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  const aid = await idOf(`select a.id from assessments a join institutions i on i.id = a.institution_id where i.slug like 'mwangaza%' limit 1`);
  assert.equal((await lake.get(`/api/assessments/${aid}`)).status, 404);
  const sid = await idOf(`select s.id from students s join institutions i on i.id = s.institution_id where i.slug like 'mwangaza%' limit 1`);
  assert.equal((await lake.get(`/api/report-cards/${sid}`)).status, 404);
  const list = await lake.get('/api/assessments');
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 0);
  const ins = await lake.get('/api/assessments/insights');
  assert.equal(ins.body.counts.learnersBelowExpectation, 0);
  assert.equal(ins.body.pendingRecording.length, 0);
  const mwClass = await idOf(`select c.id from classes c join institutions i on i.id = c.institution_id where i.slug like 'mwangaza%' limit 1`);
  assert.equal((await lake.get(`/api/assessments/export?classId=${mwClass}`)).status, 404);
});
