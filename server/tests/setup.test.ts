import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, signupVerification, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { resetThrottle } from '../src/core/identity/routes.js';
import { structureFor, tidySections, typeFor, SECTIONS } from '../src/operations/academics/sections.js';
import { understand, type Known } from '../src/operations/academics/understand.js';

let app: App;
before(async () => { app = await setup(); });

let n = 0;
async function register(sections: string[], extra: Record<string, unknown> = {}) {
  resetThrottle();
  const c = new Client(app), email = `head${++n}@setup.test`;
  const r = await c.post('/api/auth/register-institution', {
    institution: { name: `Setup School ${n}`, country: 'KE', region: 'Nakuru', sections, ...extra },
    admin: { fullName: 'Lilian Achieng', email, password: 'SetupSchool2027' }, consent: true, verification: await signupVerification(c, email),
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return c;
}
/** What the wizard sends when everything suggested is accepted. */
const accept = (s: any, streams: string[] = []) => {
  const levels = s.levels.filter((l: any) => l.on), higher = ['tvet', 'college', 'university'].includes(s.type);
  const taken = (x: any) => levels.some((l: any) => (x.offeredIn.length ? x.offeredIn.includes(`${l.curriculum}:${l.stage}`) : x.stages.includes(l.stage)));
  const subjects = s.subjects.filter((x: any) => x.on && taken(x));
  return {
    sections: s.sections, yearName: String(s.year), periods: s.periods,
    levels: levels.map((l: any) => ({ name: l.name, stage: l.stage, curriculum: l.curriculum, classes: !higher, streams: higher ? [] : streams })),
    subjects: subjects.map(({ name, code, kind, stages, offeredIn }: any) => ({ name, code, kind, stages, offeredIn })),
    departments: s.departments.map((d: any) => ({ ...d, subjects: subjects.filter((x: any) => x.department === d.name).map((x: any) => x.name) })),
  };
};

const MIXES: [string[], string, string, string?][] = [
  [['pre_primary', 'primary'], 'primary', 'Grade 6', 'Grade 7'],
  [['pre_primary', 'primary', 'junior'], 'comprehensive', 'Grade 9', 'Grade 10'],
  [['junior'], 'junior', 'Grade 7', 'Grade 6'],
  [['senior'], 'senior', 'Grade 10', 'Grade 9'],
  [['forms'], 'secondary', 'Form 4', 'Grade 10'],
  [['senior', 'forms'], 'senior', 'Form 4', 'Grade 9'],
  [['pre_primary', 'primary', 'junior', 'senior', 'forms'], 'combined', 'Grade 1', undefined],
  [['primary', 'cambridge_primary'], 'combined', 'Grade 4', undefined],
  [['cambridge_primary', 'cambridge_lower', 'cambridge_igcse'], 'international', 'Year 7', 'Grade 1'],
  [['tvet'], 'tvet', '', 'Grade 1'],
  [['college'], 'college', '', 'Grade 1'],
  [['university'], 'university', 'Year 1', 'Grade 1'],
];
for (const [sections, type, has, hasNot] of MIXES)
  test(`sign-up and setup: ${sections.join(' + ')}`, async () => {
    const c = await register(sections);
    const me = (await c.get('/api/auth/me')).body;
    assert.equal(me.institution.type, type);
    assert.deepEqual([...me.institution.sections].sort(), [...sections].sort());
    const s = (await c.get('/api/academics/suggest')).body;
    assert.ok(s.periods.length >= 2 && s.departments.length && s.subjects.some((x: any) => x.on));
    const r = await c.post('/api/academics/setup', accept(s, ['East', 'West']));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const a = (await c.get('/api/academics')).body;
    const names = a.levels.map((l: any) => l.name);
    if (has) assert.ok(names.includes(has), names.join());
    if (hasNot) assert.ok(!names.includes(hasNot), names.join());
    assert.ok(a.periods.some((p: any) => p.isCurrent), 'one term is the one to work in');
    assert.ok(a.subjects.every((x: any) => x.departmentId), 'every subject has a home: ' + a.subjects.filter((x: any) => !x.departmentId).map((x: any) => x.name));
    if (!['tvet', 'college', 'university'].includes(type)) assert.equal(r.body.made.classes, names.length * 2);
    // Doing it again makes nothing twice.
    const twice = await c.post('/api/academics/setup', accept(s, ['East', 'West']));
    assert.deepEqual(twice.body.made, { levels: 0, classes: 0, subjects: 0, departments: 0 });
  });

test('each class takes only the subjects of its own system', async () => {
  const c = await register(['primary', 'junior', 'cambridge_lower']);
  await c.post('/api/academics/setup', accept((await c.get('/api/academics/suggest')).body));
  const rows = await withSystem(async (tx) => (await tx.query<any>(
    `select l.name as level, l.curriculum, s.name, s.offered_in, l.stage from class_subjects cs join classes c on c.id = cs.class_id join levels l on l.id = c.level_id join subjects s on s.id = cs.subject_id join institutions i on i.id = c.institution_id where i.name = $1`, [`Setup School ${n}`])).rows);
  assert.ok(rows.length > 20);
  for (const r of rows) assert.ok(!r.offered_in.length || r.offered_in.includes(`${r.curriculum}:${r.stage}`), `${r.level} takes ${r.name}`);
});

test('a primary school grows into junior school and loses nothing; a used section has to stay', async () => {
  const c = await register(['pre_primary', 'primary']);
  await c.post('/api/academics/setup', accept((await c.get('/api/academics/suggest')).body));
  const before = (await c.get('/api/academics')).body;
  assert.equal((await c.put('/api/academics/profile', { sections: ['pre_primary', 'primary', 'junior'], dayBoarding: 'day' })).status, 200);
  const s = (await c.get('/api/academics/suggest?sections=junior')).body;
  const r = await c.post('/api/academics/changes', { changes: [{ op: 'levels', value: s.levels.filter((l: any) => l.on).map((l: any) => l.name) }, ...s.subjects.filter((x: any) => x.on).map((x: any) => ({ op: 'subject.add', name: x.name }))] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const after = (await c.get('/api/academics')).body;
  assert.ok(before.subjects.every((x: any) => after.subjects.some((y: any) => y.id === x.id)));
  assert.deepEqual(after.levels.map((l: any) => l.name).slice(-3), ['Grade 7', 'Grade 8', 'Grade 9']);
  const me = (await c.get('/api/auth/me')).body.institution;
  assert.equal(me.type, 'comprehensive');
  assert.equal(me.dayBoarding, 'day');
  const no = await c.put('/api/academics/profile', { sections: ['junior'] });
  assert.equal(no.status, 409);
  assert.deepEqual((await c.get('/api/sections/today')).body.sections.map((x: any) => x.key), ['pre_primary', 'primary', 'junior']);
});

test('say it, check it, approve it; and only those allowed', async () => {
  const c = await register(['senior']);
  await c.post('/api/academics/setup', accept((await c.get('/api/academics/suggest')).body));
  const u = await c.post('/api/academics/understand', { text: 'Create a Music department with Piano and Choir' });
  assert.equal(u.status, 200);
  assert.ok(!(await c.get('/api/academics')).body.departments.some((d: any) => d.name === 'Music'), 'nothing happens before approval');
  assert.equal((await c.post('/api/academics/changes', { changes: u.body.changes })).status, 201);
  const a = (await c.get('/api/academics')).body;
  const music = a.departments.find((d: any) => d.name === 'Music');
  assert.deepEqual(a.subjects.filter((x: any) => x.departmentId === music.id).map((x: any) => x.name).sort(), ['Choir', 'Piano']);
  const choir = a.subjects.find((x: any) => x.name === 'Choir');
  assert.equal((await c.patch(`/api/academics/subjects/${choir.id}`, { name: 'School Choir', departmentId: null })).status, 200);
  assert.equal((await c.patch(`/api/academics/subjects/${choir.id}`, { name: 'Piano' })).status, 409);
  assert.equal((await c.del(`/api/academics/subjects/${choir.id}`)).status, 200);
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  for (const r of [await teacher.post('/api/academics/changes', { changes: u.body.changes }), await teacher.post('/api/academics/setup', {}), await teacher.put('/api/academics/profile', { dayBoarding: 'day' }), await teacher.del(`/api/academics/subjects/${choir.id}`)]) assert.equal(r.status, 403);
  // Another school's subject cannot be touched.
  const mw = (await teacher.get('/api/academics')).body.subjects[0].id;
  assert.equal((await c.patch(`/api/academics/subjects/${mw}`, { name: 'Taken over' })).status, 404);
});

test('a subject with marks cannot be removed', async () => {
  const p = await new Client(app).login('principal@mwangaza.test');
  const s = (await p.get('/api/academics')).body.subjects.find((x: any) => x.name === 'Mathematics');
  assert.equal((await p.del(`/api/academics/subjects/${s.id}`)).status, 409);
});

test('the sentence reader is quick on long and odd text', () => {
  const known: Known = { subjects: ['Mathematics', 'English'], departments: ['Languages'], levels: ['Grade 1'], sections: ['primary'] };
  for (const text of ['add '.repeat(375), 'a '.repeat(750), ', and '.repeat(250), 'grade 1 to '.repeat(130), 'x'.repeat(1500), 'under '.repeat(250), 'streams East and '.repeat(88), ' '.repeat(1499) + 'a']) {
    const t = performance.now();
    understand(text, known, 2027);
    assert.ok(performance.now() - t < 300, `${text.slice(0, 20)} took ${performance.now() - t}ms`);
  }
});

test('every pair of sections gives a usable school', () => {
  for (const a of SECTIONS) for (const b of SECTIONS) {
    const s = structureFor(tidySections([a, b]), 2027);
    assert.ok(s.levels.some((l) => l.on), `${a}+${b}`);
    assert.ok(s.subjects.some((x) => x.on) && typeFor(tidySections([a, b])));
    for (const list of [s.levels, s.subjects, s.departments]) assert.equal(new Set(list.map((x: any) => x.name)).size, list.length, `${a}+${b} has a name twice`);
  }
});

test('the assistant proposes a change and the teacher cannot', async () => {
  const c = await register(['primary', 'junior']);
  await c.post('/api/academics/setup', accept((await c.get('/api/academics/suggest')).body));
  const r = await c.post('/api/assistant/chat', { message: 'Please add French under Languages' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body.proposals[0];
  assert.equal(p.kind, 'setup');
  assert.ok(!(await c.get('/api/academics')).body.subjects.some((s: any) => s.name === 'French'));
  assert.equal((await c.post(`/api${p.request.path}`, p.request.body)).status, 201);
  const a = (await c.get('/api/academics')).body, french = a.subjects.find((s: any) => s.name === 'French');
  assert.equal(a.departments.find((d: any) => d.id === french.departmentId).name, 'Languages');
  const t = await new Client(app).login('teacher@mwangaza.test');
  const no = await t.post('/api/assistant/chat', { message: 'Add French under Languages' });
  assert.equal(no.body.proposals.length, 0);
  for (const message of ['add a learner to grade 4', 'create homework for grade 4', 'make an announcement for grade 4 parents']) assert.ok(!(await c.post('/api/assistant/chat', { message })).body.proposals.some((x: any) => x.kind === 'setup'), message);
  // One section's learners and classes at a time.
  const classes = (await c.get('/api/classes')).body;
  assert.ok(classes.every((x: any) => ['primary', 'junior'].includes(x.section)));
  const p1 = await new Client(app).login('principal@mwangaza.test');
  const all = (await p1.get('/api/students')).body.length, junior = (await p1.get('/api/students?section=junior')).body, primary = (await p1.get('/api/students?section=primary')).body;
  assert.ok(junior.length && primary.length && junior.length + primary.length <= all);
  assert.ok(junior.every((x: any) => /Grade [789]/.test(x.className)));
});
