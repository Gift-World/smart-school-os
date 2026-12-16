import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, signupVerification, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

/** The app is live before update 0036 is run on the database: sign-up, setup and daily work still go through. */
let app: App;
before(async () => {
  app = await setup();
  await withSystem((tx) => tx.exec(`alter table institutions drop column sections, drop column day_boarding, drop column ownership, drop column learner_mix, drop column website, drop column division_word;
    alter table levels drop column curriculum; alter table subjects drop column offered_in;`));
});

test('sign-up, setup, classes and the account still work', async () => {
  const c = new Client(app);
  const r = await c.post('/api/auth/register-institution', { institution: { name: 'Before Update', country: 'KE', region: 'Nakuru', sections: ['pre_primary', 'primary', 'junior'], dayBoarding: 'day' }, admin: { fullName: 'Lilian Achieng', email: 'h@before.test', password: 'SetupSchool2027' }, consent: true, verification: await signupVerification(c, 'h@before.test') });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const s = (await c.get('/api/academics/suggest')).body;
  assert.equal(s.canMix, false);
  const made = await c.post('/api/academics/setup', { yearName: '2027', periods: s.periods, levels: s.levels.filter((l: any) => l.on).map((l: any) => ({ name: l.name, stage: l.stage, curriculum: l.curriculum, classes: true })), subjects: s.subjects.filter((x: any) => x.on).map(({ name, kind, stages, offeredIn }: any) => ({ name, kind, stages, offeredIn })), departments: [] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await c.put('/api/academics/profile', { dayBoarding: 'day' })).status, 503);
  const p = await new Client(app).login('principal@mwangaza.test');
  for (const path of ['/api/auth/me', '/api/academics', '/api/academics/suggest', '/api/sections/today', '/api/dashboard', '/api/classes']) assert.ok((await p.get(path)).status !== 500, path);
  const level = (await p.get('/api/academics')).body.levels[0];
  assert.equal((await p.post('/api/classes', { levelId: level.id, stream: 'Zebra' })).status, 201);
});
