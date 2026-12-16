import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, Client, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

/** A database without migration 0038: the new screens say so, and everything older keeps working. */
let app: App;
before(async () => {
  app = await setup();
  await withSystem((tx) =>
    tx.exec(`drop table school_sites, school_files, website_reads cascade;
      alter table announcements drop column public_at; alter table calendar_events drop column public_at;`),
  );
});

test('nothing breaks, and the new parts say they are not ready', async () => {
  const p = await new Client(app).login('principal@mwangaza.test');
  const s = await p.get('/api/website');
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.available, false);
  const png = `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000400806', 'hex'), Buffer.alloc(100)]).toString('base64')}`;
  assert.equal((await p.post('/api/website/read', { url: 'https://school.ac.ke' })).status, 503);
  assert.equal((await p.post('/api/website/apply', { url: 'https://school.ac.ke', items: [] })).status, 503);
  assert.equal((await p.put('/api/website/published', { on: true })).status, 503);
  assert.equal((await p.put('/api/institution/logo', { image: png })).status, 503);
  assert.equal((await p.del('/api/institution/logo')).status, 200);
  assert.equal((await p.patch('/api/institution', { logoUrl: 'https://school.test/logo.png' })).status, 200);
  const slug = s.body.slug;
  const anon = new Client(app);
  assert.equal((await anon.get(`/api/public/school/${slug}`)).status, 404);
  assert.equal((await anon.get(`/api/public/embed/${slug}/news`)).status, 404);
  assert.equal((await anon.get('/api/public/logos/00000000-0000-4000-8000-000000000000')).status, 404);
  assert.equal((await anon.get('/api/public/school-photos/00000000-0000-4000-8000-000000000000')).status, 404);
  assert.equal((await anon.get(`/api/public/admissions/${slug}`)).status, 200);
  assert.equal((await p.get('/api/announcements')).status, 200);
});

test('after the migration it works without a restart', async () => {
  await withSystem((tx) => tx.exec(readFileSync(new URL('../migrations/0038_school_website.sql', import.meta.url), 'utf8')));
  const p = await new Client(app).login('principal@mwangaza.test');
  assert.equal((await p.get('/api/website')).body.available, true);
});
