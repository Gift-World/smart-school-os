import type { Tx } from '../../core/db/client.js';
import type { DemoContext, DemoSeed } from '../../core/db/seed-context.js';
import { addDays, isWeekend } from '../../core/lib/time.js';

/**
 * Campus demo data: bus routes through Nairobi estates, today's trips, the kitchen's week,
 * allergies, visitors, sick-bay visits and a school library. Every sub-module needs its
 * support-staff account (driver, cook, security, nurse, librarian); a missing role skips
 * that sub-module. Deterministic through ctx.rand.
 */
export const seedCampus: DemoSeed = async (tx, ctx) => {
  if (!ctx.students.length) return;
  const R = ctx.rand;
  const pick = <T,>(a: readonly T[]) => a[Math.floor(R() * a.length)];
  const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+03:00`;
  const schoolDay = !isWeekend(ctx.today);
  const recentDays = ctx.pastDays.slice(-10);
  const sup = ctx.support;

  if (sup.nurse || sup.cook) await seedHealthNotes(tx, ctx, R, pick, sup.nurse?.userId ?? sup.cook!.userId);
  if (sup.driver) await seedTransport(tx, ctx, R, at, schoolDay, sup.driver);
  if (sup.cook) await seedKitchen(tx, ctx, R, recentDays, sup.cook.userId);
  if (sup.security) await seedGate(tx, ctx, R, pick, at, schoolDay, recentDays, sup.security.userId);
  if (sup.nurse) await seedSickBay(tx, ctx, R, pick, at, schoolDay, recentDays, sup.nurse.userId);
  if (sup.librarian) await seedLibrary(tx, ctx, R, sup.librarian.userId);
};

type Rand = () => number;
type Pick = <T>(a: readonly T[]) => T;

async function insertMany(tx: Tx, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 300) {
    const chunk = rows.slice(i, i + 300);
    const params: unknown[] = [];
    const values = chunk.map((r) => '(' + r.map((v) => (params.push(v), `$${params.length}`)).join(',') + ')').join(',');
    await tx.query(`insert into ${table} (${cols.join(',')}) values ${values}`, params);
  }
}

/** Learners other than the demo parent's children, in a stable order. */
function others(ctx: DemoContext) {
  const kids = new Set(ctx.parentChildren);
  return ctx.students.filter((s) => !kids.has(s.id));
}

function sample<T>(R: Rand, list: T[], n: number): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(R() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, Math.max(0, Math.min(n, a.length)));
}

// ───── Health notes: allergies and diets (shared with the kitchen)
async function seedHealthNotes(tx: Tx, ctx: DemoContext, R: Rand, pick: Pick, userId: string) {
  const pool = others(ctx);
  const n = Math.max(3, Math.round(pool.length * 0.07));
  const chosen = sample(R, pool, n);
  const rows: unknown[][] = [];
  const allergyOptions = [['peanuts'], ['peanuts', 'tree nuts'], ['milk'], ['eggs'], ['fish'], ['wheat'], ['soya'], ['penicillin'], ['bee stings']];
  const conditionOptions = ['Asthma: inhaler kept in the sick bay', 'Sickle cell: give plenty of water, avoid strenuous games in the heat', 'Epilepsy: on daily medication, seizure plan with the nurse', 'Type 1 diabetes: snack at 10:00, glucose tablets in bag', 'Eczema', null, null, null];
  for (const [i, s] of chosen.entries()) {
    const allergies = i % 3 === 2 ? [] : pick(allergyOptions);
    const diet = i % 5 === 0 ? 'vegetarian' : i % 7 === 1 ? 'halal' : i % 11 === 3 ? 'lactose_free' : 'none';
    const severe = allergies.includes('peanuts') && R() < 0.6;
    rows.push([ctx.institutionId, s.id, pick(conditionOptions), allergies, diet, severe ? 'Carries an EpiPen. No nuts anywhere on the plate.' : null, severe, userId]);
  }
  // The demo parent's children have notes too, so the parent portal shows them.
  if (ctx.parentChildren[0]) rows.push([ctx.institutionId, ctx.parentChildren[0], 'Mild asthma: inhaler in school bag', [], 'none', null, false, userId]);
  if (ctx.parentChildren[1]) rows.push([ctx.institutionId, ctx.parentChildren[1], null, ['peanuts'], 'none', 'No groundnuts or peanut butter', true, userId]);
  await insertMany(tx, 'learner_health', ['institution_id', 'student_id', 'conditions', 'allergies', 'diet', 'diet_notes', 'severe', 'updated_by'], rows);
}

// ───── Transport: vehicles, routes, stops, riders and today's trips
async function seedTransport(tx: Tx, ctx: DemoContext, R: Rand, at: (d: string, t: string) => string, schoolDay: boolean, driver: { staffId: string; userId: string }) {
  const tertiary = ['tvet', 'college', 'university'].includes(ctx.type);
  const extraDriver = async (name: string, no: string) =>
    (
      await tx.query<{ id: string }>(
        `insert into staff (institution_id, staff_no, full_name, phone, job_title, is_teaching, tsc_no, employment_type) values ($1,$2,$3,$4,'Driver',false,null,'contract')
         on conflict (institution_id, staff_no) do update set full_name = excluded.full_name returning id`,
        [ctx.institutionId, no, name, `+2547${String(10000000 + Math.floor(R() * 89999999))}`],
      )
    ).rows[0].id;
  const defs = [
    { reg: 'KDA 214M', name: 'Isuzu bus (51 seats)', capacity: 51, driver: driver.staffId, route: 'Route A · Kahawa West', stops: [['Kahawa West stage', '06:15', '17:25'], ['Githurai 45', '06:30', '17:10'], ['Roysambu', '06:45', '16:55'], ['Thome', '06:55', '16:45']] },
    { reg: 'KCY 873B', name: 'Nissan Civilian (33 seats)', capacity: 33, driver: await extraDriver('Joseph Mutiso Kyalo', 'DRV-002'), route: 'Route B · Kasarani and Mwiki', stops: [['Mwiki', '06:20', '17:20'], ['Sunton', '06:35', '17:05'], ['Kasarani Mwiki Road', '06:45', '16:55'], ['Seasons', '06:55', '16:45']] },
    { reg: 'KBZ 405T', name: 'Toyota HiAce (14 seats)', capacity: 14, driver: tertiary ? null : await extraDriver('Hussein Abdi Noor', 'DRV-003'), route: 'Route C · Ruaka and Ndenderu', stops: [['Ndenderu', '06:25', '17:15'], ['Ruaka town', '06:40', '17:00'], ['Banana Hill', '06:50', '16:50']] },
  ].slice(0, tertiary ? 2 : 3);

  const pool = others(ctx);
  const riderTarget = [Math.min(44, Math.round(pool.length * 0.16)), Math.min(30, Math.round(pool.length * 0.1)), 16];
  const ridersPicked = sample(R, pool, riderTarget.slice(0, defs.length).reduce((a, b) => a + b, 0));
  let offset = 0;
  for (const [ri, d] of defs.entries()) {
    const vehicleId = (await tx.query<{ id: string }>(`insert into transport_vehicles (institution_id, reg_no, name, capacity, driver_staff_id) values ($1,$2,$3,$4,$5) returning id`, [ctx.institutionId, d.reg, d.name, d.capacity, d.driver])).rows[0].id;
    const routeId = (await tx.query<{ id: string }>(`insert into transport_routes (institution_id, name, vehicle_id) values ($1,$2,$3) returning id`, [ctx.institutionId, d.route, vehicleId])).rows[0].id;
    const stopIds: string[] = [];
    for (const [i, [name, m, e]] of d.stops.entries())
      stopIds.push((await tx.query<{ id: string }>(`insert into transport_stops (institution_id, route_id, name, sort_order, morning_at, evening_at) values ($1,$2,$3,$4,$5,$6) returning id`, [ctx.institutionId, routeId, name, i + 1, m, e])).rows[0].id);

    const riders = ridersPicked.slice(offset, offset + riderTarget[ri]);
    offset += riderTarget[ri];
    const kidsHere = ri === 0 ? ctx.parentChildren : [];
    const all = [...kidsHere.map((id) => ({ id })), ...riders];
    const riderRows = all.map((s, i) => {
      // Two learners on route B still need a stop, so the manager has something to fix.
      const noStop = ri === 1 && i < 2;
      return [ctx.institutionId, s.id, routeId, noStop ? null : stopIds[kidsHere.includes(s.id) ? 1 : Math.floor(R() * stopIds.length)], true, R() > 0.06];
    });
    if (riderRows.length) await insertMany(tx, 'transport_riders', ['institution_id', 'student_id', 'route_id', 'stop_id', 'morning', 'evening'], riderRows);
    if (!d.driver) continue;

    // Past trips (completed), and today's morning run completed with every learner ticked.
    const pastTrips: unknown[][] = [];
    for (const day of ctx.pastDays.slice(-5))
      for (const dir of ['morning', 'evening'])
        pastTrips.push([ctx.institutionId, routeId, day, dir, vehicleId, d.driver, 'completed', at(day, dir === 'morning' ? '06:10' : '16:35'), at(day, dir === 'morning' ? '07:20' : '17:35')]);
    await insertMany(tx, 'transport_trips', ['institution_id', 'route_id', 'date', 'direction', 'vehicle_id', 'driver_staff_id', 'status', 'started_at', 'finished_at'], pastTrips);
    if (!schoolDay) continue;
    const tripId = (
      await tx.query<{ id: string }>(
        `insert into transport_trips (institution_id, route_id, date, direction, vehicle_id, driver_staff_id, status, started_at, finished_at) values ($1,$2,$3,'morning',$4,$5,'completed',$6,$7) returning id`,
        [ctx.institutionId, routeId, ctx.today, vehicleId, d.driver, at(ctx.today, '06:10'), at(ctx.today, '07:22')],
      )
    ).rows[0].id;
    const marks: unknown[][] = [];
    for (const [i, r] of riderRows.entries()) {
      const stopIdx = r[3] ? stopIds.indexOf(r[3] as string) : 0;
      const absent = !kidsHere.includes(r[1] as string) && R() < 0.05;
      const board = `06:${String(12 + stopIdx * 14 + Math.floor(R() * 6)).padStart(2, '0')}`;
      const drop = `07:${String(10 + Math.floor(R() * 10)).padStart(2, '0')}`;
      marks.push([ctx.institutionId, tripId, r[1], absent ? null : at(ctx.today, kidsHere.includes(r[1] as string) ? '06:42' : board), absent ? null : at(ctx.today, kidsHere.includes(r[1] as string) ? '07:16' : drop), absent, driver.userId]);
      void i;
    }
    if (marks.length) await insertMany(tx, 'transport_trip_marks', ['institution_id', 'trip_id', 'student_id', 'boarded_at', 'dropped_at', 'absent', 'updated_by'], marks);
  }
}

// ───── Kitchen: weekly menu, meals served, stock
async function seedKitchen(tx: Tx, ctx: DemoContext, R: Rand, recentDays: string[], userId: string) {
  const menu: [number, string, string][] = [
    [1, 'breakfast', 'Uji (millet porridge)'], [1, 'tea', 'Tea and mandazi'], [1, 'lunch', 'Githeri with avocado'],
    [2, 'breakfast', 'Uji (millet porridge)'], [2, 'tea', 'Tea and bread'], [2, 'lunch', 'Rice and beans stew, cabbage'],
    [3, 'breakfast', 'Uji (maize and sorghum)'], [3, 'tea', 'Tea and mandazi'], [3, 'lunch', 'Ugali, sukuma wiki and beef stew (vegetable stew option)'],
    [4, 'breakfast', 'Uji (millet porridge)'], [4, 'tea', 'Tea and sweet potatoes'], [4, 'lunch', 'Pilau with kachumbari (vegetable pilau option)'],
    [5, 'breakfast', 'Uji (millet porridge)'], [5, 'tea', 'Tea and bread'], [5, 'lunch', 'Chapati and ndengu (green grams)'],
  ];
  await insertMany(tx, 'meal_menu', ['institution_id', 'weekday', 'meal', 'dish'], menu.map(([w, m, d]) => [ctx.institutionId, w, m, d]));
  const base = ctx.students.length + Math.round(ctx.staffIds.all.length * 0.9);
  const served: unknown[][] = [];
  for (const day of recentDays) {
    served.push([ctx.institutionId, day, 'lunch', Math.round(base * (0.9 + R() * 0.07)), null, userId]);
    served.push([ctx.institutionId, day, 'tea', Math.round(base * (0.86 + R() * 0.08)), null, userId]);
  }
  if (served.length) served[served.length - 2][4] = 'Ran short of avocado, served cabbage instead';
  await insertMany(tx, 'meals_served', ['institution_id', 'date', 'meal', 'served', 'note', 'recorded_by'], served);
  const scale = Math.max(1, ctx.students.length / 200);
  const stock: [string, string, number, number][] = [
    ['Maize flour (unga)', 'kg', 180, 100], ['Rice', 'kg', 35, 60], ['Beans', 'kg', 120, 50], ['Dry maize (githeri)', 'kg', 210, 80], ['Green grams (ndengu)', 'kg', 48, 30],
    ['Cooking oil', 'litres', 12, 20], ['Sugar', 'kg', 75, 40], ['Tea leaves', 'kg', 9, 4], ['Millet flour', 'kg', 90, 40], ['Wheat flour', 'kg', 64, 40],
    ['Salt', 'kg', 20, 5], ['Cooking gas (LPG)', 'kg', 26, 13], ['Milk', 'litres', 40, 25],
  ];
  await insertMany(tx, 'kitchen_stock', ['institution_id', 'name', 'unit', 'quantity', 'reorder_level', 'updated_by'], stock.map(([n, u, q, r]) => [ctx.institutionId, n, u, Math.round(q * scale), Math.round(r * scale), userId]));
}

// ───── Gate: visitors and pick-ups
async function seedGate(tx: Tx, ctx: DemoContext, R: Rand, pick: Pick, at: (d: string, t: string) => string, schoolDay: boolean, recentDays: string[], userId: string) {
  const visitors = [
    ['Samuel Kiptoo Rono', 'Delivery: textbooks from the publisher', 'KCK 551P'], ['Agnes Wangari Mbugua', 'Parent meeting with class teacher', null], ['Daniel Otieno Achola', 'KPLC meter reading', 'KDB 120Q'],
    ['Lilian Chepngetich', 'Fee payment at the bursar', null], ['Patrick Mwenda Kirimi', 'Plumbing repairs (contractor)', 'KBX 908A'], ['Ruth Nyokabi Kariuki', 'Ministry of Education officer (quality assurance)', 'GKB 442K'],
    ['Abdullahi Hassan Omar', 'Collecting report forms', null], ['Beatrice Akoth Ouma', 'Interview for teaching post', null], ['Kennedy Mutua Musyoka', 'Water bowser delivery', 'KCF 317L'],
  ] as const;
  const staffIds = ctx.staffIds.all;
  const rows: unknown[][] = [];
  for (const day of recentDays.slice(-5)) {
    for (let k = 0; k < 2 + Math.floor(R() * 3); k++) {
      const v = pick(visitors);
      const h = 8 + Math.floor(R() * 7);
      rows.push([ctx.institutionId, v[0], `+2547${String(10000000 + Math.floor(R() * 89999999))}`, String(1000 + Math.floor(R() * 8999)), v[1], pick(staffIds), v[2], at(day, `${String(h).padStart(2, '0')}:${String(Math.floor(R() * 50) + 5).padStart(2, '0')}`), at(day, `${String(h + 1).padStart(2, '0')}:${String(Math.floor(R() * 50) + 5).padStart(2, '0')}`), userId]);
    }
  }
  if (schoolDay) {
    rows.push([ctx.institutionId, visitors[5][0], '+254722410987', '7731', visitors[5][1], ctx.staffIds.principal, visitors[5][2], at(ctx.today, '08:20'), null, userId]);
    rows.push([ctx.institutionId, visitors[4][0], '+254733102455', '0496', visitors[4][1], ctx.staffIds.bursar, visitors[4][2], at(ctx.today, '09:05'), null, userId]);
    rows.push([ctx.institutionId, visitors[0][0], '+254711876540', '3318', visitors[0][1], ctx.staffIds.deputy, visitors[0][2], at(ctx.today, '07:50'), at(ctx.today, '08:15'), userId]);
  }
  await insertMany(tx, 'gate_visitors', ['institution_id', 'full_name', 'phone', 'id_last4', 'purpose', 'host_staff_id', 'vehicle_reg', 'signed_in_at', 'signed_out_at', 'signed_in_by'], rows);

  // Two learners have a relative on file who may NOT collect them.
  const pool = others(ctx);
  const [a, b, c] = sample(R, pool, 3);
  for (const [s, name, rel] of [[a, 'Geoffrey Kimani Njoroge', 'uncle'], [b, 'Mary Atieno Owino', 'aunt']] as const) {
    if (!s) continue;
    const gid = (await tx.query<{ id: string }>(`insert into guardians (institution_id, full_name, phone, relationship) values ($1,$2,$3,$4) returning id`, [ctx.institutionId, name, `+2547${String(10000000 + Math.floor(R() * 89999999))}`, rel])).rows[0].id;
    await tx.query(`insert into student_guardians (institution_id, student_id, guardian_id, is_primary, can_pickup, receives_notifications) values ($1,$2,$3,false,false,false)`, [ctx.institutionId, s.id, gid]);
  }
  if (!schoolDay) return;
  if (c) {
    const g = (await tx.query<{ id: string; full_name: string }>(`select g.id, g.full_name from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and sg.can_pickup limit 1`, [c.id])).rows[0];
    if (g) await tx.query(`insert into gate_pickups (institution_id, student_id, guardian_id, collector_name, id_last4, reason, authorised, released, recorded_by, recorded_at) values ($1,$2,$3,$4,'5521','Dental appointment at Kenyatta Hospital',true,true,$5,$6)`, [ctx.institutionId, c.id, g.id, g.full_name, userId, at(ctx.today, '10:40')]);
  }
  if (a) await tx.query(`insert into gate_pickups (institution_id, student_id, collector_name, collector_phone, id_last4, reason, authorised, released, recorded_by, recorded_at) values ($1,$2,'Geoffrey Kimani Njoroge','+254720555013','8842','Says the mother sent him',false,false,$3,$4)`, [ctx.institutionId, a.id, userId, at(ctx.today, '11:15')]);
}

// ───── Sick bay visits
async function seedSickBay(tx: Tx, ctx: DemoContext, R: Rand, pick: Pick, at: (d: string, t: string) => string, schoolDay: boolean, recentDays: string[], userId: string) {
  const complaints: [string, number | null, string, string][] = [
    ['Headache', 36.9, 'Paracetamol, rested 30 minutes', 'back_to_class'], ['Stomach ache', 37.0, 'Rested, warm water', 'back_to_class'], ['Fever and chills', 38.6, 'Tepid sponging, guardian called', 'sent_home'],
    ['Flu and cough', 37.8, 'Rested, advised to drink water', 'back_to_class'], ['Grazed knee on the playground', null, 'Cleaned and dressed the wound', 'back_to_class'], ['Nosebleed', null, 'Pressure applied, rested', 'back_to_class'],
    ['Toothache', 37.1, 'Pain relief, advised dental check', 'back_to_class'], ['Vomiting', 37.9, 'Oral rehydration salts, guardian called', 'sent_home'], ['Twisted ankle in PE', null, 'Ice pack and bandage, referred for X-ray', 'referred'],
    ['Dizziness', 36.7, 'Ate a snack, rested', 'back_to_class'],
  ];
  const pool = others(ctx);
  const frequent = pool[Math.floor(R() * pool.length)];
  const rows: unknown[][] = [];
  for (const day of recentDays) {
    for (let k = 0; k < 1 + Math.floor(R() * 3); k++) {
      // The Grade 6 flu cluster from the core seed shows up in the sick bay too.
      const cluster = pool.filter((s) => s.classIdx === 3);
      const s = cluster.length && R() < 0.3 ? pick(cluster) : pick(pool);
      const [complaint, t, action, outcome] = pick(complaints);
      rows.push([ctx.institutionId, s.id, at(day, `${String(8 + Math.floor(R() * 7)).padStart(2, '0')}:${String(Math.floor(R() * 55)).padStart(2, '0')}`), complaint, t, action, outcome, userId]);
    }
  }
  // A frequent visitor (3 stomach aches in two weeks) for the nurse to follow up.
  for (const day of recentDays.slice(-6).filter((_, i) => i % 2 === 0)) rows.push([ctx.institutionId, frequent.id, at(day, '10:20'), 'Stomach ache', 36.8, 'Rested, warm water. Ask about breakfast at home.', 'back_to_class', userId]);
  if (ctx.parentChildren[1] && recentDays.length >= 2) rows.push([ctx.institutionId, ctx.parentChildren[1], at(recentDays.at(-2)!, '11:05'), 'Headache', 36.9, 'Paracetamol, rested 20 minutes', 'back_to_class', userId]);
  if (schoolDay) {
    rows.push([ctx.institutionId, pick(pool).id, at(ctx.today, '08:45'), 'Fever and headache', 38.4, 'Paracetamol, tepid sponging. Guardian called.', 'sent_home', userId]);
    rows.push([ctx.institutionId, pick(pool).id, at(ctx.today, '09:30'), 'Stomach ache', 37.0, 'Resting in the sick bay', 'resting', userId]);
    rows.push([ctx.institutionId, pick(pool).id, at(ctx.today, '10:10'), 'Cut finger in Pre-Technical class', null, 'Cleaned and plaster applied', 'back_to_class', userId]);
  }
  await insertMany(tx, 'sickbay_visits', ['institution_id', 'student_id', 'visited_at', 'complaint', 'temperature', 'action', 'outcome', 'recorded_by'], rows);
}

// ───── Library: about 60 titles, loans, returns and some overdue
async function seedLibrary(tx: Tx, ctx: DemoContext, R: Rand, userId: string) {
  const fiction: [string, string, string][] = [
    ['The River and the Source', 'Margaret A. Ogola', 'Novel'], ['I Swear by Apollo', 'Margaret A. Ogola', 'Novel'], ['Weep Not, Child', 'Ngũgĩ wa Thiong’o', 'Novel'],
    ['The River Between', 'Ngũgĩ wa Thiong’o', 'Novel'], ['A Grain of Wheat', 'Ngũgĩ wa Thiong’o', 'Novel'], ['Things Fall Apart', 'Chinua Achebe', 'Novel'],
    ['No Longer at Ease', 'Chinua Achebe', 'Novel'], ['Arrow of God', 'Chinua Achebe', 'Novel'], ['Blossoms of the Savannah', 'Henry R. Ole Kulet', 'Novel'],
    ['Going Down River Road', 'Meja Mwangi', 'Novel'], ['Kill Me Quick', 'Meja Mwangi', 'Novel'], ['Coming to Birth', 'Marjorie Oludhe Macgoye', 'Novel'],
    ['The Promised Land', 'Grace Ogot', 'Novel'], ['Land Without Thunder', 'Grace Ogot', 'Short stories'], ['Siku Njema', 'Ken Walibora', 'Riwaya'],
    ['Kufa Kuzikana', 'Ken Walibora', 'Riwaya'], ['Kusadikika', 'Shaaban Robert', 'Riwaya'], ['Kisima cha Giningi', 'Mohammed S. Abdulla', 'Riwaya'],
    ['A Doll’s House', 'Henrik Ibsen', 'Play'], ['An Enemy of the People', 'Henrik Ibsen', 'Play'], ['The Pearl', 'John Steinbeck', 'Novel'],
    ['Animal Farm', 'George Orwell', 'Novel'], ['Half of a Yellow Sun', 'Chimamanda Ngozi Adichie', 'Novel'], ['Purple Hibiscus', 'Chimamanda Ngozi Adichie', 'Novel'],
    ['Long Walk to Freedom', 'Nelson Mandela', 'Biography'], ['Unbowed', 'Wangari Maathai', 'Biography'], ['The Boy Who Harnessed the Wind', 'William Kamkwamba', 'Biography'],
    ['Charlotte’s Web', 'E. B. White', 'Children'], ['Matilda', 'Roald Dahl', 'Children'], ['The Lion, the Witch and the Wardrobe', 'C. S. Lewis', 'Children'],
  ];
  const reference: [string, string | null, string][] = [
    ['Oxford Primary Atlas for Kenya', null, 'Reference'], ['Kamusi ya Kiswahili Sanifu', 'TUKI', 'Reference'], ['Longman Dictionary of Contemporary English', null, 'Reference'],
    ['Encyclopaedia of African Wildlife', null, 'Reference'], ['The Constitution of Kenya, 2010 (learner edition)', null, 'Reference'], ['Children’s Illustrated Science Dictionary', null, 'Reference'],
  ];
  const tertiary = ['tvet', 'college', 'university'].includes(ctx.type);
  const subjectNames = Object.keys(ctx.subjects);
  const common = ['Mathematics', 'English', 'Kiswahili', 'Integrated Science'].filter((s) => subjectNames.includes(s));
  const textbooks: [string, null, string][] = [];
  if (tertiary) for (const s of subjectNames.slice(0, 24)) textbooks.push([`${s}: course text`, null, 'Textbook']);
  else {
    const subjects = common.length ? common : subjectNames.slice(0, 4);
    for (const l of Object.keys(ctx.levels).slice(0, 6)) for (const s of subjects) textbooks.push([`${s} Learner’s Book, ${l}`, null, 'Textbook']);
  }
  const all = [...fiction, ...reference, ...textbooks].slice(0, 64);
  const bookIds: { id: string; copies: number; textbook: boolean }[] = [];
  for (const [title, author, category] of all) {
    const copies = category === 'Textbook' ? 8 + Math.floor(R() * 12) : category === 'Reference' ? 1 + Math.floor(R() * 2) : 2 + Math.floor(R() * 4);
    const isbn = R() < 0.6 ? `978${String(Math.floor(R() * 1e10)).padStart(10, '0')}` : null;
    const id = (await tx.query<{ id: string }>(`insert into library_books (institution_id, title, author, isbn, category, copies) values ($1,$2,$3,$4,$5,$6) returning id`, [ctx.institutionId, title, author, isbn, category, copies])).rows[0].id;
    bookIds.push({ id, copies, textbook: category === 'Textbook' });
  }
  const lendable = bookIds.filter((b) => b.copies > 1);
  const out = new Map<string, number>();
  const borrow = (b: { id: string; copies: number }) => {
    const n = out.get(b.id) ?? 0;
    if (n >= b.copies - 1) return false;
    out.set(b.id, n + 1);
    return true;
  };
  const rows: unknown[][] = [];
  const pool = others(ctx);
  const t = ctx.today;
  // Open loans: most due soon, about ten overdue.
  for (const [i, s] of sample(R, pool, 40).entries()) {
    const b = lendable[Math.floor(R() * lendable.length)];
    if (!borrow(b)) continue;
    const overdue = i < 10;
    const borrowed = addDays(t, overdue ? -(16 + Math.floor(R() * 20)) : -Math.floor(R() * 12));
    rows.push([ctx.institutionId, b.id, s.id, null, borrowed, addDays(borrowed, 14), null, userId]);
  }
  // Returned loans over the term.
  for (const s of sample(R, pool, 35)) {
    const b = lendable[Math.floor(R() * lendable.length)];
    const borrowed = addDays(t, -(20 + Math.floor(R() * 40)));
    rows.push([ctx.institutionId, b.id, s.id, null, borrowed, addDays(borrowed, 14), addDays(borrowed, 5 + Math.floor(R() * 14)), userId]);
  }
  // Staff loans (teachers borrow references and set books).
  for (const staffId of ctx.teachers.slice(0, 3).map((x) => x.id)) {
    const b = lendable[Math.floor(R() * lendable.length)];
    if (borrow(b)) rows.push([ctx.institutionId, b.id, null, staffId, addDays(t, -7), addDays(t, 21), null, userId]);
  }
  // The demo parent's children each have a book out.
  for (const [i, kid] of ctx.parentChildren.entries()) {
    const b = lendable.find((x) => !x.textbook && borrow(x));
    if (b) rows.push([ctx.institutionId, b.id, kid, null, addDays(t, -6 - i * 4), addDays(t, 8 - i * 4), null, userId]);
  }
  await insertMany(tx, 'library_loans', ['institution_id', 'book_id', 'student_id', 'staff_id', 'borrowed_on', 'due_on', 'returned_on', 'recorded_by'], rows);
}
