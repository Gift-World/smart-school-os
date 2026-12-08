import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { addDays, localDate } from '../src/core/lib/time.js';

let app: App;
let imara: string;
const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const as = (email: string) => new Client(app).login(email);
const houseId = (name: string) => idOf(`select id from boarding_houses where institution_id = $1 and name = $2`, [imara, name]);
const tomorrow = () => addDays(localDate(new Date(), 'Africa/Nairobi'), 1);

/** A boarder in the given house with no open exeat. */
async function freeBoarder(house: string, skip: string[] = []) {
  const r = await sys<{ id: string }>(
    `select a.student_id as id from boarding_allocations a join boarding_houses h on h.id = a.house_id
     where h.institution_id = $1 and h.name = $2 and not (a.student_id = any($3::uuid[]))
       and not exists (select 1 from boarding_exeats e where e.student_id = a.student_id and e.status in ('requested','approved','out'))
       and not exists (select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = a.student_id and g.user_id is not null)
     order by a.student_id limit 1`,
    [imara, house, skip],
  );
  return r[0].id;
}

before(async () => {
  app = await setup();
  imara = (await idOf(`select id from institutions where name = 'Imara Senior School'`))!;
});

test('boarding is seeded only where schools take boarders', async () => {
  const counts = await sys<{ name: string; houses: number; boarders: number }>(
    `select i.name, (select count(*)::int from boarding_houses h where h.institution_id = i.id) as houses,
       (select count(*)::int from boarding_allocations a where a.institution_id = i.id) as boarders from institutions i`,
  );
  const by = Object.fromEntries(counts.map((c) => [c.name, c]));
  for (const n of ['Imara Senior School', 'Kisima Secondary School', 'Kilele University']) assert.ok(by[n].houses >= 3 && by[n].boarders > 20, `${n} has boarding`);
  for (const n of ['Hekima Primary School', 'Mwangaza Comprehensive School', 'Lakeview Senior School']) assert.equal(by[n]?.houses ?? 0, 0, `${n} has no boarding`);
  // Every allocated bed belongs to the boarder's house; no bed is shared.
  const bad = await sys(`select 1 from boarding_allocations a join boarding_beds b on b.id = a.bed_id where b.house_id <> a.house_id`);
  assert.equal(bad.length, 0);

  const principal = await as('principal@imara.test');
  const o = await principal.get('/api/boarding');
  assert.equal(o.status, 200);
  assert.equal(o.body.enabled, true);
  assert.equal(o.body.houses.length, 4);
  assert.ok(o.body.totals.overdue >= 1, 'an overdue return is flagged');
  assert.ok(o.body.fees, 'managers see the boarding fees note');
  const hekima = await (await as('principal@hekima.test')).get('/api/boarding');
  assert.equal(hekima.body.enabled, false);
});

test('roll call: the house parent marks their own house only, and missing boarders raise an alert', async () => {
  const elgon = (await houseId('Elgon House'))!;
  const kerio = (await houseId('Kerio House'))!;
  const teacher = await as('teacher@imara.test'); // house mistress of Elgon House
  const sheet = await teacher.get(`/api/boarding/roll-call?houseId=${elgon}&session=evening`);
  assert.equal(sheet.status, 200);
  assert.ok(sheet.body.boarders.length > 5);
  assert.equal((await teacher.get(`/api/boarding/roll-call?houseId=${kerio}&session=evening`)).status, 403);

  const marks = sheet.body.boarders.map((b: any, i: number) => ({ studentId: b.studentId, status: i === 0 ? 'absent' : b.suggested }));
  const saved = await teacher.post('/api/boarding/roll-call', { houseId: elgon, session: 'evening', marks });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.missing, 1);
  assert.ok(saved.body.alerted >= 2, 'house parent and leaders alerted');
  const alerts = await sys(`select to_user_id from notifications where entity = 'boarding_roll_call' and entity_id = $1 and channel = 'in_app'`, [saved.body.id]);
  const principalId = (await idOf(`select id from users where email = 'principal@imara.test'`))!;
  assert.ok(alerts.some((a) => a.to_user_id === principalId), 'the principal is told');
  // Saving again does not re-alert for the same learner.
  const again = await teacher.post('/api/boarding/roll-call', { houseId: elgon, session: 'evening', marks });
  assert.equal(again.body.alerted, 0);

  // Marking a boarder from another house is refused.
  const stranger = await freeBoarder('Kerio House');
  assert.equal((await teacher.post('/api/boarding/roll-call', { houseId: elgon, session: 'evening', marks: [{ studentId: stranger, status: 'present' }] })).status, 422);
  // A teacher who looks after no house, and the bursar, cannot take roll call.
  const other = await as('sarah.kosgei@imara.test');
  assert.equal((await other.get('/api/boarding')).status, 403);
  assert.equal((await other.post('/api/boarding/roll-call', { houseId: elgon, session: 'evening', marks })).status, 403);
  assert.equal((await (await as('bursar@imara.test')).post('/api/boarding/roll-call', { houseId: kerio, session: 'morning', marks })).status, 403);
  // The duty card shows the house parent's house.
  const duty = await teacher.get('/api/boarding/duty');
  assert.equal(duty.body.show, true);
  assert.deepEqual(duty.body.houses.map((h: any) => h.name), ['Elgon House']);
  assert.equal((await other.get('/api/boarding/duty')).body.show, false);
});

test('exeat: sign-out only to an authorised guardian, then back in, with SMS', async () => {
  const principal = await as('principal@imara.test');
  const studentId = await freeBoarder('Kerio House');
  const e = await principal.post('/api/boarding/exeats', { studentId, kind: 'exeat', reason: 'Family wedding in Eldoret', departDate: tomorrow(), departTime: '14:00', returnDate: addDays(tomorrow(), 2), returnTime: '17:00', approve: true });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  assert.equal(e.body.status, 'approved');
  // Only one open exeat at a time.
  assert.equal((await principal.post('/api/boarding/exeats', { studentId, reason: 'Again', departDate: tomorrow(), departTime: '14:00', returnDate: addDays(tomorrow(), 1), returnTime: '17:00' })).status, 409);

  // An uncle who is linked but not on the pick-up list.
  const [uncle] = await sys<{ id: string }>(`insert into guardians (institution_id, full_name, phone, relationship) values ($1,'Kiprop Uncle Tanui','+254722999888','uncle') returning id`, [imara]);
  await sys(`insert into student_guardians (institution_id, student_id, guardian_id, is_primary, can_pickup) values ($1,$2,$3,false,false)`, [imara, studentId, uncle.id]);
  const security = await as('security@imara.test');
  const collectors = await security.get(`/api/boarding/exeats/${e.body.id}/collectors`);
  assert.equal(collectors.status, 200);
  assert.equal(collectors.body.selfAllowed, false);
  assert.ok(collectors.body.guardians.some((g: any) => g.id === uncle.id && !g.canPickup));
  const refused = await security.post(`/api/boarding/exeats/${e.body.id}/sign-out`, { guardianId: uncle.id });
  assert.equal(refused.status, 403);
  assert.equal((await security.post(`/api/boarding/exeats/${e.body.id}/sign-out`, {})).status, 422);
  assert.equal((await security.post(`/api/boarding/exeats/${e.body.id}/sign-out`, { self: true })).status, 403, 'school learners cannot sign themselves out');
  assert.equal((await sys(`select status from boarding_exeats where id = $1`, [e.body.id]))[0].status, 'approved');

  const parent = collectors.body.guardians.find((g: any) => g.canPickup);
  const out = await security.post(`/api/boarding/exeats/${e.body.id}/sign-out`, { guardianId: parent.id });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.ok(out.body.sms, 'SMS attempted (consent decides)');
  assert.equal((await sys(`select status, collector_name from boarding_exeats where id = $1`, [e.body.id]))[0].status, 'out');
  const gate = await security.get('/api/boarding/gate');
  assert.ok(gate.body.out.some((x: any) => x.id === e.body.id));
  // A teacher with no house cannot sign anyone back in.
  assert.equal((await (await as('sarah.kosgei@imara.test')).post(`/api/boarding/exeats/${e.body.id}/sign-in`, {})).status, 403);
  const back = await security.post(`/api/boarding/exeats/${e.body.id}/sign-in`, { note: 'Back before supper' });
  assert.equal(back.status, 200);
  assert.equal((await sys(`select status from boarding_exeats where id = $1`, [e.body.id]))[0].status, 'returned');
  assert.equal((await security.post(`/api/boarding/exeats/${e.body.id}/sign-in`, {})).status, 409);
});

test('guardians see their own boarder only and can request an exeat in the portal', async () => {
  const parent = await as('parent@imara.test');
  const kids = await sys<{ id: string; first_name: string }>(
    `select s.id, s.first_name from students s join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id join users u on u.id = g.user_id where u.email = 'parent@imara.test' order by s.first_name`,
  );
  const kevin = kids.find((k) => k.first_name === 'Kevin')!.id;
  const mine = await parent.get(`/api/boarding/learners/${kevin}`);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.boarder, true);
  assert.ok(mine.body.house);
  assert.equal(mine.body.canRequest, true);
  const other = await freeBoarder('Elgon House');
  assert.equal((await parent.get(`/api/boarding/learners/${other}`)).status, 404);

  const req = await parent.post('/api/boarding/exeats', { studentId: kevin, kind: 'exeat', reason: 'Grandmother’s burial in Nandi Hills', departDate: tomorrow(), departTime: '15:00', returnDate: addDays(tomorrow(), 2), returnTime: '17:00', approve: true });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  assert.equal(req.body.status, 'requested', 'parents cannot self-approve');
  assert.equal((await sys(`select requested_via from boarding_exeats where id = $1`, [req.body.id]))[0].requested_via, 'portal');
  assert.equal((await parent.post('/api/boarding/exeats', { studentId: other, reason: 'Not my child', departDate: tomorrow(), departTime: '15:00', returnDate: addDays(tomorrow(), 1), returnTime: '17:00' })).status, 404);
  assert.equal((await parent.post(`/api/boarding/exeats/${req.body.id}/decide`, { approve: true })).status, 403);
  assert.equal((await parent.get('/api/boarding')).status, 403);

  const principal = await as('principal@imara.test');
  assert.equal((await principal.post(`/api/boarding/exeats/${req.body.id}/decide`, { approve: false })).status, 422, 'a decline needs a reason');
  assert.equal((await principal.post(`/api/boarding/exeats/${req.body.id}/decide`, { approve: true, note: 'Safe travels' })).status, 200);
  const after = await parent.get(`/api/boarding/learners/${kevin}`);
  assert.equal(after.body.exeats[0].status, 'approved');
  assert.equal(after.body.canRequest, false);
  assert.equal((await parent.post(`/api/boarding/exeats/${req.body.id}/cancel`)).status, 200);
});

test('boarding data stays inside its school', async () => {
  const outsider = await as('principal@lakeview.test');
  const boarder = await freeBoarder('Kerio House');
  assert.equal((await outsider.get(`/api/boarding/learners/${boarder}`)).status, 404);
  const o = await outsider.get('/api/boarding');
  assert.equal(o.status, 200);
  assert.equal(o.body.enabled, false);
  assert.equal(o.body.houses.length, 0);
  const [ex] = await sys<{ id: string }>(`select id from boarding_exeats where institution_id = $1 and status = 'requested' limit 1`, [imara]);
  assert.equal((await outsider.post(`/api/boarding/exeats/${ex.id}/decide`, { approve: true })).status, 404);
  const kerio = (await houseId('Kerio House'))!;
  assert.equal((await outsider.get(`/api/boarding/roll-call?houseId=${kerio}`)).status, 404);
  assert.equal((await outsider.put('/api/boarding/allocations', { studentId: boarder, houseId: kerio })).status, 404);
});
