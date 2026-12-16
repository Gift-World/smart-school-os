import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, Client, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

/** A database that has not had migration 0035 yet: admissions keeps working, the new parts stay hidden. */
let app: App;
before(async () => {
  app = await setup();
  await withSystem(async (tx) => {
    await tx.exec(`
      drop table admission_documents, admission_deposits, admission_places, returning_answers, returning_rounds, transfer_packs cascade;
      drop function eduos_claim_transfer(text);
      alter table admission_applications drop column offer_reply_by, drop column transfer_pack_id;
      alter table admission_settings drop column deposit_amount, drop column deposit_note;`);
  });
});

test('apply, offer, accept and enrol work; new features report that they are not available', async () => {
  const p = await new Client(app).login('principal@mwangaza.test');
  const parent = await new Client(app).login('parent@mwangaza.test');
  const slug = (await withSystem((tx) => tx.query<{ slug: string }>(`select slug from institutions where slug like 'mwangaza%'`))).rows[0].slug;
  const anon = new Client(app);
  const info = await anon.get(`/api/public/admissions/${slug}`);
  assert.equal(info.status, 200, JSON.stringify(info.body));
  assert.equal(info.body.faster, false);
  const applied = await anon.post(`/api/public/admissions/${slug}/apply`, {
    levelId: info.body.levels[0].id, firstName: 'Zuri', lastName: 'Kendi', gender: 'female', guardian: { fullName: 'Ann Kendi', phone: '0712000111', relationship: 'mother' }, consents: { core_records: true },
    draft: 'x'.repeat(30),
  });
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  const status = await anon.post(`/api/public/admissions/${slug}/status`, { reference: applied.body.reference, phone: '0712000111' });
  assert.equal(status.body.status, 'submitted', JSON.stringify(status.body));

  const id = (await p.get('/api/admissions/applications?q=zuri kendi')).body[0].id;
  assert.equal((await p.post(`/api/admissions/applications/${id}/status`, { status: 'offered' })).status, 200);
  assert.equal((await p.post(`/api/admissions/applications/${id}/status`, { status: 'accepted' })).status, 200);
  const d = await p.get(`/api/admissions/applications/${id}`);
  assert.equal(d.body.faster, false);
  const e = await p.post(`/api/admissions/applications/${id}/enrol`, { classId: d.body.classes[0].id });
  assert.equal(e.status, 201, JSON.stringify(e.body));

  const s = (await p.get('/api/admissions/settings')).body;
  assert.equal((await p.put('/api/admissions/settings', s.settings)).status, 200);
  assert.equal((await p.get('/api/admissions/desk')).body.available, false);
  assert.equal((await p.get('/api/admissions/places')).body.available, false);
  assert.equal((await p.get('/api/admissions/returning')).body.available, false);
  assert.equal((await p.get(`/api/students/${e.body.studentId}/transfer`)).body.available, false);
  assert.deepEqual((await parent.get('/api/portal/returning')).body, []);
  assert.deepEqual((await parent.get('/api/portal/transfers')).body, []);
  assert.equal((await p.put('/api/admissions/places', { intakeYear: 2027, places: [{ levelId: info.body.levels[0].id, places: 5 }] })).status, 503);
});

test('migration 0035 can be applied to that database, and running it twice is safe', async () => {
  const sql = readFileSync(new URL('../migrations/0035_faster_admissions.sql', import.meta.url), 'utf8');
  await withSystem((tx) => tx.exec(sql));
  await withSystem((tx) => tx.exec(sql));
  const p = await new Client(app).login('principal@mwangaza.test');
  const places = await p.get('/api/admissions/places');
  assert.equal(places.status, 200, JSON.stringify(places.body));
  assert.equal(places.body.available, true);
});
