import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

let app: App;
before(async () => {
  app = await setup();
});

test('messages can go to a typed phone number or email, without anyone on the system', async () => {
  const principal = await new Client(app).login('principal@mwangaza.test');
  const audience = { type: 'people', numbers: ['0739 063 529'], emails: ['Visitor@Example.com'] };
  const body = 'Dear {guardian}, the school gate closes at 5pm today.';

  const preview = await principal.post('/api/messages/preview', { audience, body });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.recipients, 2);
  assert.equal(preview.body.emails, 1);
  assert.equal(preview.body.segments, 1, 'only the SMS counts toward cost');
  const sms = preview.body.sample.find((s: any) => s.kind === 'number');
  assert.equal(sms.phone, '+254739063529', 'normalised to the school country');
  assert.equal(sms.body, 'Dear Parent, the school gate closes at 5pm today.', 'a bare number is greeted generically');

  const sent = await principal.post('/api/messages/send', { audience, body });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  const rows = await withSystem(async (tx) => (await tx.query<any>(`select channel, to_address from notifications where entity_id = $1 order by channel`, [sent.body.batchId])).rows);
  assert.deepEqual(rows.map((r) => [r.channel, r.to_address]), [['email', 'visitor@example.com'], ['sms', '+254739063529']]);

  const bad = await principal.post('/api/messages/preview', { audience: { type: 'people', numbers: ['12345'] }, body });
  assert.equal(bad.status, 422);
  const empty = await principal.post('/api/messages/preview', { audience: { type: 'people' }, body });
  assert.equal(empty.status, 422);
});
