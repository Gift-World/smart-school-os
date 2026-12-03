import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { hashPassword } from '../src/core/identity/crypto.js';
import { DEMO_PASSWORD } from '../src/core/db/seed.js';
import { seedCampus } from '../src/operations/campus/seed.js';
import { addDays, lastSchoolDays, localDate } from '../src/core/lib/time.js';
import type { DemoContext, SupportRole } from '../src/core/db/seed-context.js';

let app: App;
let inst: string;
const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const staff: Record<string, { userId: string; staffId: string; email: string }> = {};
let zawadi: string, baraka: string;

/** Support-staff accounts for the tests (created here if the demo seed does not have them). */
async function supportUser(key: string, role: SupportRole, name: string) {
  const email = `campus.${key}@mwangaza.test`;
  const hash = await hashPassword(DEMO_PASSWORD);
  return withSystem(async (tx) => {
    const userId = (await tx.query<{ id: string }>(`insert into users (email, full_name, password_hash) values ($1,$2,$3) returning id`, [email, name, hash])).rows[0].id;
    const roleId = (await tx.query<{ id: string }>(`select id from roles where institution_id = $1 and key = $2`, [inst, role])).rows[0].id;
    await tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3)`, [inst, userId, roleId]);
    const staffId = (
      await tx.query<{ id: string }>(`insert into staff (institution_id, user_id, staff_no, full_name, email, job_title, is_teaching) values ($1,$2,$3,$4,$5,$6,false) returning id`, [inst, userId, `TST-${key}`, name, email, role])
    ).rows[0].id;
    staff[key] = { userId, staffId, email };
  });
}
const as = (key: string) => new Client(app).login(staff[key].email);

before(async () => {
  app = await setup();
  inst = (await idOf(`select id from institutions where name like 'Mwangaza%' limit 1`))!;
  await supportUser('driver1', 'driver', 'Peter Kamau Njenga');
  await supportUser('driver2', 'driver', 'Moses Wekesa Simiyu');
  await supportUser('cook', 'cook', 'Rose Wanjiku Mwangi');
  await supportUser('security', 'security', 'Charles Ouma Okoth');
  await supportUser('nurse', 'nurse', 'Nancy Chebet Koech');
  await supportUser('librarian', 'librarian', 'Alice Nyambura Gitau');
  zawadi = (await idOf(`select id from students where institution_id = $1 and first_name = 'Zawadi' and last_name = 'Odhiambo'`, [inst]))!;
  baraka = (await idOf(`select id from students where institution_id = $1 and first_name = 'Baraka' and last_name = 'Odhiambo'`, [inst]))!;
});

test('campus seed builds routes, kitchen, gate, sick bay and a library', async () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  await withSystem(async (tx) => {
    const q = async (sql: string, p: unknown[] = []) => (await tx.query<any>(sql, p)).rows;
    const classes = await q(`select c.id, c.name, c.class_teacher_id as "teacherId", l.stage from classes c join levels l on l.id = c.level_id where c.institution_id = $1 order by l.sort_order, c.name`, [inst]);
    const students = await q(`select id, class_id as "classId" from students where institution_id = $1 order by admission_no`, [inst]);
    const user = async (email: string) => (await q(`select id from users where email = $1`, [email]))[0].id;
    const staffOf = async (uid: string) => (await q(`select id from staff where user_id = $1`, [uid]))[0].id;
    const today = localDate(new Date(), 'Africa/Nairobi');
    const ctx: DemoContext = {
      institutionId: inst,
      type: 'comprehensive',
      schoolName: 'Mwangaza Comprehensive School',
      today,
      pastDays: lastSchoolDays(addDays(today, -1), 15),
      yearId: '',
      periodId: '',
      levels: Object.fromEntries((await q(`select name, id, stage from levels where institution_id = $1`, [inst])).map((l) => [l.name, { id: l.id, stage: l.stage }])),
      subjects: Object.fromEntries((await q(`select name, id from subjects where institution_id = $1`, [inst])).map((s) => [s.name, s.id])),
      classes: classes.map((c) => ({ ...c, grade: Number(c.name.match(/\d+/)?.[0] ?? 0) })),
      students: students.map((s) => ({ ...s, classIdx: classes.findIndex((c) => c.id === s.classId) })),
      teachers: (await q(`select id, full_name as name from staff where institution_id = $1 and is_teaching order by staff_no`, [inst])).map((t) => ({ ...t, subjects: [] })),
      staffIds: {
        principal: await staffOf(await user('principal@mwangaza.test')),
        deputy: await staffOf(await user('deputy@mwangaza.test')),
        bursar: await staffOf(await user('bursar@mwangaza.test')),
        all: (await q(`select id from staff where institution_id = $1`, [inst])).map((s) => s.id),
      },
      users: { principal: '', deputy: '', bursar: '', teacher: '', parent: '' },
      parentChildren: [zawadi, baraka],
      support: Object.fromEntries((['driver', 'cook', 'security', 'nurse', 'librarian'] as const).map((r) => [r, staff[r === 'driver' ? 'driver1' : r]])),
      rand,
    };
    // Re-runnable: skip when the demo seed already created campus data.
    if ((await q(`select 1 from transport_routes where institution_id = $1`, [inst])).length === 0) await seedCampus(tx, ctx);
  });
  const [counts] = await sys(
    `select (select count(*)::int from transport_routes where institution_id = $1) as routes,
       (select count(*)::int from transport_riders where institution_id = $1) as riders,
       (select count(*)::int from library_books where institution_id = $1) as books,
       (select count(*)::int from library_loans where institution_id = $1 and returned_on is null and due_on < current_date) as overdue,
       (select count(*)::int from sickbay_visits where institution_id = $1) as visits,
       (select count(*)::int from learner_health where institution_id = $1 and cardinality(allergies) > 0) as allergies,
       (select count(*)::int from meal_menu where institution_id = $1) as menu`,
    [inst],
  );
  assert.ok(counts.routes >= 2, JSON.stringify(counts));
  assert.ok(counts.riders > 20);
  assert.ok(counts.books >= 50 && counts.books <= 70);
  assert.ok(counts.overdue > 0);
  assert.ok(counts.visits > 5 && counts.allergies > 0 && counts.menu > 0);

  const principal = await new Client(app).login('principal@mwangaza.test');
  const t = await principal.get('/api/transport');
  assert.equal(t.status, 200);
  assert.ok(t.body.capacityWarnings.length >= 1, 'the small van is over capacity');
  assert.ok(t.body.withoutStop.length >= 1);
});

let routeA: string, routeB: string;

test('a driver marks boarding on their own trip but not on another driver’s', async () => {
  const principal = await new Client(app).login('principal@mwangaza.test');
  const v1 = await principal.post('/api/transport/vehicles', { regNo: 'ktst 101a', capacity: 33, driverStaffId: staff.driver1.staffId });
  assert.equal(v1.status, 201, JSON.stringify(v1.body));
  const v2 = await principal.post('/api/transport/vehicles', { regNo: 'KTST 202B', capacity: 14, driverStaffId: staff.driver2.staffId });
  assert.equal((await principal.post('/api/transport/vehicles', { regNo: 'KTST 101A', capacity: 10 })).status, 409);
  const r1 = await principal.post('/api/transport/routes', { name: 'Test route · Umoja', vehicleId: v1.body.id, stops: [{ name: 'Umoja 1', morningAt: '06:20', eveningAt: '17:00' }, { name: 'Donholm', morningAt: '06:40', eveningAt: '16:40' }] });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  const r2 = await principal.post('/api/transport/routes', { name: 'Test route · Embakasi', vehicleId: v2.body.id, stops: [{ name: 'Pipeline' }] });
  routeA = r1.body.id;
  routeB = r2.body.id;
  const overview = await principal.get('/api/transport');
  const stopId = overview.body.routes.find((r: any) => r.id === routeA).stops[0].id;
  assert.equal((await principal.put('/api/transport/riders', { studentId: zawadi, routeId: routeA, stopId })).status, 200);
  // A stop from another route is rejected.
  const otherStop = overview.body.routes.find((r: any) => r.id === routeB).stops[0].id;
  assert.equal((await principal.put('/api/transport/riders', { studentId: baraka, routeId: routeA, stopId: otherStop })).status, 422);

  const d1 = await as('driver1');
  const my = await d1.get('/api/transport/my');
  assert.ok(my.body.routes.some((r: any) => r.id === routeA));
  assert.ok(!my.body.routes.some((r: any) => r.id === routeB), 'only routes this driver drives');
  const trip = await d1.post('/api/transport/trips', { routeId: routeA, direction: 'morning' });
  assert.equal(trip.status, 201, JSON.stringify(trip.body));
  const sheet = await d1.get(`/api/transport/trips/${trip.body.id}`);
  assert.equal(sheet.body.canMark, true);
  assert.ok(sheet.body.riders.some((r: any) => r.studentId === zawadi));

  const boarded = await d1.post(`/api/transport/trips/${trip.body.id}/marks`, { studentId: zawadi, status: 'boarded' });
  assert.equal(boarded.status, 200, JSON.stringify(boarded.body));
  assert.ok(boarded.body.boardedAt);
  assert.equal(boarded.body.sms.queued, true, JSON.stringify(boarded.body.sms));
  const again = await d1.post(`/api/transport/trips/${trip.body.id}/marks`, { studentId: zawadi, status: 'boarded' });
  assert.equal(again.body.sms.reason, 'already_sent', 'one SMS per learner per trip');
  assert.equal((await d1.post(`/api/transport/trips/${trip.body.id}/marks`, { studentId: baraka, status: 'boarded' })).status, 422, 'not on this route');

  // The other driver can neither mark nor start this route's trips.
  const d2 = await as('driver2');
  assert.equal((await d2.post(`/api/transport/trips/${trip.body.id}/marks`, { studentId: zawadi, status: 'absent' })).status, 403);
  assert.equal((await d2.post('/api/transport/trips', { routeId: routeA, direction: 'evening' })).status, 403);
  assert.equal((await d2.post(`/api/transport/trips/${trip.body.id}/finish`)).status, 403);
  assert.equal((await d2.get(`/api/transport/trips/${trip.body.id}`)).body.canMark, false);

  const finished = await d1.post(`/api/transport/trips/${trip.body.id}/finish`);
  assert.equal(finished.status, 200);
  assert.equal(finished.body.unaccounted, 1, 'Zawadi boarded but was not dropped yet');
  assert.equal((await d1.post(`/api/transport/trips/${trip.body.id}/marks`, { studentId: zawadi, status: 'dropped' })).status, 409);

  const duty = await d1.get('/api/campus/duty');
  assert.equal(duty.body.transport.routes.find((r: any) => r.id === routeA).morning.status, 'completed');
  assert.equal(duty.body.meals, undefined);
});

test('a teacher can see transport but cannot manage it', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.get('/api/transport')).status, 200);
  assert.equal((await teacher.post('/api/transport/vehicles', { regNo: 'KTST 303C', capacity: 20 })).status, 403);
  assert.equal((await teacher.put(`/api/transport/routes/${routeA}`, { name: 'Hijacked', stops: [] })).status, 403);
  assert.equal((await teacher.post('/api/transport/trips', { routeId: routeA, direction: 'evening' })).status, 403);
  assert.deepEqual((await teacher.get('/api/campus/duty')).body, {});
});

test('an unauthorised pick-up is flagged and the learner is not released', async () => {
  const guard = await as('security');
  const check = await guard.get(`/api/gate/pickup/${zawadi}`);
  assert.equal(check.status, 200);
  const mum = check.body.guardians.find((g: any) => g.canPickup);
  assert.ok(mum);
  assert.ok(!JSON.stringify(check.body).includes('+254711222333'), 'guardian phone numbers are masked');

  const stranger = await guard.post('/api/gate/pickups', { studentId: zawadi, collectorName: 'Unknown Man', idLast4: '1234', reason: 'Says mum sent him' });
  assert.equal(stranger.status, 201, JSON.stringify(stranger.body));
  assert.equal(stranger.body.authorised, false);
  assert.equal(stranger.body.released, false);
  assert.match(stranger.body.warning, /NOT authorised/);
  assert.equal(stranger.body.sms.queued, true, 'the guardian hears about the attempt');

  const ok = await guard.post('/api/gate/pickups', { studentId: zawadi, guardianId: mum.id, reason: 'Clinic appointment' });
  assert.equal(ok.body.authorised, true);
  assert.equal(ok.body.released, true);
  const [msg] = await sys(`select body from notifications where entity = 'gate_pickup' and entity_id = $1`, [ok.body.id]);
  assert.match(msg.body, /left school early/);

  assert.equal((await guard.post('/api/gate/pickups', { studentId: zawadi, collectorName: 'Unknown Man', overrideNote: 'ok' })).status, 422, 'an override needs a real explanation');
  const visitor = await guard.post('/api/gate/visitors', { fullName: 'Jane Visitor', purpose: 'Meeting the bursar', idLast4: '9876' });
  assert.equal(visitor.status, 201);
  assert.equal((await guard.post('/api/gate/visitors', { fullName: 'Full ID', purpose: 'x x', idLast4: '12345678' })).status, 422, 'only the last 4 ID digits are kept');
  const today = await guard.get('/api/gate/today');
  assert.ok(today.body.onSite.some((v: any) => v.id === visitor.body.id));
  assert.ok(today.body.refused >= 1);
  assert.equal((await (await new Client(app).login('teacher@mwangaza.test')).get('/api/gate/today')).status, 403);
});

test('the cook sees today’s headcount and allergies (names and class), not medical conditions', async () => {
  // A learner who will eat today: present today, or in a class whose register is not in yet.
  const [eater] = await sys(
    `select s.id from students s where s.institution_id = $1 and s.status = 'active' and (
       exists (select 1 from attendance_records a where a.student_id = s.id and a.date = $2 and a.status in ('present','late'))
       or not exists (select 1 from attendance_records a where a.class_id = s.class_id and a.date = $2)) order by s.admission_no limit 1`,
    [inst, localDate(new Date(), 'Africa/Nairobi')],
  );
  const nurse = await as('nurse');
  const saved = await nurse.put(`/api/health/notes/${eater.id}`, { allergies: ['Peanuts', 'peanuts', 'eggs'], diet: 'vegetarian', severe: true, conditions: 'Asthma' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const cook = await as('cook');
  const today = await cook.get('/api/meals/today');
  assert.equal(today.status, 200);
  assert.ok(today.body.learnersExpected > 100);
  assert.equal(today.body.expected, today.body.learnersExpected + today.body.staffIn);
  const a = today.body.allergies.find((x: any) => x.studentId === eater.id);
  assert.ok(a, 'allergic learner listed');
  assert.deepEqual(a.allergies, ['peanuts', 'eggs']);
  assert.ok(a.className && a.name);
  assert.equal(a.conditions, undefined, 'kitchen does not see medical conditions');
  assert.ok(today.body.diets.some((d: any) => d.diet === 'vegetarian'));
  assert.ok(today.body.allergyCounts.some((d: any) => d.allergy === 'peanuts'));

  // The kitchen can update diets but never overwrites the nurse's conditions.
  assert.equal((await cook.put(`/api/health/notes/${eater.id}`, { allergies: ['peanuts', 'eggs'], diet: 'vegetarian', severe: true, conditions: 'nothing' })).status, 200);
  const notes = await nurse.get('/api/health/notes');
  assert.equal(notes.body.find((n: any) => n.studentId === eater.id).conditions, 'Asthma');

  assert.equal((await cook.post('/api/meals/served', { meal: 'lunch', served: 400 })).status, 200);
  const st = await cook.post('/api/meals/stock', { name: 'Test beans', unit: 'kg', quantity: 5, reorderLevel: 20 });
  assert.equal(st.status, 201);
  const duty = await cook.get('/api/campus/duty');
  assert.ok(duty.body.meals.expected > 0);
  assert.ok(duty.body.meals.lowStock >= 1);
  assert.equal((await cook.post('/api/transport/vehicles', { regNo: 'KTST 404D', capacity: 20 })).status, 403);
});

test('a sick-bay visit texts the guardian only with SMS consent', async () => {
  const nurse = await as('nurse');
  const sent = await nurse.post('/api/health/visits', { studentId: baraka, complaint: 'Fever', temperature: 38.5, outcome: 'sent_home' });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.sms.queued, true, JSON.stringify(sent.body.sms));
  const [msg] = await sys(`select body, to_address from notifications where entity = 'sickbay_visit' and entity_id = $1`, [sent.body.id]);
  assert.match(msg.body, /sent home/);
  assert.equal(msg.to_address, '+254711222333');

  const back = await nurse.post('/api/health/visits', { studentId: baraka, complaint: 'Headache', outcome: 'back_to_class' });
  assert.equal(back.body.sms.queued, false, 'no SMS when back in class');

  // The guardian withdraws SMS consent: the next "sent home" is recorded but not texted.
  const [g] = await sys(`select sg.guardian_id from student_guardians sg where sg.student_id = $1 and sg.is_primary`, [baraka]);
  await sys(`insert into consents (institution_id, student_id, guardian_id, purpose, granted, recorded_at) values ($1,$2,$3,'sms_notifications',false, now() + interval '1 second')`, [inst, baraka, g.guardian_id]);
  const quiet = await nurse.post('/api/health/visits', { studentId: baraka, complaint: 'Vomiting', outcome: 'sent_home' });
  assert.equal(quiet.body.sms.queued, false);
  assert.equal(quiet.body.sms.reason, 'no_consent');
  assert.equal(quiet.body.frequent, true, 'three visits in two weeks flags a frequent visitor');
  const [{ n }] = await sys(`select count(*)::int as n from notifications where entity = 'sickbay_visit' and entity_id = $1`, [quiet.body.id]);
  assert.equal(n, 0);
  const today = await nurse.get('/api/health/today');
  assert.ok(today.body.frequent.some((f: any) => f.studentId === baraka));
  // Restore consent for later tests.
  await sys(`insert into consents (institution_id, student_id, guardian_id, purpose, granted, recorded_at) values ($1,$2,$3,'sms_notifications',true, now() + interval '2 seconds')`, [inst, baraka, g.guardian_id]);
});

test('library: loans, overdue list and no lending past the last copy', async () => {
  const lib = await as('librarian');
  const book = await lib.post('/api/library/books', { title: 'Test: The River and the Source', author: 'Margaret A. Ogola', isbn: '978-9966-882-05-9', copies: 1 });
  assert.equal(book.status, 201, JSON.stringify(book.body));
  const loan = await lib.post('/api/library/loans', { bookId: book.body.id, studentId: baraka });
  assert.equal(loan.status, 201);
  assert.equal((await lib.post('/api/library/loans', { bookId: book.body.id, studentId: zawadi })).status, 409);
  await sys(`update library_loans set borrowed_on = current_date - 30, due_on = current_date - 16 where id = $1`, [loan.body.id]);
  const overdue = await lib.get('/api/library/loans?status=overdue');
  assert.ok(overdue.body.some((l: any) => l.id === loan.body.id && l.daysOverdue >= 15));
  const duty = await lib.get('/api/campus/duty');
  assert.ok(duty.body.library.overdueCount >= 1);
  assert.equal((await lib.post(`/api/library/loans/${loan.body.id}/return`)).status, 200);
  assert.equal((await lib.post('/api/library/loans', { bookId: book.body.id, staffId: staff.driver1.staffId })).status, 201);
});

test('a parent sees only their own child’s campus card; a learner only their own', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const card = await parent.get(`/api/campus/learners/${zawadi}`);
  assert.equal(card.status, 200, JSON.stringify(card.body));
  assert.equal(card.body.transport.routeId, routeA);
  assert.ok(card.body.transport.today.some((t: any) => t.direction === 'morning' && t.boardedAt));
  assert.ok(card.body.pickups.length >= 1);
  const sibling = await parent.get(`/api/campus/learners/${baraka}`);
  assert.equal(sibling.status, 200);
  assert.ok(sibling.body.visits.length >= 1);

  const [other] = await sys(`select s.id from students s where s.institution_id = $1 and s.id not in ($2, $3) limit 1`, [inst, zawadi, baraka]);
  assert.equal((await parent.get(`/api/campus/learners/${other.id}`)).status, 404);

  const learner = await new Client(app).login('student@mwangaza.test');
  assert.equal((await learner.get(`/api/campus/learners/${baraka}`)).status, 200);
  assert.equal((await learner.get(`/api/campus/learners/${zawadi}`)).status, 404);

  // Staff profile panel: own record, or staff.view.
  const d1 = await as('driver1');
  const me = await d1.get(`/api/campus/staff/${staff.driver1.staffId}`);
  assert.equal(me.status, 200);
  assert.ok(me.body.vehicles.some((v: any) => v.regNo === 'KTST 101A'));
  assert.equal(me.body.loans.length, 1);
  assert.equal((await d1.get(`/api/campus/staff/${staff.driver2.staffId}`)).status, 404);
  const principal = await new Client(app).login('principal@mwangaza.test');
  assert.equal((await principal.get(`/api/campus/staff/${staff.driver2.staffId}`)).body.routes[0].id, routeB);
});

test('tenant isolation: another school sees none of this', async () => {
  const other = await new Client(app).login('principal@lakeview.test');
  assert.equal((await other.get(`/api/campus/learners/${zawadi}`)).status, 404);
  const t = await other.get('/api/transport');
  assert.equal(t.status, 200);
  assert.equal(t.body.routes.length, 0);
  assert.equal(t.body.vehicles.length, 0);
  assert.equal((await other.get('/api/library/books')).body.length, 0);
  assert.equal((await other.get('/api/health/notes')).body.length, 0);
  assert.equal((await other.get('/api/gate/today')).body.visitors.length, 0);
  const [v] = await sys(`select id from transport_vehicles where institution_id = $1 limit 1`, [inst]);
  assert.equal((await other.patch(`/api/transport/vehicles/${v.id}`, { capacity: 1 })).status, 404);
  assert.equal((await other.post('/api/transport/trips', { routeId: routeA, direction: 'evening' })).status, 404);
  assert.equal((await other.post('/api/health/visits', { studentId: zawadi, complaint: 'Probe', outcome: 'sent_home' })).status, 404);
  assert.equal((await other.get(`/api/gate/pickup/${zawadi}`)).status, 404);
});
