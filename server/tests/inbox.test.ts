import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

let app: App;
before(async () => {
  app = await setup();
});

test('notification bell: own messages and announcements, no secrets, read marker', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const me = (await parent.get('/api/auth/me')).body;
  const userId = me.user.id;
  const inst = me.institution.id;
  await withSystem(async (tx) => {
    await tx.query(`insert into notifications (institution_id, channel, to_address, to_user_id, template, body, status) values ($1,'sms','+254700000001',$2,'absence_alert','Your child was absent today','simulated')`, [inst, userId]);
    await tx.query(`insert into notifications (institution_id, channel, to_address, to_user_id, template, body, status) values ($1,'email','x@y.z',$2,'password_reset','SECRET LINK','simulated')`, [inst, userId]);
  });
  const principal = await new Client(app).login('principal@mwangaza.test');
  assert.equal((await principal.post('/api/announcements', { title: 'Sports day', body: 'Friday from 9am', audience: ['parents'] })).status, 201);
  assert.equal((await principal.post('/api/announcements', { title: 'Staff only', body: 'Meeting at 4', audience: ['staff'] })).status, 201);

  const r = await parent.get('/api/me/notifications');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const titles = r.body.items.map((i: any) => i.title);
  assert.ok(titles.includes('Attendance'));
  assert.ok(titles.includes('Sports day'));
  assert.ok(!titles.includes('Staff only'), 'parents do not see staff announcements');
  assert.ok(!JSON.stringify(r.body).includes('SECRET'), 'no password-reset links');
  assert.ok(r.body.unread >= 2);

  assert.equal((await parent.post('/api/me/notifications/read')).status, 200);
  assert.equal((await parent.get('/api/me/notifications')).body.unread, 0);

  // Someone else never sees the parent's messages.
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.ok(!(await teacher.get('/api/me/notifications')).body.items.some((i: any) => i.body.includes('absent today')));
  void idOf;
});
