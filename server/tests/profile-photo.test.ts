import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, type App } from './helpers.js';

let app: App;
before(async () => {
  app = await setup();
});

// 1x1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('profile photo: upload, shown in /auth/me, visible to colleagues only, removable', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.get('/api/auth/me')).body.user.photoUrl, null);

  assert.equal((await teacher.put('/api/me/photo', { photo: 'data:text/html;base64,PGgxPg==' })).status, 422);
  const up = await teacher.put('/api/me/photo', { photo: PNG });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const me = (await teacher.get('/api/auth/me')).body.user;
  assert.match(me.photoUrl, /^\/api\/users\/[0-9a-f-]+\/photo\?v=\d+$/);

  const colleague = await new Client(app).login('principal@mwangaza.test');
  const res = await app.request(me.photoUrl, { headers: { cookie: colleague.cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');

  const outsider = await new Client(app).login('principal@lakeview.test');
  assert.equal((await app.request(me.photoUrl, { headers: { cookie: outsider.cookie } })).status, 404, 'other schools cannot see it');
  assert.equal((await app.request(me.photoUrl)).status, 401);

  assert.equal((await teacher.req('DELETE', '/api/me/photo')).status, 200);
  assert.equal((await teacher.get('/api/auth/me')).body.user.photoUrl, null);
});
