import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { parseDate } from '../src/operations/people/import.routes.js';

let app: App;
before(async () => {
  app = await setup();
});

const login = (email: string) => new Client(app).login(email);
const mwangaza = () => idOf(`select id from institutions where slug like 'mwangaza%' limit 1`);
const className = async () => {
  const inst = await mwangaza();
  return withSystem(async (tx) => (await tx.query<{ name: string }>(`select name from classes where institution_id = $1 order by name limit 1`, [inst])).rows[0].name);
};

test('dates: day-first and ISO, rejects impossible dates', () => {
  assert.equal(parseDate('2014-03-09'), '2014-03-09');
  assert.equal(parseDate('9/3/2014'), '2014-03-09');
  assert.equal(parseDate('09-03-2014'), '2014-03-09');
  assert.equal(parseDate('31/02/2014'), null);
  assert.equal(parseDate('next week'), null);
  assert.equal(parseDate(''), undefined);
});

test('learner import: preview finds problems, import keeps good rows, siblings share a guardian', async () => {
  const p = await login('principal@mwangaza.test');
  const klass = await className();
  const rows = [
    { firstName: 'Amani', lastName: 'Bulkimport', gender: 'F', dateOfBirth: '9/3/2015', className: klass.toUpperCase(), guardianName: 'Rose Bulkimport', guardianPhone: '0711 000 101', guardianEmail: 'rose.bulk@example.test', guardianRelationship: 'Mother' },
    { firstName: 'Baraka', lastName: 'Bulkimport', gender: 'boy', className: klass, guardianName: 'Rose Bulkimport', guardianPhone: '+254711000101' },
    { firstName: 'C', lastName: 'Nolast', gender: 'x', className: 'Grade 99 Nowhere', guardianName: '', guardianPhone: '123', dateOfBirth: '31/02/2015' },
    { admissionNo: 'BULK-1', firstName: 'Dina', lastName: 'Twice', gender: 'F', className: klass, guardianName: 'Ann Twice', guardianPhone: '0711000102' },
    { admissionNo: 'bulk-1', firstName: 'Eli', lastName: 'Twice', gender: 'M', className: klass, guardianName: 'Ann Twice', guardianPhone: '0711000102' },
  ];
  const dry = await p.post('/api/students/import', { rows, consentOnFile: false });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.dryRun, true);
  assert.equal(dry.body.valid, 3);
  const bad = dry.body.errors.filter((e: any) => e.row === 4).map((e: any) => e.field).sort();
  assert.deepEqual(bad, ['className', 'dateOfBirth', 'firstName', 'gender', 'guardianName', 'guardianPhone']);
  assert.ok(dry.body.errors.some((e: any) => e.row === 6 && /twice/.test(e.message)));

  // Nothing written by the preview.
  const inst = await mwangaza();
  const count = () => withSystem(async (tx) => (await tx.query<{ n: number }>(`select count(*)::int n from students where institution_id = $1 and last_name in ('Bulkimport','Twice')`, [inst])).rows[0].n);
  assert.equal(await count(), 0);

  // Importing needs the consent confirmation.
  assert.equal((await p.post('/api/students/import', { rows, dryRun: false, consentOnFile: false })).status, 422);

  const res = await p.post('/api/students/import', { rows, dryRun: false, consentOnFile: true, inviteGuardians: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.created, 3);
  assert.equal(await count(), 3);
  assert.equal(res.body.invited, 1, 'one invitation for the one guardian with an email');

  const g = await withSystem(async (tx) => (await tx.query<{ n: number }>(`select count(distinct sg.guardian_id)::int n from students s join student_guardians sg on sg.student_id = s.id where s.institution_id = $1 and s.last_name = 'Bulkimport'`, [inst])).rows[0].n);
  assert.equal(g, 1, 'siblings with the same phone share one guardian');
  const consents = await withSystem(async (tx) => (await tx.query<{ n: number }>(`select count(*)::int n from consents c join students s on s.id = c.student_id where s.last_name = 'Bulkimport' and c.purpose = 'core_records' and c.granted`, [])).rows[0].n);
  assert.equal(consents, 2);

  // Re-running the same file reports the existing admission number instead of duplicating it.
  const again = await p.post('/api/students/import', { rows: [rows[3]], consentOnFile: true });
  assert.equal(again.body.valid, 0);
  assert.match(again.body.errors[0].message, /already in Owlbrain/);
});

test('learner import needs students.manage', async () => {
  const t = await login('teacher@mwangaza.test');
  const r = await t.post('/api/students/import', { rows: [{ firstName: 'X' }], consentOnFile: true });
  assert.equal(r.status, 403);
});

test('staff import: roles from names or job titles, duplicates caught, invitations created', async () => {
  const p = await login('principal@mwangaza.test');
  const rows = [
    { fullName: 'Peter Bulk Driver', email: 'peter.bulkdriver@example.test', phone: '0722 000 201', jobTitle: 'School Bus Driver' },
    { fullName: 'Mary Bulk Cook', jobTitle: 'Cook', role: 'Cook / Catering', employmentType: 'BOM' },
    { fullName: 'Jane Bulk Teacher', email: 'jane.bulkteacher@example.test', jobTitle: 'Teacher', teaching: 'yes', tscNo: '998877' },
    { fullName: 'Bad Role', role: 'Astronaut' },
    { fullName: 'Dup Email', email: 'JANE.bulkteacher@example.test' },
  ];
  const dry = await p.post('/api/staff/import', { rows });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.valid, 3);
  assert.equal(dry.body.withEmail, 2);
  assert.ok(dry.body.errors.some((e: any) => e.row === 5 && e.field === 'role'));
  assert.ok(dry.body.errors.some((e: any) => e.row === 6 && /twice/.test(e.message)));

  const res = await p.post('/api/staff/import', { rows, dryRun: false, invite: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.created, 3);
  assert.equal(res.body.invited, 2);

  const inst = await mwangaza();
  const roles = await withSystem(async (tx) =>
    (await tx.query<{ name: string; role: string; is_teaching: boolean }>(
      `select s.full_name as name, r.key as role, s.is_teaching from staff s join invitations i on i.staff_id = s.id join roles r on r.id = i.role_id where s.institution_id = $1 and s.full_name like '%Bulk%' order by s.full_name`,
      [inst],
    )).rows,
  );
  assert.deepEqual(roles.map((r) => [r.name, r.role, r.is_teaching]), [
    ['Jane Bulk Teacher', 'teacher', true],
    ['Peter Bulk Driver', 'driver', false],
  ]);
  const cook = await withSystem(async (tx) => (await tx.query<any>(`select employment_type, is_teaching from staff where full_name = 'Mary Bulk Cook'`)).rows[0]);
  assert.equal(cook.employment_type, 'bom');
  assert.equal(cook.is_teaching, false);

  // Importing the same people again is caught as duplicates.
  const again = await p.post('/api/staff/import', { rows: [rows[0]] });
  assert.match(again.body.errors[0].message, /already on the staff list/);
});
