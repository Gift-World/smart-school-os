import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, type App } from './helpers.js';

let app: App;
before(async () => {
  app = await setup();
});

test('demo house parent sees their boarding house, not finance', async () => {
  const c = await new Client(app).login('matron@imara.test');
  const me = (await c.get('/api/auth/me')).body;
  assert.equal(me.activeRole.key, 'house_parent');
  assert.ok(me.permissions.includes('boarding.house'));
  const b = await c.get('/api/boarding');
  assert.equal(b.status, 200, JSON.stringify(b.body).slice(0, 200));
  assert.equal((await c.get('/api/dashboard/principal')).status, 403);
  assert.ok(!me.permissions.includes('finance.view'));
});

test('demo storekeeper manages stores, not finance or learners', async () => {
  const c = await new Client(app).login('storekeeper@mwangaza.test');
  const me = (await c.get('/api/auth/me')).body;
  assert.equal(me.activeRole.key, 'storekeeper');
  assert.equal((await c.get('/api/inventory')).status, 200);
  assert.ok(!me.permissions.includes('finance.view'));
  assert.ok(!me.permissions.includes('students.view'));
});
