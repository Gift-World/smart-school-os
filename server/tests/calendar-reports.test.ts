import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { addDays, localDate } from '../src/core/lib/time.js';
import { withSystem } from '../src/core/db/client.js';

let app: App;
before(async () => {
  app = await setup();
});

const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const range = () => {
  const today = localDate();
  return `from=${addDays(today, -7)}&to=${addDays(today, 21)}`;
};

test('seed gives the demo school a calendar of events', async () => {
  const rows = await sys<{ kind: string }>(`select e.kind from calendar_events e join institutions i on i.id = e.institution_id where i.name like 'Mwangaza%'`);
  assert.ok(rows.length >= 10, `expected seeded events, got ${rows.length}`);
  for (const k of ['holiday', 'meeting', 'exam', 'parents_day', 'sports']) assert.ok(rows.some((r) => r.kind === k), `missing ${k}`);
});

test('audience filtering: a parent does not see staff-only meetings', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const r = await parent.get(`/api/calendar?${range()}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.items.length > 0);
  assert.ok(!r.body.items.some((i: any) => i.title === 'Staff meeting'), 'parent must not see the staff meeting');
  assert.ok(r.body.items.some((i: any) => i.kind === 'parents_day'), 'parent sees parents’ day');
  const principal = await new Client(app).login('principal@mwangaza.test');
  const p = await principal.get(`/api/calendar?${range()}`);
  assert.ok(p.body.items.some((i: any) => i.title === 'Staff meeting'), 'staff see the staff meeting');

  // A new staff-only event stays hidden from the parent and the learner.
  const ev = await principal.post('/api/calendar/events', { title: 'Heads of department briefing', kind: 'meeting', startsOn: addDays(localDate(), 3), allDay: false, startsAt: '14:00', endsAt: '15:00', audience: 'staff' });
  assert.equal(ev.status, 201, JSON.stringify(ev.body));
  assert.ok(!(await parent.get(`/api/calendar?${range()}`)).body.items.some((i: any) => i.title === 'Heads of department briefing'));
  const learner = await new Client(app).login('learner@mwangaza.test');
  assert.ok(!(await learner.get(`/api/calendar?${range()}`)).body.items.some((i: any) => i.title === 'Heads of department briefing'));
  // Teachers cannot add events.
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.post('/api/calendar/events', { title: 'Mine', kind: 'other', startsOn: localDate() })).status, 403);
  // Validation
  const bad = await principal.post('/api/calendar/events', { title: 'Trip', kind: 'trip', startsOn: localDate(), audience: 'classes', classIds: [] });
  assert.equal(bad.status, 422);
});

test('a teacher’s calendar includes their lessons; the upcoming card and ics export work', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const r = await teacher.get(`/api/calendar?${range()}`);
  assert.equal(r.status, 200);
  assert.ok(r.body.items.some((i: any) => i.source === 'lesson' && i.startTime), 'teacher sees lessons');
  assert.ok(r.body.items.some((i: any) => i.kind === 'term' || i.kind === 'holiday' || i.kind === 'exam'));
  const up = await teacher.get('/api/calendar/upcoming?limit=5');
  assert.equal(up.status, 200);
  assert.ok(up.body.items.length > 0 && up.body.items.length <= 5);
  const ics = await teacher.get('/api/calendar/export.ics');
  assert.equal(ics.status, 200);
  assert.match(String(ics.body), /BEGIN:VCALENDAR[\s\S]*BEGIN:VEVENT[\s\S]*END:VCALENDAR/);
});

test('a teacher cannot open another teacher’s calendar, the principal can', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const mine = await sys<{ id: string }>(`select s.id from staff s join users u on u.id = s.user_id where u.email = 'teacher@mwangaza.test'`);
  const other = await idOf(`select ts.teacher_id as id from timetable_slots ts join staff s on s.id = ts.teacher_id where ts.teacher_id <> $1 limit 1`, [mine[0].id]);
  assert.equal((await teacher.get(`/api/calendar?staffId=${other}&${range()}`)).status, 403);
  const student = await idOf(`select id from students where status = 'active' and admission_no is not null and institution_id = (select institution_id from staff where id = $1) limit 1`, [other]);
  assert.equal((await teacher.get(`/api/calendar?studentId=${student}`)).status, 403);
  const principal = await new Client(app).login('principal@mwangaza.test');
  const r = await principal.get(`/api/calendar?staffId=${other}&${range()}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.subject.staffId, other);
  assert.ok(r.body.items.some((i: any) => i.source === 'lesson'));
  assert.equal((await principal.get(`/api/calendar?studentId=${student}&${range()}`)).status, 200);
});

test('profile works for teacher, parent and learner', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const t = await teacher.get('/api/profile');
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.ok(t.body.staff && Array.isArray(t.body.staff.teaching) && t.body.staff.leave);
  const parent = await new Client(app).login('parent@mwangaza.test');
  const p = await parent.get('/api/profile');
  assert.equal(p.status, 200);
  assert.ok(p.body.guardian.children.length > 0);
  assert.ok('attendance' in p.body.guardian.children[0] && 'results' in p.body.guardian.children[0]);
  const learner = await new Client(app).login('learner@mwangaza.test');
  const l = await learner.get('/api/profile');
  assert.equal(l.status, 200);
  assert.ok(l.body.student?.className && l.body.student.attendance);
});

test('reports need reports.analytics; fees need finance permission; CSV downloads', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.get('/api/reports')).status, 403);
  assert.equal((await teacher.get('/api/reports/attendance')).status, 403);

  const hr = await new Client(app).login('principal@mwangaza.test');
  const list = await hr.get('/api/reports');
  assert.equal(list.status, 200);
  for (const [key, views] of Object.entries({ attendance: ['daily', 'class', 'learner', 'chronic'], punctuality: ['staff', 'daily'], fees: ['collections', 'arrears', 'class'], academics: ['matrix', 'distribution', 'movers'], enrolment: ['level', 'gender', 'admissions'] })) {
    for (const view of views) {
      const r = await hr.get(`/api/reports/${key}?view=${view}&from=${addDays(localDate(), -60)}&to=${localDate()}`);
      assert.equal(r.status, 200, `${key}/${view}: ${JSON.stringify(r.body)}`);
      assert.ok(Array.isArray(r.body.table.rows) && r.body.table.columns.length > 0, `${key}/${view} table`);
    }
  }
  const att = await hr.get(`/api/reports/attendance?view=class&from=${addDays(localDate(), -30)}&to=${localDate()}`);
  assert.ok(att.body.table.rows.length > 0);

  // A role with reports.analytics but no finance access cannot open the fee report.
  const inst = await idOf(`select id from institutions where name like 'Mwangaza%'`);
  const roleId = await idOf(`insert into roles (institution_id, key, name, dashboard, permissions) values ($1, 'analyst', 'Analyst', 'staff', $2) returning id`, [inst, ['reports.analytics', 'students.view', 'attendance.view', 'calendar.view']]);
  const uid = await idOf(`insert into users (email, full_name) values ('analyst@mwangaza.test', 'Data Analyst') returning id`);
  await sys(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3)`, [inst, uid, roleId]);
  const analyst = new Client(app);
  const demo = await analyst.post('/api/auth/demo/login', { userId: uid, institutionId: inst });
  assert.equal(demo.status, 200, JSON.stringify(demo.body));
  assert.equal((await analyst.get('/api/reports/fees')).status, 403);
  assert.equal((await analyst.get('/api/reports/attendance')).status, 200);

  const csv = await hr.req('GET', `/api/reports/attendance?view=class&format=csv&from=${addDays(localDate(), -30)}&to=${localDate()}`);
  assert.equal(csv.status, 200);
  assert.match(String(csv.body), /Class,Learners,Present/);
  const fcsv = await hr.req('GET', `/api/reports/fees?view=arrears&format=csv`);
  assert.equal(fcsv.status, 200);
});

test('tenant isolation: another school sees none of Mwangaza’s calendar or people', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  const r = await lake.get(`/api/calendar?${range()}`);
  assert.equal(r.status, 200);
  assert.ok(!r.body.items.some((i: any) => i.source === 'event'), 'no Mwangaza events');
  const mwStaff = await idOf(`select s.id from staff s join institutions i on i.id = s.institution_id where i.name like 'Mwangaza%' limit 1`);
  assert.equal((await lake.get(`/api/calendar?staffId=${mwStaff}`)).status, 404);
  const ev = await idOf(`select e.id from calendar_events e join institutions i on i.id = e.institution_id where i.name like 'Mwangaza%' limit 1`);
  assert.equal((await lake.put(`/api/calendar/events/${ev}`, { title: 'Hijack', kind: 'other', startsOn: localDate() })).status, 404);
  const rep = await lake.get('/api/reports/enrolment');
  assert.equal(rep.status, 200);
  assert.equal(rep.body.summary[0].value, 20);
});
