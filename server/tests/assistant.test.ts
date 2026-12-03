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
  assert.deepEqual(open.body.navigate, { path: '/app/timetable', label: 'Timetable' });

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
