import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { paperAccess, type PaperFacts, type PaperStatus, type Viewer } from '../src/operations/papers/access.js';
import { question, section, totalMarks, zContent, type Content } from '../src/operations/papers/content.js';
import { setPaperAi, validateQuestions } from '../src/operations/papers/ai.js';
import { buildTemplate, TEMPLATES } from '../src/operations/papers/templates.js';

let app: App;
let school: string;
let english: string;
/** mary: demo teacher, sets English. rose and caroline: teachers of other subjects. head: leads Languages. */
let mary: Client, rose: Client, caroline: Client, deputy: Client, principal: Client, bursar: Client, parent: Client, other: Client;
let maryStaff: string, roseStaff: string, carolineStaff: string;
let classId: string;
const SECRET = 'The secret answer is photosynthesis';
const WORDS = 'What do plants use to make food?';

const sys = (sql: string, params: unknown[] = []) => withSystem((tx) => tx.query<any>(sql, params));
const signIn = (email: string) => new Client(app).login(email);
const staffOf = (email: string) => idOf(`select s.id from staff s join users u on u.id = s.user_id where s.institution_id = $1 and u.email = $2`, [school, email]) as Promise<string>;
const pixel = (fill = 7) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(900, fill)]).toString('base64')}`;
const bytesOf = async (c: Client, path: string) => app.request(path, { headers: { cookie: c.cookie } });

const start = async (c: Client, extra: object = {}) => {
  const r = await c.post('/api/papers', { classId, subjectId: english, template: 'blank', title: 'Unit test paper', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id as string;
};
const write = async (c: Client, id: string, change: (x: Content) => void = () => {}) => {
  const p = (await c.get(`/api/papers/${id}`)).body;
  const content: Content = p.content;
  content.items = [section('SECTION A', 'Answer all'), question('short', { text: WORDS, marks: 4, answer: SECRET })];
  change(content);
  const r = await c.put(`/api/papers/${id}/content`, { version: p.version, title: p.title, content });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.version as number;
};
const submitted = async () => {
  const id = await start(mary);
  const version = await write(mary, id);
  const r = await mary.post(`/api/papers/${id}/submit`, { version });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return id;
};
const lead = async (staffId: string | null) => {
  // Languages keeps its subjects; only who heads it changes.
  await sys(`delete from department_members m using departments d where d.id = m.department_id and d.institution_id = $1 and d.name = 'Languages' and m.role in ('head', 'assistant')`, [school]);
  if (staffId) await sys(`insert into department_members (institution_id, department_id, staff_id, role) select $1, id, $2, 'head' from departments where institution_id = $1 and name = 'Languages' on conflict (department_id, staff_id) do update set role = 'head'`, [school, staffId]);
};

before(async () => {
  app = await setup();
  school = (await idOf(`select id from institutions where name = 'Mwangaza Comprehensive School'`))!;
  english = (await idOf(`select id from subjects where institution_id = $1 and name = 'English'`, [school]))!;
  mary = await signIn('teacher@mwangaza.test');
  rose = await signIn('rose.onyango@mwangaza.test');
  caroline = await signIn('caroline.rotich@mwangaza.test');
  deputy = await signIn('deputy@mwangaza.test');
  principal = await signIn('principal@mwangaza.test');
  bursar = await signIn('bursar@mwangaza.test');
  parent = await signIn('parent@mwangaza.test');
  other = await signIn('principal@lakeview.test');
  maryStaff = await staffOf('teacher@mwangaza.test');
  roseStaff = await staffOf('rose.onyango@mwangaza.test');
  carolineStaff = await staffOf('caroline.rotich@mwangaza.test');
  classId = (await idOf(`select class_id as id from class_subjects where institution_id = $1 and subject_id = $2 and teacher_id = $3 limit 1`, [school, english, maryStaff]))!;
  await sys(`insert into department_subjects (institution_id, department_id, subject_id) select $1, id, $2 from departments where institution_id = $1 and name = 'Languages' on conflict do nothing`, [school, english]);
  await lead(roseStaff);
});
after(() => setPaperAi(undefined));

test('the rule: every kind of person against every status', () => {
  const base: PaperFacts = { status: 'draft', subjectId: 'eng', setterUserId: 'mary', createdBy: 'mary', questionCount: 3 };
  const who: Record<string, Viewer> = {
    setter: { userId: 'mary', manager: false, leads: new Set() },
    setterWhoHeads: { userId: 'mary', manager: false, leads: new Set(['eng']) },
    setterWhoManages: { userId: 'mary', manager: true, leads: new Set() },
    head: { userId: 'rose', manager: false, leads: new Set(['eng']) },
    headOfOther: { userId: 'joe', manager: false, leads: new Set(['math']) },
    manager: { userId: 'deputy', manager: true, leads: new Set() },
    teacher: { userId: 'joe', manager: false, leads: new Set() },
  };
  const can = (p: string, status: PaperStatus) => {
    const a = paperAccess(who[p], { ...base, status });
    return (['read', 'edit', 'submit', 'withdraw', 'approve', 'askChanges', 'reassign', 'remove'] as const).filter((k) => a[k]).join(' ');
  };
  for (const s of ['draft', 'changes_requested'] as const) {
    assert.equal(can('setter', s), 'read edit submit remove');
    assert.equal(can('setterWhoHeads', s), 'read edit submit reassign remove');
    assert.equal(can('setterWhoManages', s), 'read edit submit reassign remove');
    assert.equal(can('head', s), 'reassign', 'a head cannot read a paper being written');
    assert.equal(can('manager', s), 'reassign', 'nor can the deputy or principal');
  }
  assert.equal(can('setter', 'submitted'), 'read withdraw');
  assert.equal(can('setterWhoHeads', 'submitted'), 'read withdraw', 'a head does not approve their own');
  assert.equal(can('setterWhoManages', 'submitted'), 'read withdraw approve askChanges');
  for (const p of ['head', 'manager']) {
    assert.equal(can(p, 'submitted'), 'read approve askChanges');
    assert.equal(can(p, 'approved'), 'read askChanges');
  }
  assert.equal(can('setter', 'approved'), 'read');
  for (const s of ['draft', 'submitted', 'changes_requested', 'approved'] as const)
    for (const p of ['teacher', 'headOfOther']) {
      assert.equal(can(p, s), '');
      assert.equal(paperAccess(who[p], { ...base, status: s }).listed, false);
    }
  assert.equal(paperAccess(who.teacher, { ...base, setterUserId: null }).isSetter, false, 'a paper with no teacher belongs to nobody');
});

test('a draft opens for its teacher only, and lists give nothing away', async () => {
  const id = await start(mary);
  await write(mary, id);
  const own = await mary.get(`/api/papers/${id}`);
  assert.equal(own.status, 200);
  assert.equal(own.body.content.items[1].answer, SECRET);
  assert.equal(own.body.totalMarks, 4);
  assert.ok(own.body.reviewers.length, 'she is told who will approve it');

  for (const [name, c] of Object.entries({ rose, caroline, deputy, principal, bursar, parent })) {
    const r = await c.get(`/api/papers/${id}`);
    assert.equal(r.status, 403, name);
    assert.ok(!JSON.stringify(r.body).includes(SECRET) && !JSON.stringify(r.body).includes(WORDS), name);
    for (const path of ['opens', 'images/' + id]) assert.equal((await c.get(`/api/papers/${id}/${path}`)).status, 403, `${name} ${path}`);
    for (const path of ['submit', 'withdraw', 'approve', 'print', 'changes', 'template', 'images'])
      assert.equal((await c.post(`/api/papers/${id}/${path}`, { version: 2, note: 'try it', template: 'cat', image: pixel(), what: 'answers' })).status, 403, `${name} ${path}`);
    assert.equal((await c.put(`/api/papers/${id}/content`, { version: 2, title: 'Mine now', content: own.body.content })).status, 403, name);
    assert.equal((await c.del(`/api/papers/${id}`)).status, 403, name);
  }
  assert.equal((await other.get(`/api/papers/${id}`)).status, 404, 'another school cannot even see it exists');
  assert.equal((await other.get('/api/papers')).body.papers.some((p: any) => p.id === id), false);
  assert.match((await deputy.get(`/api/papers/${id}`)).body.error, /Only Mary Wanjiru Kamau can open this/);

  // Leaders and the head of the department see a locked card. Other teachers do not see it at all.
  for (const c of [rose, deputy, principal]) {
    const list = await c.get('/api/papers');
    const card = list.body.papers.find((p: any) => p.id === id);
    assert.equal(card.locked, true);
    assert.equal(card.setterName, 'Mary Wanjiru Kamau');
    for (const k of ['content', 'version', 'totalMarks', 'questionCount', 'reviewNote']) assert.ok(!(k in card), k);
    assert.ok(!JSON.stringify(list.body).includes(SECRET));
  }
  assert.ok(!(await caroline.get('/api/papers')).body.papers.some((p: any) => p.id === id));
  assert.equal((await bursar.get('/api/papers')).status, 403);
  assert.equal((await parent.get('/api/papers')).status, 403);
  // Even the list of papers the teacher CAN open carries no questions.
  assert.ok(!JSON.stringify((await mary.get('/api/papers')).body).includes(WORDS));
  // Nor does the school's audit log.
  assert.ok(!JSON.stringify((await principal.get('/api/audit')).body).includes(SECRET));
});

test('two tabs do not overwrite each other', async () => {
  const id = await start(mary);
  const p = (await mary.get(`/api/papers/${id}`)).body;
  const body = { version: p.version, title: 'From tab one', content: p.content };
  assert.equal((await mary.put(`/api/papers/${id}/content`, body)).status, 200);
  const late = await mary.put(`/api/papers/${id}/content`, { ...body, title: 'From tab two' });
  assert.equal(late.status, 409);
  assert.match(late.body.error, /another tab/);
  assert.equal((await mary.get(`/api/papers/${id}`)).body.title, 'From tab one');
});

test('send, ask for changes, send again, approve: the lock follows the paper', async () => {
  const id = await start(mary);
  assert.equal((await mary.post(`/api/papers/${id}/submit`, { version: 1 })).status, 422, 'no questions yet');
  let version = await write(mary, id, (x) => x.items.push(question('short')));
  const empty = await mary.post(`/api/papers/${id}/submit`, { version });
  assert.equal(empty.status, 422);
  assert.match(empty.body.error, /Question 2 is empty/);
  version = await write(mary, id);
  assert.equal((await mary.post(`/api/papers/${id}/submit`, { version: version - 1 })).status, 409, 'an old tab cannot send it');
  assert.equal((await mary.post(`/api/papers/${id}/submit`, { version })).status, 200);

  // Sent: the teacher reads but cannot change it; reviewers open it.
  const mine = (await mary.get(`/api/papers/${id}`)).body;
  assert.equal(mine.can.edit, false);
  assert.equal((await mary.put(`/api/papers/${id}/content`, { version, title: 'Late change', content: mine.content })).status, 409);
  assert.equal((await mary.post(`/api/papers/${id}/approve`)).status, 403);
  for (const c of [rose, deputy, principal]) assert.equal((await c.get(`/api/papers/${id}`)).body.content.items[1].answer, SECRET);
  assert.equal((await rose.put(`/api/papers/${id}/content`, { version, title: 'Reviewer edit', content: mine.content })).status, 403);
  for (const c of [caroline, bursar, parent]) assert.equal((await c.get(`/api/papers/${id}`)).status, 403);

  assert.equal((await rose.post(`/api/papers/${id}/changes`, { note: ' ' })).status, 422);
  const back = await rose.post(`/api/papers/${id}/changes`, { note: 'Please add a harder question.' });
  assert.equal(back.status, 200);
  assert.equal(back.body.locked, true, 'it is the teacher’s again');
  assert.ok(!JSON.stringify(back.body).includes(SECRET));
  assert.equal((await rose.get(`/api/papers/${id}`)).status, 403);
  const again = (await mary.get(`/api/papers/${id}`)).body;
  assert.equal(again.reviewNote, 'Please add a harder question.');
  assert.equal(again.can.edit, true);
  assert.ok((await sys(`select 1 from notifications where entity_id = $1 and body like '%harder question%'`, [id])).rows.length, 'she is told');

  assert.equal((await mary.post(`/api/papers/${id}/submit`, { version: again.version })).status, 200);
  assert.equal((await mary.post(`/api/papers/${id}/withdraw`)).body.status, 'draft');
  assert.equal((await deputy.get(`/api/papers/${id}`)).status, 403, 'taken back: locked again');
  assert.equal((await mary.post(`/api/papers/${id}/submit`, { version: again.version })).status, 200);
  const ok = await rose.post(`/api/papers/${id}/approve`);
  assert.equal(ok.body.status, 'approved', JSON.stringify(ok.body));
  assert.equal((await rose.post(`/api/papers/${id}/approve`)).status, 409);
  assert.equal((await mary.post(`/api/papers/${id}/withdraw`)).status, 409);
  assert.equal((await mary.del(`/api/papers/${id}`)).status, 409);

  // Approved: teacher and reviewers open and print. Nobody else.
  for (const c of [mary, rose, deputy]) assert.equal((await c.post(`/api/papers/${id}/print`, { what: 'paper' })).status, 200);
  for (const c of [caroline, bursar, parent]) {
    assert.equal((await c.get(`/api/papers/${id}`)).status, 403);
    assert.equal((await c.post(`/api/papers/${id}/print`, { what: 'answers' })).status, 403);
  }
  assert.equal((await other.post(`/api/papers/${id}/print`, {})).status, 404);
});

test('a head cannot approve their own paper; a school leader can', async () => {
  await lead(maryStaff);
  try {
    const id = await submitted();
    const no = await mary.post(`/api/papers/${id}/approve`);
    assert.equal(no.status, 403);
    assert.match(no.body.error, /Someone else/);
    assert.equal((await mary.post(`/api/papers/${id}/changes`, { note: 'to myself' })).status, 403);
    assert.equal((await deputy.post(`/api/papers/${id}/approve`)).status, 200);
  } finally {
    await lead(roseStaff);
  }
  const pair = (await deputy.get('/api/papers/meta')).body.pairs[0];
  const r = await deputy.post('/api/papers', { classId: pair.classId, subjectId: pair.subjectId, title: 'Deputy paper' });
  const version = await write(deputy, r.body.id);
  await deputy.post(`/api/papers/${r.body.id}/submit`, { version });
  assert.equal((await deputy.post(`/api/papers/${r.body.id}/approve`)).body.status, 'approved');
});

test('who may start a paper, and asking a teacher to set one', async () => {
  const meta = (await mary.get('/api/papers/meta')).body;
  assert.ok(meta.pairs.length && meta.pairs.every((p: any) => p.mine));
  assert.deepEqual(meta.teachers, [], 'a teacher does not get the staff list');
  const math = await idOf(`select id from subjects where institution_id = $1 and name = 'Mathematics'`, [school]);
  assert.equal((await mary.post('/api/papers', { classId, subjectId: math })).status, 403);
  assert.equal((await mary.post('/api/papers', { classId, subjectId: english, setterStaffId: roseStaff })).status, 403, 'teachers do not hand out papers');
  assert.equal((await bursar.post('/api/papers', { classId, subjectId: english })).status, 403);
  assert.equal((await other.post('/api/papers', { classId, subjectId: english })).status, 403);
  const noAccount = await idOf(`select id from staff where institution_id = $1 and full_name = 'David Omondi Owino'`, [school]);
  assert.equal((await deputy.post('/api/papers', { classId, subjectId: english, setterStaffId: noAccount })).status, 422);

  const ask = await deputy.post('/api/papers', { classId, subjectId: english, setterStaffId: maryStaff, dueOn: '2027-03-01', title: 'Mock paper' });
  assert.equal(ask.status, 201, JSON.stringify(ask.body));
  assert.equal(ask.body.locked, true);
  const id = ask.body.id;
  assert.equal((await deputy.get(`/api/papers/${id}`)).status, 403, 'the person who asked cannot open it');
  const first = (await mary.get('/api/papers')).body.papers[0];
  assert.equal(first.dueOn != null, true, 'papers with a due date come first');
  assert.equal((await mary.get('/api/papers')).body.papers.find((p: any) => p.id === id).askedBy, 'Peter Otieno Ochieng');
  const filled = await mary.post(`/api/papers/${id}/template`, { template: 'cat' });
  assert.equal(filled.body.totalMarks, 40);
  assert.equal((await mary.post(`/api/papers/${id}/template`, { template: 'topic' })).status, 409, 'never over existing questions');
  assert.equal((await deputy.del(`/api/papers/${id}`)).status, 403, 'the asker cannot delete work');
});

test('giving a paper to another teacher moves the key, and nobody can take it for themselves', async () => {
  const id = await start(mary);
  const version = await write(mary, id);
  assert.equal((await mary.post(`/api/papers/${id}/reassign`, { setterStaffId: carolineStaff })).status, 403);
  assert.equal((await caroline.post(`/api/papers/${id}/reassign`, { setterStaffId: carolineStaff })).status, 403);
  const deputyStaff = await staffOf('deputy@mwangaza.test');
  assert.equal((await deputy.post(`/api/papers/${id}/reassign`, { setterStaffId: deputyStaff })).status, 403, 'not a way round the lock');
  assert.equal((await rose.post(`/api/papers/${id}/reassign`, { setterStaffId: roseStaff })).status, 403);
  const moved = await rose.post(`/api/papers/${id}/reassign`, { setterStaffId: carolineStaff });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal((await mary.get(`/api/papers/${id}`)).status, 403, 'the old teacher loses it');
  assert.equal((await mary.put(`/api/papers/${id}/content`, { version, title: 'Still mine', content: {} })).status, 403);
  assert.ok(!(await mary.get('/api/papers')).body.papers.some((p: any) => p.id === id));
  assert.equal((await caroline.get(`/api/papers/${id}`)).body.content.items[1].answer, SECRET);
  assert.ok((await sys(`select 1 from audit_log where action = 'paper.reassigned' and entity_id = $1`, [id])).rows.length);
  const now = (await caroline.get(`/api/papers/${id}`)).body.version;
  await caroline.post(`/api/papers/${id}/submit`, { version: now });
  assert.equal((await deputy.post(`/api/papers/${id}/reassign`, { setterStaffId: maryStaff })).status, 409);
  // A teacher who leaves loses the paper too.
  await sys(`update staff set status = 'exited' where id = $1`, [carolineStaff]);
  assert.equal((await caroline.get(`/api/papers/${id}`)).status, 403);
  await sys(`update staff set status = 'active' where id = $1`, [carolineStaff]);
});

test('pictures follow the paper’s lock', async () => {
  const id = await start(mary);
  for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', `data:image/jpeg;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`, 'hello'])
    assert.equal((await mary.post(`/api/papers/${id}/images`, { image: bad })).status, 422);
  const big = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(1_210_000)]).toString('base64')}`;
  assert.equal((await mary.post(`/api/papers/${id}/images`, { image: big })).status, 422);
  const up = await mary.post(`/api/papers/${id}/images`, { image: pixel() });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const url = `/api/papers/${id}/images/${up.body.id}`;
  const img = await bytesOf(mary, url);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.match(img.headers.get('cache-control')!, /private/);
  for (const c of [rose, caroline, deputy, bursar, parent]) assert.equal((await bytesOf(c, url)).status, 403);
  assert.equal((await bytesOf(other, url)).status, 404);
  assert.equal((await app.request(url)).status, 401);

  // A picture cannot be reached through, or used in, someone else's paper.
  const hers = (await caroline.get('/api/papers/meta')).body.pairs[0];
  const theirs = (await caroline.post('/api/papers', { classId: hers.classId, subjectId: hers.subjectId })).body.id;
  assert.equal((await bytesOf(caroline, `/api/papers/${theirs}/images/${up.body.id}`)).status, 404);
  await write(caroline, theirs, (x) => ((x.items[1] as any).image = { id: up.body.id, size: 'small', ratio: 1 }));
  assert.equal((await caroline.get(`/api/papers/${theirs}`)).body.content.items[1].image, null);

  const version = await write(mary, id, (x) => ((x.items[1] as any).image = { id: up.body.id, size: 'small', ratio: 1 }));
  // A copy brings its own pictures.
  const copy = await mary.post('/api/papers', { classId, subjectId: english, copyOf: id });
  assert.equal(copy.status, 201, JSON.stringify(copy.body));
  const copied = (await mary.get(`/api/papers/${copy.body.id}`)).body.content.items[1].image.id;
  assert.notEqual(copied, up.body.id);
  assert.equal((await bytesOf(mary, `/api/papers/${copy.body.id}/images/${copied}`)).status, 200);
  assert.equal((await deputy.post('/api/papers', { classId, subjectId: english, copyOf: id })).status, 403, 'copying is not a way in');

  await mary.post(`/api/papers/${id}/submit`, { version });
  assert.equal((await bytesOf(rose, url)).status, 200, 'a reviewer sees it once it is sent');
  assert.equal((await bytesOf(caroline, url)).status, 403);

  const many = await start(mary);
  await sys(`insert into exam_paper_images (institution_id, paper_id, image) select $1, $2, 'data:image/jpeg;base64,AAAA' from generate_series(1, 30)`, [school, many]);
  assert.equal((await mary.post(`/api/papers/${many}/images`, { image: pixel(3) })).status, 422, '30 pictures at most');
});

test('who opened this paper', async () => {
  const id = await submitted();
  await deputy.get(`/api/papers/${id}`);
  await deputy.get(`/api/papers/${id}`);
  await deputy.post(`/api/papers/${id}/print`, { what: 'answers' });
  await caroline.get(`/api/papers/${id}`);
  await rose.post(`/api/papers/${id}/approve`);
  const log = (await mary.get(`/api/papers/${id}/opens`)).body.opens;
  const lines = log.map((l: any) => `${l.who.split(' ')[0]} ${l.action}`);
  for (const x of ['Mary create', 'Mary open', 'Mary edit', 'Mary submit', 'Peter open', 'Peter print_answers', 'Rose approve']) assert.ok(lines.includes(x), x);
  assert.equal(lines.filter((l: string) => l === 'Peter open').length, 1, 'a refresh is not a second visit');
  assert.ok(!lines.some((l: string) => l.startsWith('Caroline')), 'a refused person did not open it');
  assert.equal((await rose.get(`/api/papers/${id}/opens`)).status, 200);
  assert.equal((await caroline.get(`/api/papers/${id}/opens`)).status, 403);
});

test('limits, safe content and templates', async () => {
  const id = await start(mary);
  const p = (await mary.get(`/api/papers/${id}`)).body;
  const put = (items: unknown[], title = 'Limits') => mary.put(`/api/papers/${id}/content`, { version: p.version, title, content: { ...p.content, items } });
  assert.equal((await put(Array.from({ length: 151 }, () => question('short', { text: 'x' })))).status, 422);
  assert.equal((await put(Array.from({ length: 150 }, () => question('short', { text: 'x'.repeat(3000) })))).status, 422, 'over 400 KB');
  assert.equal((await put([question('short', { text: 'x'.repeat(4001) })])).status, 422);
  assert.equal((await put([question('short', { marks: 500 })])).status, 422);
  assert.equal((await put([], ' ')).status, 422);
  assert.equal((await put([{ ...question('short', { text: 'ok' }), html: '<b>x</b>' }])).status, 200);
  assert.ok(!('html' in (await mary.get(`/api/papers/${id}`)).body.content.items[0]), 'unknown fields are dropped');
  assert.equal((await mary.get('/api/papers/not-an-id')).status, 404);

  for (const lang of ['en', 'sw'] as const)
    for (const t of TEMPLATES) {
      const c = buildTemplate(t.key, { lang, tertiary: false, classLabel: 'Grade 8', term: 'Term 3 2026' });
      assert.equal(totalMarks(zContent.parse(c)), t.marks ?? 0, `${t.key} adds up`);
      assert.equal(c.target, t.marks);
    }
  const kis = (await deputy.get('/api/papers/meta')).body.pairs.find((x: any) => x.subjectName === 'Kiswahili');
  const sw = await deputy.post('/api/papers', { classId: kis.classId, subjectId: kis.subjectId, template: 'cat' });
  assert.equal((await deputy.get(`/api/papers/${sw.body.id}`)).body.content.lang, 'sw', 'a Kiswahili paper speaks Kiswahili');

  assert.equal((await mary.del(`/api/papers/${id}`)).status, 200);
  assert.equal((await mary.get(`/api/papers/${id}`)).status, 404);
});

test('a paper for a sitting on the exam timetable takes its name and time', async () => {
  const e = (await sys(`select e.id, e.class_id, e.subject_id, es.name, extract(epoch from (e.ends_at - e.starts_at)) / 60 as minutes from exam_papers e join exam_sessions es on es.id = e.session_id where e.institution_id = $1 and exists (select 1 from class_subjects cs where cs.class_id = e.class_id and cs.subject_id = e.subject_id) limit 1`, [school])).rows[0];
  const r = await deputy.post('/api/papers', { classId: e.class_id, subjectId: e.subject_id, examPaperId: e.id, template: 'blank' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(r.body.title.startsWith(e.name));
  assert.ok((await deputy.get(`/api/papers/${r.body.id}`)).body.content.header.time);
  const wrong = (await deputy.get('/api/papers/meta')).body.pairs.find((x: any) => x.subjectId !== e.subject_id);
  assert.equal((await deputy.post('/api/papers', { classId: wrong.classId, subjectId: wrong.subjectId, examPaperId: e.id })).status, 422);
});

test('question ideas: off without a key, only for the teacher, and checked before they are shown', async () => {
  const id = await start(mary);
  assert.equal((await mary.get(`/api/papers/${id}`)).body.ai, false);
  assert.equal((await mary.post(`/api/papers/${id}/ai/suggest`, { topic: 'Nouns' })).status, 404);
  let sent: any;
  setPaperAi({
    name: 'mock',
    suggest: async (i) => ((sent = i), { questions: [{ type: 'mcq', text: 'Pick a noun', marks: 1, options: ['Run', 'Table', 'Blue', 'Softly'], correct: 1, isTrue: null, answer: '' }, { type: 'mcq', text: 'No choices', marks: 1, options: [], correct: null, isTrue: null, answer: '' }, { type: 'nonsense' }, 'rubbish'] }),
    readPhoto: async () => ({ questions: [] }),
  });
  assert.equal((await mary.get(`/api/papers/${id}`)).body.ai, true);
  const r = await mary.post(`/api/papers/${id}/ai/suggest`, { topic: 'Nouns', count: 4 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.questions.length, 1);
  assert.equal(r.body.questions[0].correct, 1);
  assert.deepEqual(Object.keys(sent).sort(), ['count', 'difficulty', 'lang', 'level', 'subject', 'topic', 'type']);
  assert.equal((await mary.get(`/api/papers/${id}`)).body.content.items.length, 0, 'nothing is added by itself');
  assert.equal((await deputy.post(`/api/papers/${id}/ai/suggest`, { topic: 'Nouns' })).status, 403);
  assert.equal((await mary.post(`/api/papers/${id}/ai/photo`, { image: pixel() })).status, 422, 'nothing readable');
  setPaperAi({ name: 'mock', suggest: async () => { throw new Error('down'); }, readPhoto: async () => null });
  assert.equal((await mary.post(`/api/papers/${id}/ai/suggest`, { topic: 'Nouns' })).status, 502);
  setPaperAi(null);
  assert.deepEqual(validateQuestions(null, 5), []);
  assert.deepEqual(validateQuestions({ questions: 'x' }, 5), []);
});

test('demo: the sample papers are there', async () => {
  const mine = (await mary.get('/api/papers')).body.papers;
  const approved = mine.find((p: any) => p.status === 'approved' && p.title === 'End of term assessment');
  assert.ok(approved);
  assert.equal(approved.totalMarks, 34);
  assert.equal((await mary.get(`/api/papers/${approved.id}`)).body.content.target, 34);
  assert.ok((await deputy.get('/api/papers')).body.papers.some((p: any) => p.status === 'submitted' && p.title === 'Energy and plants test'));
});

test('before the database update the page says so instead of breaking', async () => {
  // A fresh copy of the module has not yet noticed the tables.
  const fresh = await import(`../src/operations/papers/routes.js?fresh=${Date.now()}`);
  await sys('alter table exam_paper_opens rename to exam_paper_opens_later');
  try {
    assert.equal(await withSystem((tx) => fresh.papersReady(tx)), false);
  } finally {
    await sys('alter table exam_paper_opens_later rename to exam_paper_opens');
  }
  assert.equal(await withSystem((tx) => fresh.papersReady(tx)), true);
});

test('the database update is safe to run twice', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../migrations/0034_exam_papers.sql', import.meta.url), 'utf8');
  await withSystem((tx) => tx.exec(sql));
  assert.equal((await mary.get('/api/papers')).status, 200);
});

test('pages: nothing lost, nothing over the edge, questions kept whole, no lonely headings', async () => {
  const { paginate } = await import('../../web/src/components/papers/paginate.js');
  type G = Parameters<typeof paginate>[0][number];
  const heights = new Map<string, number>();
  let seed = 5;
  const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n;
  for (let round = 0; round < 60; round++) {
    const groups: G[] = [{ kind: 'header', atoms: [{ key: 'h' }] }];
    heights.set('h', 250);
    for (let q = 0; q < 60; q++) {
      if (q % 12 === 0) groups.push({ kind: 'section', atoms: [{ key: `s${q}`, keep: true }] }), heights.set(`s${q}`, 40);
      const atoms = Array.from({ length: 1 + rnd(q % 9 === 0 ? 14 : 3) }, (_, i) => ({ key: `q${q}-${i}`, keep: i === 0 }));
      atoms.forEach((a) => heights.set(a.key, 20 + rnd(110)));
      groups.push({ kind: 'question', atoms });
    }
    const pages = paginate(groups, (k) => heights.get(k)!, 1000);
    const sum = (p: { key: string }[]) => p.reduce((a, x) => a + heights.get(x.key)!, 0);
    assert.deepEqual(pages.flat().map((a) => a.key), groups.flatMap((g) => g.atoms).map((a) => a.key), 'same pieces, same order');
    for (const p of pages) {
      assert.ok(p.length && sum(p) <= 1000, `page holds ${sum(p)}`);
      assert.notEqual(p[p.length - 1].key[0], 's', 'a heading is never last');
    }
    for (const g of groups) if (g.kind === 'question' && sum(g.atoms) <= 450) assert.equal(pages.filter((p) => p.some((a) => g.atoms.some((x) => x.key === a.key))).length, 1, 'a short question is never split');
  }
});
