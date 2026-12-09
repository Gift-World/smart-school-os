import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';

let app: App;
let principal: Client;
before(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  process.env.AI_RATE_LIMIT = '500';
  app = await setup();
  principal = await new Client(app).login('principal@mwangaza.test');
});

const ask = (c: Client, message: string, page?: { path: string; title?: string }) => c.post('/api/assistant/chat', { message, page });
const count = async (sql: string, params: unknown[] = []) => withSystem(async (tx) => Number((await tx.query<{ n: number }>(sql, params)).rows[0].n));

test('provider stays off by default; built-in engine answers', async () => {
  const s = await principal.get('/api/assistant/status');
  assert.equal(s.status, 200);
  assert.equal(s.body.externalProvider, false);
  assert.equal(s.body.engine, 'builtin');
  assert.equal(s.body.canManage, true);
  // Even with a key, the school must opt in before anything goes to Claude.
  process.env.ANTHROPIC_API_KEY = 'test-key-not-used';
  const r = await ask(principal, 'who is absent today');
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(r.body.engine, 'builtin');
  // Only leaders may change the setting.
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.put('/api/assistant/settings', { externalProvider: true })).status, 403);
  const on = await principal.put('/api/assistant/settings', { externalProvider: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.engine, 'builtin', 'no key configured, still built-in');
  assert.equal((await principal.put('/api/assistant/settings', { externalProvider: false })).status, 200);
});

test('built-in intents return the right data for the principal', async () => {
  const absent = await ask(principal, 'who is absnt today?');
  assert.equal(absent.status, 200, JSON.stringify(absent.body));
  assert.equal(absent.body.intent, 'absent_today');
  const expected = await count(`select count(*)::int as n from attendance_records where institution_id = (select id from institutions where name ilike 'Mwangaza%' limit 1) and date = (now() at time zone 'Africa/Nairobi')::date and status = 'absent'`);
  assert.match(absent.body.text, new RegExp(`${expected} learner`));
  assert.ok(absent.body.sources.some((s: any) => s.label.startsWith('Attendance')));

  const collected = await ask(principal, 'how much did we collect this week');
  assert.equal(collected.body.intent, 'collections');
  assert.match(collected.body.text, /collected this week/);

  const report = await ask(principal, "show Zawadi Odhiambo's report card");
  assert.equal(report.body.intent, 'report_card');
  assert.match(report.body.navigate.path, /^\/app\/report-cards\/[0-9a-f-]{36}$/);

  const bal = await ask(principal, 'fee balance for Baraka');
  assert.equal(bal.body.intent, 'fee_balance');
  assert.match(bal.body.text, /Baraka/);

  const open = await ask(principal, 'open timetable');
  // An explicit "open" request may change page; nothing else does.
  assert.deepEqual(open.body.navigate, { path: '/app/timetable', label: 'Timetable', auto: true });

  const cover = await ask(principal, 'which lessons need cover');
  assert.equal(cover.body.intent, 'cover');

  const summary = await ask(principal, 'summarise this page', { path: '/app/attendance', title: 'Attendance' });
  assert.equal(summary.body.intent, 'page_summary');
  assert.match(summary.body.text, /Attendance today/);

  const brief = await principal.get('/api/assistant/brief');
  assert.equal(brief.status, 200);
  assert.ok(brief.body.items.length >= 1 && brief.body.items.length <= 3);
});

test('a teacher asking for fee balances gets a polite refusal and no data', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const r = await ask(teacher, 'fee balance for Baraka');
  assert.equal(r.status, 200);
  assert.equal(r.body.refused, true);
  assert.deepEqual(r.body.sources, []);
  assert.doesNotMatch(r.body.text, /KES|Ksh|\d{3,}/);
  const reg = await ask(teacher, 'take register for grade 8 blue');
  assert.equal(reg.body.intent, 'take_register');
  assert.match(reg.body.navigate.path, /^\/app\/attendance\/register\//);
  // Pages outside the teacher's role are never opened.
  const fin = await ask(teacher, 'open fees');
  assert.equal(fin.body.navigate, undefined);
});

test('proposals are returned but nothing is written until the normal API is called', async () => {
  const before = await count(`select count(*)::int as n from announcements`);
  const r = await ask(principal, 'draft an announcement about sports day on Friday');
  assert.equal(r.body.intent, 'draft_announcement');
  const p = r.body.proposals.find((x: any) => x.kind === 'announcement');
  assert.ok(p, 'announcement proposal');
  const ev = r.body.proposals.find((x: any) => x.kind === 'calendar_event');
  assert.ok(ev, 'principal can also add it to the calendar');
  const events = await count(`select count(*)::int as n from calendar_events`);
  assert.equal(p.kind, 'announcement');
  assert.match(p.request.body.title, /Sports day/i);
  assert.equal(await count(`select count(*)::int as n from announcements`), before, 'nothing written yet');

  const leave = await ask(principal, 'approve leave requests');
  assert.ok(leave.body.proposals.every((x: any) => x.kind === 'leave_decision'));
  const pending = await count(`select count(*)::int as n from leave_requests where status = 'pending'`);
  assert.ok(pending >= 1);

  const reminders = await ask(principal, 'send fee reminders to Grade 6');
  const queued = await count(`select count(*)::int as n from notifications`);
  assert.equal(reminders.body.intent, 'fee_reminders');

  // Confirm = the client calls the normal endpoint with the user's session.
  const done = await principal.req(p.request.method, '/api' + p.request.path, p.request.body);
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(await count(`select count(*)::int as n from announcements`), before + 1);
  assert.equal(await count(`select count(*)::int as n from leave_requests where status = 'pending'`), pending);
  assert.equal(await count(`select count(*)::int as n from calendar_events`), events);
  assert.equal(await count(`select count(*)::int as n from notifications`), queued);
});

test('a parent can ask about their own children only', async () => {
  const parent = await new Client(app).login('parent@mwangaza.test');
  const own = await ask(parent, 'fee balance for Baraka');
  assert.equal(own.status, 200);
  assert.match(own.body.text, /Baraka/);
  assert.ok(!own.body.refused);
  const other = await withSystem(async (tx) => (await tx.query<{ first_name: string }>(`select first_name from students where last_name <> 'Odhiambo' and first_name not in ('Zawadi','Baraka') limit 1`)).rows[0].first_name);
  const r = await ask(parent, `fee balance for ${other}`);
  assert.equal(r.body.refused, true);
  assert.doesNotMatch(r.body.text, /KES|Ksh/);
  const rc = await ask(parent, `show ${other}'s report card`);
  assert.equal(rc.body.navigate, undefined);
  const kids = await ask(parent, 'how are my children doing');
  assert.match(kids.body.text, /Zawadi/);
  assert.match(kids.body.text, /Baraka/);
});

const blocksOf = (r: any, type?: string) => ((r.body.blocks ?? []) as any[]).filter((b) => !type || b.type === type);
const labels = (r: any) => blocksOf(r, 'stats').flatMap((b) => b.items.map((i: any) => i.label));

test('a dashboard question brings the figures into the chat as stats blocks', async () => {
  const r = await ask(principal, 'how is the school today?');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.intent, 'overview');
  const l = labels(r);
  for (const want of ['Attendance', 'Absent learners', 'Registers taken', 'Staff in', 'Collected today', 'Collected this term', 'Outstanding']) assert.ok(l.includes(want), `missing ${want}: ${l.join(', ')}`);
  // Stays in the chat: no automatic page change.
  assert.ok(!r.body.navigate?.auto);
  const absent = await count(`select count(*)::int as n from attendance_records where institution_id = (select id from institutions where name ilike 'Mwangaza%' limit 1) and date = (now() at time zone 'Africa/Nairobi')::date and status = 'absent'`);
  const item = blocksOf(r, 'stats')[0].items.find((i: any) => i.label === 'Absent learners');
  assert.equal(item.value, String(absent));

  const byClass = await ask(principal, 'attendance by class today');
  assert.equal(byClass.body.intent, 'attendance_today');
  const t = blocksOf(byClass, 'table')[0];
  assert.deepEqual(t.columns, ['Class', 'In', 'Absent', 'Rate']);
  assert.ok(t.rows.length >= 1 && t.rows.length <= 8);

  const owes = await ask(principal, 'who owes the most?');
  assert.equal(owes.body.intent, 'fee_balance');
  const ft = blocksOf(owes, 'table')[0];
  assert.ok(ft && ft.rows.length <= 8 && ft.columns.includes('Balance'));

  const rc = await ask(principal, "show Zawadi Odhiambo's report card");
  assert.ok(labels(rc).includes('Overall'));
});

test('navigate is only a link: answers never change page unless the user asked to open one', async () => {
  for (const q of ["show Zawadi Odhiambo's report card", 'fee balance for Baraka', 'who is absent today', 'how much did we collect this week']) {
    const r = await ask(principal, q);
    assert.equal(r.status, 200);
    assert.ok(!r.body.navigate?.auto, `${q} should not auto-navigate`);
  }
  const rc = await ask(principal, "show Zawadi Odhiambo's report card");
  assert.match(rc.body.navigate.path, /^\/app\/report-cards\//, 'still offered as an Open chip');
  assert.doesNotMatch(rc.body.text, /Opening/);
  const go = await ask(principal, 'go to the timetable');
  assert.equal(go.body.navigate.auto, true);
});

test('teachers and parents never get school-wide fee data in blocks', async () => {
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  for (const q of ['how is the school today?', 'show me the dashboard', 'who owes the most?']) {
    const r = await ask(teacher, q);
    assert.equal(r.status, 200);
    const json = JSON.stringify(r.body.blocks ?? []);
    assert.doesNotMatch(json, /KES|Ksh|Outstanding|Collected|Balance/i, q);
    assert.ok(!r.body.sources.some((s: any) => /Fees/.test(s.label)), q);
  }
  const tOverview = await ask(teacher, 'how is the school today?');
  assert.equal(tOverview.body.intent, 'overview');
  assert.ok(blocksOf(tOverview, 'list').some((b) => b.title === 'My classes'));

  const parent = await new Client(app).login('parent@mwangaza.test');
  const day = await ask(parent, "how is my child's day?");
  assert.equal(day.status, 200);
  const titles = blocksOf(day, 'stats').map((b) => b.title);
  assert.ok(titles.some((x) => /^Zawadi/.test(x)) && titles.some((x) => /^Baraka/.test(x)), titles.join(', '));
  assert.ok(labels(day).includes('Fee balance'), 'own children only');
  assert.ok(labels(day).includes('Term attendance'));
  assert.ok(!labels(day).some((x) => /Collected|Outstanding|Absent learners|Staff in/.test(x)), 'no school-wide figures');
  assert.ok(!day.body.sources.some((s: any) => /this term$/.test(s.label) && /Fees & payments/.test(s.label)));
  const pDash = await ask(parent, 'how is the school today?');
  assert.ok(!labels(pDash).some((x) => /Collected|Outstanding|Absent learners|Staff in/.test(x)));
});

test('every assistant request is audited without the message text', async () => {
  const rows = await withSystem(async (tx) => (await tx.query<any>(`select data from audit_log where action = 'ai.chat'`)).rows);
  assert.ok(rows.length >= 10);
  for (const r of rows) {
    const d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    assert.ok(Array.isArray(d.tools));
    assert.ok(['builtin', 'claude'].includes(d.engine));
    assert.equal(d.message, undefined);
    assert.doesNotMatch(JSON.stringify(d), /sports day|Baraka/i);
  }
});
