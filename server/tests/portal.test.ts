import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';

let app: App;
let baraka: string;
let otherLearner: string;
before(async () => {
  app = await setup();
  baraka = (await idOf(`select id from students where first_name = 'Baraka' and last_name = 'Odhiambo'`))!;
  otherLearner = (await idOf(`select s.id from students s join classes c on c.id = s.class_id where c.name = 'Grade 8 Blue' and s.id <> $1 and s.user_id is null limit 1`, [baraka]))!;
});

test("parent sees their child's day: lessons, results, contacts, consent; not other children", async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const r = await parent.get(`/api/portal/child/${baraka}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.relation, 'guardian');
  assert.equal(r.body.child.firstName, 'Baraka');
  assert.ok(r.body.child.classTeacher, 'class teacher contact');
  assert.ok(Array.isArray(r.body.lessons));
  assert.ok(r.body.results.length > 0, 'recent results');
  assert.ok(r.body.consents.some((c: any) => c.purpose === 'sms_notifications'));
  assert.ok(r.body.pickup.length > 0);
  assert.equal((await parent.get(`/api/portal/child/${otherLearner}`)).status, 404);
});

test('learner sees their own day (no consent settings), not a classmate', async () => {
  const learner = await new Client(app).login('student@mwangaza.test');
  const r = await learner.get(`/api/portal/child/${baraka}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.relation, 'self');
  assert.equal(r.body.consents.length, 0);
  assert.equal((await learner.get(`/api/portal/child/${otherLearner}`)).status, 404);
  assert.equal((await learner.post(`/api/portal/child/${baraka}/notes`, { kind: 'message', body: 'hello' })).status, 403);
});

test('tell the school: parent note reaches the class teacher, who replies; parent sees the reply', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const sent = await parent.post(`/api/portal/child/${baraka}/notes`, { kind: 'absence', body: 'Baraka has a fever and will stay home.' });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));

  const teacher = await new Client(app).login('teacher@mwangaza.test'); // class teacher of Grade 8 Blue
  const notes = await teacher.get('/api/portal/notes');
  assert.equal(notes.status, 200);
  const note = notes.body.find((n: any) => n.id === sent.body.id);
  assert.ok(note, 'teacher sees the note');
  assert.equal(note.kind, 'absence');
  const reply = await teacher.post(`/api/portal/notes/${note.id}/reply`, { reply: 'Thank you, get well soon Baraka.' });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));

  const day = await parent.get(`/api/portal/child/${baraka}`);
  const mine = day.body.notes.find((n: any) => n.id === sent.body.id);
  assert.equal(mine.status, 'replied');
  assert.match(mine.reply, /get well soon/);

  // Another school's principal cannot see it.
  const other = await new Client(app).login('principal@lakeview.test');
  const theirs = await other.get('/api/portal/notes');
  assert.ok(!(theirs.body ?? []).some((n: any) => n.id === sent.body.id));
});

test('parent changes consent: recorded as a new consent row', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  assert.equal((await parent.post(`/api/portal/child/${baraka}/consents`, { purpose: 'photos', granted: false })).status, 200);
  let day = await parent.get(`/api/portal/child/${baraka}`);
  assert.equal(day.body.consents.find((c: any) => c.purpose === 'photos').granted, false);
  assert.equal((await parent.post(`/api/portal/child/${baraka}/consents`, { purpose: 'photos', granted: true })).status, 200);
  day = await parent.get(`/api/portal/child/${baraka}`);
  assert.equal(day.body.consents.find((c: any) => c.purpose === 'photos').granted, true);
  assert.equal((await parent.post(`/api/portal/child/${baraka}/consents`, { purpose: 'core_records', granted: false })).status, 422, 'core records consent cannot be withdrawn here');
});
