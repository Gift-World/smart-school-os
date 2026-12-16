import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { clock } from '../src/core/lib/time.js';

let app: App;
let school: string;
let teacherUser: string;
const kinds = (r: { body: any }) => r.body.cards.map((c: any) => c.kind) as string[];
const sys = (sql: string, params: unknown[] = []) => withSystem((tx) => tx.query<any>(sql, params));
const role = (key: string) => idOf(`select id from roles where institution_id = $1 and key = $2`, [school, key]);

before(async () => {
  app = await setup();
  school = (await idOf(`select id from institutions where name = 'Mwangaza Comprehensive School'`))!;
  teacherUser = (await idOf(`select id from users where email = 'teacher@mwangaza.test'`))!;
});

test('needs a signed-in member of a school', async () => {
  assert.equal((await new Client(app).get('/api/today')).status, 401);
});

test('each person sees only what their job allows', async () => {
  const bursar = await (await new Client(app).login('bursar@mwangaza.test')).get('/api/today');
  assert.equal(bursar.status, 200, JSON.stringify(bursar.body));
  assert.deepEqual(bursar.body.failed, []);
  assert.ok(bursar.body.numbers.some((n: any) => n.key === 'moneyToday'));
  assert.ok(!bursar.body.numbers.some((n: any) => n.key === 'learnersIn'));
  assert.ok(!kinds(bursar).includes('leave'));

  const teacher = await (await new Client(app).login('teacher@mwangaza.test')).get('/api/today');
  assert.deepEqual(teacher.body.failed, []);
  assert.deepEqual(teacher.body.numbers, [], 'a class teacher does not see school money or totals');
  for (const k of ['slips', 'unmatched', 'reversals', 'leave', 'admissions', 'registersMissing', 'childFees']) assert.ok(!kinds(teacher).includes(k), k);

  const principal = await (await new Client(app).login('principal@mwangaza.test')).get('/api/today');
  assert.deepEqual(principal.body.failed, [], 'every source runs for someone who holds every permission');
  assert.equal(principal.body.numbers.length, 4);

  const parent = await (await new Client(app).login('parent@mwangaza.test')).get('/api/today');
  assert.deepEqual(parent.body.failed, []);
  assert.deepEqual(parent.body.numbers, []);
  assert.ok(kinds(parent).every((k) => k.startsWith('child')), kinds(parent).join());
});

test('one sign-in, several jobs: teacher + bursar + parent get one list and one app', async () => {
  const boss = await new Client(app).login('principal@mwangaza.test');
  for (const key of ['finance', 'parent']) assert.equal((await boss.post(`/api/roles/${await role(key)}/members`, { userId: teacherUser })).status, 201);
  // The teacher's own child at the school owes fees and is absent today.
  const kid = (await idOf(`select s.id from students s join invoices i on i.student_id = s.id where s.institution_id = $1 and i.status = 'open' and s.user_id is null limit 1`, [school]))!;
  await sys(`delete from payments where student_id = $1`, [kid]);
  const g = (await sys(`insert into guardians (institution_id, user_id, full_name, phone, relationship) values ($1,$2,'Mary Wanjiru Kamau','+254700111999','mother') returning id`, [school, teacherUser])).rows[0].id;
  await sys(`insert into student_guardians (institution_id, student_id, guardian_id) values ($1,$2,$3)`, [school, kid, g]);
  await sys(`insert into payments (institution_id, method, channel, status, amount, reference, paid_at) values ($1,'mpesa','paybill','unmatched',4500,'TODAY0001',now())`, [school]);

  const c = await new Client(app).login('teacher@mwangaza.test');
  const me = (await c.get('/api/auth/me')).body;
  assert.equal(me.roles.length, 3);
  assert.ok(!['parent', 'student'].includes(me.activeRole.dashboard), 'works from the staff app');
  // Even if the session was started with the parent role.
  await c.post('/api/auth/switch', { institutionId: school, roleId: await role('parent') });
  assert.notEqual((await c.get('/api/auth/me')).body.activeRole.dashboard, 'parent');

  const r = await c.get('/api/today');
  assert.deepEqual(r.body.failed, []);
  assert.ok(kinds(r).includes('unmatched'), 'bursar work');
  const fees = r.body.cards.find((x: any) => x.kind === 'childFees');
  assert.ok(fees?.vars.amount > 0, 'parent work');
  assert.ok(fees.href.includes(kid));
  assert.ok(r.body.numbers.some((n: any) => n.key === 'moneyOwed'));
  const ranks = r.body.cards.map((x: any) => x.rank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), 'most pressing first');
  assert.ok(r.body.cards.filter((x: any) => x.act).every((x: any) => !['unmatched', 'slips', 'reversals', 'childFees'].includes(x.kind)), 'money is never one tap');
});

test('registers are asked for on school days only', async () => {
  const real = clock.now;
  const c = await new Client(app).login('teacher@mwangaza.test');
  const boss = await new Client(app).login('principal@mwangaza.test');
  try {
    // A weekday inside the current term with no holiday and no registers taken, at 10:00 in Nairobi.
    const day = (
      await sys(
        `select d::date::text as d from academic_periods p, generate_series(current_date + 2, p.ends_on, interval '1 day') d
         where p.institution_id = $1 and p.is_current and extract(isodow from d) < 6
           and not exists (select 1 from calendar_events e where e.institution_id = $1 and e.kind = 'holiday' and d::date between e.starts_on and e.ends_on) order by d limit 1`,
        [school],
      )
    ).rows[0].d;
    const at = new Date(`${day}T10:00:00+03:00`);
    clock.now = () => at;
    const t1 = await c.get('/api/today');
    assert.equal(t1.body.schoolDay, true);
    assert.ok(kinds(t1).includes('register'), kinds(t1).join());
    assert.ok(kinds(await boss.get('/api/today')).includes('registersMissing'));

    await sys(`insert into calendar_events (institution_id, title, kind, starts_on, ends_on) values ($1,'Closed','holiday',$2,$2)`, [school, day]);
    const t2 = await c.get('/api/today');
    assert.equal(t2.body.schoolDay, false);
    for (const k of ['register', 'clock', 'cover']) assert.ok(!kinds(t2).includes(k), k);
    assert.ok(!kinds(await boss.get('/api/today')).includes('registersMissing'));
  } finally {
    clock.now = real;
  }
});

test('leave: others’ requests show with a decision, never my own', async () => {
  const boss = await new Client(app).login('principal@mwangaza.test');
  const bossStaff = await idOf(`select st.id from staff st join users u on u.id = st.user_id where u.email = 'principal@mwangaza.test'`);
  const other = await idOf(`select st.id from staff st join users u on u.id = st.user_id where u.email = 'bursar@mwangaza.test'`);
  await sys(`delete from leave_requests where institution_id = $1 and status = 'pending'`, [school]);
  for (const s of [bossStaff, other]) await sys(`insert into leave_requests (institution_id, staff_id, kind, starts_on, ends_on, working_days) values ($1,$2,'annual',current_date + 5, current_date + 6, 2)`, [school, s]);
  const cards = (await boss.get('/api/today')).body.cards.filter((x: any) => x.kind === 'leave');
  assert.equal(cards.length, 1);
  assert.match(cards[0].vars.name, /Faith/);
  assert.equal((await boss.post(`/api/leave/${cards[0].ref}/decide`, { decision: 'approve' })).status, 200);
  assert.ok(!kinds(await boss.get('/api/today')).includes('leave'));
});
