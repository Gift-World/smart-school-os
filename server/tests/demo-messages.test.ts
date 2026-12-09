import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { queueMessage } from '../src/core/messaging/outbox.js';

let app: App;
const saved = { u: process.env.AT_USERNAME, k: process.env.AT_API_KEY };

before(async () => {
  app = await setup();
  void app;
  // Pretend real SMS is configured; nothing may leave for a demo school.
  process.env.AT_USERNAME = 'live-test';
  process.env.AT_API_KEY = 'not-a-real-key';
});
after(() => {
  process.env.AT_USERNAME = saved.u;
  process.env.AT_API_KEY = saved.k;
  if (saved.u === undefined) delete process.env.AT_USERNAME;
  if (saved.k === undefined) delete process.env.AT_API_KEY;
});

test('demo schools never send real SMS, even with a live provider configured', async () => {
  const status = await withSystem(async (tx) => {
    const inst = (await tx.query<{ id: string }>(`select id from institutions where is_demo limit 1`)).rows[0];
    assert.ok(inst, 'a demo institution exists');
    const id = await queueMessage(tx, { institutionId: inst.id, to: '+254700000000', template: 'custom', body: 'Test' });
    return (await tx.query<{ status: string; provider: string }>(`select status, provider from notifications where id = $1`, [id])).rows[0];
  });
  assert.equal(status.status, 'simulated');
  assert.equal(status.provider, 'simulated');
});

test('a real school uses the live provider', async () => {
  const row = await withSystem(async (tx) => {
    const inst = (await tx.query<{ id: string }>(`select id from institutions limit 1`)).rows[0];
    await tx.query(`update institutions set is_demo = false where id = $1`, [inst.id]);
    const id = await queueMessage(tx, { institutionId: inst.id, to: '+254700000000', template: 'custom', body: 'Test' });
    const r = (await tx.query<{ status: string; provider: string }>(`select status, provider from notifications where id = $1`, [id])).rows[0];
    // Undo before the queued send fires: roll back by throwing.
    throw Object.assign(new Error('rollback'), { r });
  }).catch((e) => e.r);
  assert.equal(row.provider, 'africastalking');
  assert.equal(row.status, 'queued');
});
