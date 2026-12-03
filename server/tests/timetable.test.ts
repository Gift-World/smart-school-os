import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { clock, localDate, addDays, isWeekend } from '../src/core/lib/time.js';
import { withSystem } from '../src/core/db/client.js';

let app: App;
const realNow = clock.now;
before(async () => {
  app = await setup();
});
after(() => {
  clock.now = realNow;
});

const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const mwangaza = () => idOf(`select id from institutions where slug like 'mwangaza%' or name like 'Mwangaza%' limit 1`);
const staffId = (name: string) => idOf(`select id from staff where full_name = $1`, [name]);
const isoWeekday = (d: string) => ((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;

test('seeded timetable covers every class without teacher or class clashes', async () => {
  const inst = await mwangaza();
  const [{ n }] = await sys<{ n: number }>(`select count(*)::int as n from timetable_slots where institution_id = $1`, [inst]);
  assert.ok(n > 200, `expected a full timetable, got ${n} lessons`);
  const teacherClash = await sys(`select teacher_id, weekday, period_id from timetable_slots where institution_id = $1 and teacher_id is not null group by 1,2,3 having count(*) > 1`, [inst]);
  assert.equal(teacherClash.length, 0);
  const overTwo = await sys(`select class_id, subject_id, weekday from timetable_slots where institution_id = $1 group by 1,2,3 having count(*) > 2`, [inst]);
  assert.equal(overTwo.length, 0);
  const classesWithout = await sys(`select c.name from classes c where c.institution_id = $1 and not exists (select 1 from timetable_slots ts where ts.class_id = c.id)`, [inst]);
  assert.deepEqual(classesWithout, []);
});

test('auto-generate previews and applies lessons without clashes', async () => {
  const deputy = await new Client(app).login('deputy@mwangaza.test');
  const preview = await deputy.post('/api/timetable/generate', {});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.applied, false);
  assert.ok(preview.body.lessons > 200);
  const seenTeacher = new Set<string>();
  const seenClass = new Set<string>();
  const perDay = new Map<string, number>();
  for (const s of preview.body.slots) {
    if (s.teacherId) {
      const k = `${s.teacherId}|${s.weekday}|${s.periodId}`;
      assert.ok(!seenTeacher.has(k), `teacher clash ${k}`);
      seenTeacher.add(k);
    }
    const ck = `${s.classId}|${s.weekday}|${s.periodId}`;
    assert.ok(!seenClass.has(ck), `class clash ${ck}`);
    seenClass.add(ck);
    const dk = `${s.classId}|${s.subjectId}|${s.weekday}`;
    perDay.set(dk, (perDay.get(dk) ?? 0) + 1);
  }
  assert.ok([...perDay.values()].every((v) => v <= 2), 'at most 2 lessons of a learning area per day');
  assert.ok(Array.isArray(preview.body.unplaced));

  // Regenerate one class and apply: other classes' teachers stay unclashed.
  const meta = await deputy.get('/api/timetable/meta');
  const cls = meta.body.classes.find((c: any) => c.name === 'Grade 7 Blue');
  const applied = await deputy.post('/api/timetable/generate', { classId: cls.id, apply: true });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.applied, true);
  assert.ok(applied.body.lessons > 25);
  const clash = await sys(`select 1 from timetable_slots where teacher_id is not null group by teacher_id, weekday, period_id having count(*) > 1`);
  assert.equal(clash.length, 0);

  // Teachers cannot generate.
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.post('/api/timetable/generate', {})).status, 403);
  // But they can see their own timetable.
  const mine = await teacher.get('/api/timetable?mine=1');
  assert.equal(mine.status, 200);
  assert.ok(mine.body.slots.length > 0);
});

test('a teacher cannot be double-booked: clear 409 naming the clash', async () => {
  const deputy = await new Client(app).login('deputy@mwangaza.test');
  const david = await staffId('David Omondi Owino');
  const tt = await deputy.get(`/api/timetable?teacherId=${david}`);
  assert.equal(tt.status, 200);
  const busy = tt.body.slots.find((s: any) => !s.isCover);
  assert.ok(busy, 'David has lessons');
  const meta = await deputy.get('/api/timetable/meta');
  const other = meta.body.classes.find((c: any) => c.id !== busy.classId);
  const res = await deputy.put('/api/timetable/slots', { classId: other.id, weekday: busy.weekday, periodId: busy.periodId, subjectId: busy.subjectId, teacherId: david });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /David Omondi Owino already teaches/);
  assert.ok(res.body.error.includes(busy.className));

  // A break period cannot hold a lesson; a free move works.
  const brk = meta.body.periods.find((p: any) => p.kind !== 'lesson');
  assert.equal((await deputy.put('/api/timetable/slots', { classId: other.id, weekday: 1, periodId: brk.id, subjectId: busy.subjectId, teacherId: null })).status, 422);
});

test('cover suggestions exclude busy and absent teachers; assigning notifies the cover teacher', async () => {
  const today = localDate();
  const date = isWeekend(today) ? addDays(today, isoWeekday(today) === 6 ? 2 : 1) : today;
  if (date === today) clock.now = () => new Date(`${today}T07:00:00Z`); // 10:00 in Nairobi, after school start
  try {
    const deputy = await new Client(app).login('deputy@mwangaza.test');
    const principal = await new Client(app).login('principal@mwangaza.test');
    const hassan = await staffId('Hassan Ali Juma');
    // Hassan goes on approved leave on the chosen date.
    const req = await deputy.post('/api/leave', { staffId: hassan, kind: 'other', startsOn: date, endsOn: date, reason: 'Court summons' });
    assert.equal(req.status, 201, JSON.stringify(req.body));
    assert.equal((await principal.post(`/api/leave/${req.body.id}/decide`, { decision: 'approve' })).status, 200);

    const cover = await deputy.get(`/api/timetable/cover?date=${date}`);
    assert.equal(cover.status, 200, JSON.stringify(cover.body));
    const hassanLessons = cover.body.lessons.filter((l: any) => l.teacherId === hassan);
    assert.ok(hassanLessons.length > 0, 'Hassan has lessons needing cover');
    assert.ok(hassanLessons.every((l: any) => l.reason === 'leave'));
    const awayIds = new Set(cover.body.away.map((a: any) => a.staffId));
    assert.ok(awayIds.has(hassan));
    if (date === today) {
      // Seeded: Lucy has not clocked in today.
      assert.ok(awayIds.has(await staffId('Lucy Njeri Kariuki')));
    }
    const wd = isoWeekday(date);
    for (const l of cover.body.lessons) {
      const busy = new Set((await sys<{ teacher_id: string }>(`select teacher_id from timetable_slots where weekday = $1 and period_id = $2 and teacher_id is not null`, [wd, l.periodId])).map((r) => r.teacher_id));
      for (const s of l.suggestions) {
        assert.ok(!awayIds.has(s.teacherId), `${s.name} is away but suggested`);
        assert.ok(!busy.has(s.teacherId) || awayIds.has(s.teacherId), `${s.name} is teaching in ${l.periodName} but suggested`);
      }
      // Ranked: same learning area first, then fewest lessons.
      for (let i = 1; i < l.suggestions.length; i++) {
        const a = l.suggestions[i - 1], b = l.suggestions[i];
        assert.ok(Number(a.sameSubject) > Number(b.sameSubject) || (a.sameSubject === b.sameSubject && a.lessonsToday <= b.lessonsToday));
      }
    }

    const lesson = hassanLessons.find((l: any) => l.suggestions.length);
    assert.ok(lesson, 'at least one lesson has a free teacher');
    const pickT = lesson.suggestions[0];
    const assigned = await deputy.post('/api/timetable/cover', { slotId: lesson.slotId, date, teacherId: pickT.teacherId });
    assert.equal(assigned.status, 201, JSON.stringify(assigned.body));
    const [msg] = await sys(`select body from notifications where template = 'lesson_cover_assigned' and entity_id = $1`, [assigned.body.id]);
    assert.ok(msg && msg.body.includes(lesson.className));
    // An away teacher cannot be assigned.
    assert.equal((await deputy.post('/api/timetable/cover', { slotId: lesson.slotId, date, teacherId: hassan })).status, 422);
    const again = await deputy.get(`/api/timetable/cover?date=${date}`);
    const after = again.body.lessons.find((l: any) => l.slotId === lesson.slotId);
    assert.equal(after.cover.teacherId, pickT.teacherId);
    // The cover teacher is now busy in that period, so is not suggested elsewhere in it.
    for (const l of again.body.lessons.filter((x: any) => x.periodId === lesson.periodId && x.slotId !== lesson.slotId))
      assert.ok(!l.suggestions.some((s: any) => s.teacherId === pickT.teacherId));
    // Teachers cannot see or assign cover.
    const teacher = await new Client(app).login('teacher@mwangaza.test');
    assert.equal((await teacher.get(`/api/timetable/cover?date=${date}`)).status, 403);
  } finally {
    clock.now = realNow;
  }
});

test('leave: request → approve → balance reduced; teachers cannot approve', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const deputy = await new Client(app).login('deputy@mwangaza.test');
  const year = Number(localDate().slice(0, 4));
  const before = await teacher.get('/api/leave/mine');
  assert.equal(before.status, 200, JSON.stringify(before.body));
  const annualBefore = before.body.balances.find((b: any) => b.kind === 'annual');
  assert.equal(annualBefore.entitled, 21);
  assert.equal(before.body.balances.find((b: any) => b.kind === 'sick').entitled, 30);

  // A weekend-only request is rejected; a Mon–Wed request counts working days only.
  let sat = `${year}-02-01`;
  while (isoWeekday(sat) !== 6) sat = addDays(sat, 1);
  assert.equal((await teacher.post('/api/leave', { kind: 'annual', startsOn: sat, endsOn: addDays(sat, 1) })).status, 422);
  const startsOn = addDays(sat, 2); // Monday
  const reqEnd = addDays(startsOn, 6); // Monday to Sunday: 5 working days
  const req = await teacher.post('/api/leave', { kind: 'annual', startsOn, endsOn: reqEnd, reason: 'Family visit' });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  assert.equal(req.body.workingDays, 5);
  // Overlapping request is refused.
  assert.equal((await teacher.post('/api/leave', { kind: 'sick', startsOn, endsOn: startsOn })).status, 409);

  // Teacher cannot approve (no leave.manage).
  assert.equal((await teacher.post(`/api/leave/${req.body.id}/decide`, { decision: 'approve' })).status, 403);
  assert.equal((await teacher.get('/api/leave/requests')).status, 403);

  const queue = await deputy.get('/api/leave/requests');
  assert.ok(queue.body.some((r: any) => r.id === req.body.id));
  const ok = await deputy.post(`/api/leave/${req.body.id}/decide`, { decision: 'approve', note: 'Enjoy' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await deputy.post(`/api/leave/${req.body.id}/decide`, { decision: 'decline' })).status, 409);

  const afterRes = await teacher.get('/api/leave/mine');
  const annualAfter = afterRes.body.balances.find((b: any) => b.kind === 'annual');
  assert.equal(annualAfter.used, annualBefore.used + 5);
  assert.equal(annualAfter.remaining, annualBefore.remaining - 5);
  const [note] = await sys(`select body from notifications where template = 'leave_approved' and entity_id = $1`, [req.body.id]);
  assert.match(note.body, /approved/);

  // Who's away (next 30 days) includes the seeded approved/pending leave.
  const away = await deputy.get('/api/leave/away');
  assert.equal(away.status, 200);
  assert.ok(away.body.items.length >= 1);
});

test('attendance correction: teacher requests, leader approves, register and audit updated', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const deputy = await new Client(app).login('deputy@mwangaza.test');

  const list = await teacher.get('/api/attendance/corrections');
  assert.equal(list.status, 200);
  assert.equal(list.body.canReview, false);
  assert.ok(list.body.items.some((i: any) => i.status === 'pending'), 'seeded pending correction');

  const classes = await teacher.get('/api/attendance/corrections/classes');
  const g8 = classes.body.find((c: any) => c.name === 'Grade 8 Blue');
  assert.ok(g8);
  const [{ d }] = await sys<{ d: string }>(`select max(date)::text as d from attendance_records where class_id = $1 and date < $2`, [g8.id, localDate()]);
  const marks = await teacher.get(`/api/attendance/corrections/marks?classId=${g8.id}&date=${d}`);
  assert.equal(marks.status, 200);
  const learner = marks.body.find((m: any) => m.status && m.status !== 'excused' && !m.pendingCorrection);
  const req = await teacher.post('/api/attendance/corrections', { studentId: learner.id, date: d, toStatus: 'excused', reason: 'Guardian sent a medical note' });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  assert.equal(req.body.status, 'pending');
  // Not applied yet.
  let [rec] = await sys(`select status from attendance_records where student_id = $1 and date = $2`, [learner.id, d]);
  assert.equal(rec.status, learner.status);
  // Duplicate pending request refused; teacher cannot decide.
  assert.equal((await teacher.post('/api/attendance/corrections', { studentId: learner.id, date: d, toStatus: 'late', reason: 'Another try' })).status, 409);
  assert.equal((await teacher.post(`/api/attendance/corrections/${req.body.id}/decide`, { decision: 'approve' })).status, 403);

  // Not a class she teaches → 403.
  const mary = await staffId('Mary Wanjiru Kamau');
  const [foreign] = await sys<{ id: string }>(
    `select s.id from students s join classes c on c.id = s.class_id where c.class_teacher_id is distinct from $1
       and not exists (select 1 from class_subjects cs where cs.class_id = c.id and cs.teacher_id = $1) limit 1`,
    [mary],
  );
  if (foreign) assert.equal((await teacher.post('/api/attendance/corrections', { studentId: foreign.id, date: d, toStatus: 'present', reason: 'Not my class' })).status, 403);

  const queue = await deputy.get('/api/attendance/corrections?status=pending');
  assert.equal(queue.body.canReview, true);
  assert.ok(queue.body.items.some((i: any) => i.id === req.body.id));
  const ok = await deputy.post(`/api/attendance/corrections/${req.body.id}/decide`, { decision: 'approve' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  [rec] = await sys(`select status from attendance_records where student_id = $1 and date = $2`, [learner.id, d]);
  assert.equal(rec.status, 'excused');
  const audits = await sys(`select data from audit_log where action = 'attendance.corrected' and entity_id = $1`, [learner.id]);
  assert.ok(audits.length >= 1);

  // A leader's own correction applies immediately.
  const other = marks.body.find((m: any) => m.id !== learner.id && m.status && m.status !== 'late' && !m.pendingCorrection);
  const direct = await deputy.post('/api/attendance/corrections', { studentId: other.id, date: d, toStatus: 'late', reason: 'Gate book shows 8:05 arrival' });
  assert.equal(direct.status, 201, JSON.stringify(direct.body));
  assert.equal(direct.body.status, 'approved');
  [rec] = await sys(`select status from attendance_records where student_id = $1 and date = $2`, [other.id, d]);
  assert.equal(rec.status, 'late');
});

test('tenant isolation: another school cannot see or change Mwangaza timetable, leave or corrections', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  const deputy = await new Client(app).login('deputy@mwangaza.test');
  const meta = await deputy.get('/api/timetable/meta');
  const mwClass = meta.body.classes[0];
  const mwPeriod = meta.body.periods.find((p: any) => p.kind === 'lesson');

  assert.equal((await lake.get(`/api/timetable?classId=${mwClass.id}`)).status, 404);
  const lakeMeta = await lake.get('/api/timetable/meta');
  assert.equal(lakeMeta.status, 200);
  assert.ok(!lakeMeta.body.classes.some((c: any) => c.id === mwClass.id));
  assert.ok(!lakeMeta.body.periods.some((p: any) => p.id === mwPeriod.id));
  assert.equal((await lake.put('/api/timetable/slots', { classId: mwClass.id, weekday: 1, periodId: mwPeriod.id, subjectId: null })).status, 404);

  const leaveId = await idOf(`select id from leave_requests where status = 'pending' and institution_id = $1 limit 1`, [await mwangaza()]);
  assert.equal((await lake.post(`/api/leave/${leaveId}/decide`, { decision: 'approve' })).status, 404);
  const lakeQueue = await lake.get('/api/leave/requests?status=all');
  assert.equal(lakeQueue.status, 200);
  assert.ok(!lakeQueue.body.some((r: any) => r.id === leaveId));

  const corrId = await idOf(`select id from attendance_corrections where status = 'pending' limit 1`);
  assert.equal((await lake.post(`/api/attendance/corrections/${corrId}/decide`, { decision: 'approve' })).status, 404);
  const lakeCorr = await lake.get('/api/attendance/corrections');
  assert.ok(!lakeCorr.body.items.some((i: any) => i.id === corrId));
  const lakeCover = await lake.get(`/api/timetable/cover`);
  assert.equal(lakeCover.status, 200);
  assert.ok(!lakeCover.body.lessons.some((l: any) => l.classId === mwClass.id));
});
