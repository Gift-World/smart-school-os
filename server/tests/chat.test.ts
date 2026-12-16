import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem, withTenant } from '../src/core/db/client.js';

let app: App;
let grace: Client, mary: Client, caroline: Client, rose: Client, joseph: Client, ruth: Client, margaret: Client, parent: Client, driver: Client;
const u: Record<string, string> = {};
let MW: string;
const login = (e: string) => new Client(app).login(e);
before(async () => {
  app = await setup();
  const who = { grace: 'principal@mwangaza.test', mary: 'teacher@mwangaza.test', caroline: 'caroline.rotich@mwangaza.test', rose: 'rose.onyango@mwangaza.test', joseph: 'principal@imara.test', ruth: 'head@elimubora.test', margaret: 'principal@hekima.test', parent: 'parent@mwangaza.test', driver: 'driver@mwangaza.test' };
  for (const [k, e] of Object.entries(who)) u[k] = (await idOf(`select id from users where email = $1`, [e]))!;
  [grace, mary, caroline, rose, joseph, ruth, margaret, parent, driver] = await Promise.all(Object.values(who).map(login));
  MW = (await idOf(`select id from institutions where name like 'Mwangaza%'`))!;
});
const threads = async (c: Client) => (await c.get('/api/chat/threads')).body.threads as any[];
const open = async (c: Client, id: string, q = '') => (await c.get(`/api/chat/threads/${id}${q}`)).body;
const direct = async (a: Client, b: string) => (await a.post('/api/chat/direct', { userId: b })).body.id as string;

test('one tick, two ticks, two green ticks', async () => {
  const id = await direct(rose, u.mary);
  assert.equal(await direct(mary, u.rose), id, 'there is only ever one chat between two people');
  const sent = await rose.post(`/api/chat/threads/${id}/messages`, { body: 'Are you free after lunch?' });
  assert.equal(sent.status, 201);
  const at = sent.body.createdAt;
  const ticks = async () => (await open(rose, id)).thread.ticks;
  let t = await ticks();
  assert.equal(!!t.delivered && t.delivered >= at, false, 'saved only: one tick');
  // Mary's app asks "anything new?" without opening the chat.
  const badge = (await mary.get('/api/chat/unread')).body.unread;
  t = await ticks();
  assert.ok(t.delivered >= at, 'reached her phone: two ticks');
  assert.equal(!!t.read && t.read >= at, false);
  const peek = await open(mary, id, '?peek=1');
  assert.equal(peek.messages.at(-1).body, 'Are you free after lunch?');
  assert.equal(!!(await ticks()).read, false, 'a hidden window does not count as reading');
  await open(mary, id);
  t = await ticks();
  assert.ok(t.read >= at, 'opened: green');
  assert.equal((await mary.get('/api/chat/unread')).body.unread, badge - 1);
});

test('online, typing, last seen', async () => {
  const id = await direct(rose, u.mary);
  await mary.post(`/api/chat/threads/${id}/typing`);
  await mary.get('/api/chat/unread');
  const s = (await open(rose, id)).thread;
  assert.deepEqual(s.typing, ['Mary']);
  assert.equal(s.online, true);
  assert.ok(s.subtitle.includes('teacher'), s.subtitle);
  await mary.post(`/api/chat/threads/${id}/messages`, { body: 'Yes, see you there' });
  assert.deepEqual((await open(rose, id)).thread.typing, [], 'sending ends typing');
  await withSystem((tx) => tx.query(`update chat_presence set last_seen_at = now() - interval '2 hours' where user_id = $1`, [u.mary]));
  const later = (await open(rose, id)).thread;
  assert.equal(later.online, false);
  assert.ok(later.lastSeen);
});

test('replies, reactions, edits, deletes and files arrive through "what changed since"', async () => {
  const id = await direct(rose, u.mary);
  const first = await open(mary, id);
  const target = first.messages.find((m: any) => m.body === 'Are you free after lunch?');
  await withSystem((tx) => tx.query(`select pg_sleep(0.01)`));
  const cursor = new Date(Date.now()).toISOString();
  const mid = crypto.randomUUID();
  assert.equal((await mary.post(`/api/chat/threads/${id}/messages`, { id: mid, body: 'About this', replyTo: target.id })).status, 201);
  assert.equal((await mary.post(`/api/chat/threads/${id}/messages`, { id: mid, body: 'About this', replyTo: target.id })).body.id, mid, 'sending twice does not double it');
  assert.equal((await mary.post(`/api/chat/messages/${target.id}/react`, { emoji: '👍' })).status, 200);
  assert.equal((await mary.post(`/api/chat/messages/${target.id}/react`, { emoji: '💣' })).status, 422);
  let news = (await open(rose, id, `?after=${encodeURIComponent(cursor)}`)).messages;
  assert.equal(news.filter((m: any) => m.id === mid).length, 1);
  assert.equal(news.find((m: any) => m.id === mid).reply.body, 'Are you free after lunch?');
  assert.deepEqual(news.find((m: any) => m.id === target.id).reactions, [{ emoji: '👍', by: 'Mary Wanjiru Kamau', mine: false }].map((r) => ({ ...r, by: news.find((m: any) => m.id === mid).by })));
  assert.equal((await rose.patch(`/api/chat/messages/${mid}`, { body: 'not mine' })).status, 409);
  assert.equal((await mary.patch(`/api/chat/messages/${mid}`, { body: 'About lunch' })).status, 200);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const pic = await mary.post(`/api/chat/threads/${id}/messages`, { file: { name: 'board.png', data: `data:image/png;base64,${png}` } });
  assert.equal(pic.status, 201, JSON.stringify(pic.body));
  assert.equal((await mary.post(`/api/chat/threads/${id}/messages`, { file: { name: 'virus.pdf', data: Buffer.from('MZ hello').toString('base64') } })).status, 422, 'a file is judged by what is inside it');
  news = (await open(rose, id)).messages;
  const file = news.at(-1).file;
  assert.equal(file.mime, 'image/png');
  assert.equal((await rose.get(file.url)).status, 200);
  assert.equal((await caroline.get(file.url)).status, 404, 'only people in the chat open its files');
  assert.equal((await rose.del(`/api/chat/messages/${pic.body.id}`)).status, 403);
  assert.equal((await mary.del(`/api/chat/messages/${pic.body.id}`)).status, 200);
  assert.equal((await open(rose, id)).messages.at(-1).deleted, true);
  assert.equal((await rose.get(file.url)).status, 404);
  assert.ok((await rose.get('/api/chat/search?q=lunch')).body.length >= 2);
  assert.equal((await caroline.get('/api/chat/search?q=About lunch')).body.length, 0);
});

test('nobody outside a chat can read it, join it or write in it', async () => {
  const id = await direct(rose, u.mary);
  assert.equal((await caroline.get(`/api/chat/threads/${id}`)).status, 404);
  assert.equal((await grace.get(`/api/chat/threads/${id}`)).status, 404, 'not even the principal');
  assert.equal((await caroline.post(`/api/chat/threads/${id}/messages`, { body: 'Hi' })).status, 404);
  const as = { institutionId: MW, userId: u.caroline };
  assert.equal((await withTenant(as, async (tx) => (await tx.query(`select 1 from chat_messages where thread_id = $1`, [id])).rows.length)), 0);
  await assert.rejects(withTenant(as, (tx) => tx.query(`insert into chat_members (thread_id, institution_id, user_id) values ($1,$2,$3)`, [id, MW, u.caroline])));
  // Nor can someone mark another person's messages as read.
  await assert.rejects(withTenant({ institutionId: MW, userId: u.grace }, async (tx) => {
    const g = (await tx.query<{ id: string }>(`select t.id from chat_threads t where t.title = 'Staff notices'`)).rows[0].id;
    await tx.query(`update chat_members set last_read_at = now() where thread_id = $1 and user_id = $2`, [g, u.mary]);
  }));
  assert.equal((await parent.get('/api/chat/threads')).status, 403);
  assert.equal((await driver.get('/api/chat/threads')).status, 200, 'all staff can chat');
});

test('groups: admins add people, others ask to join', async () => {
  const g = await caroline.post('/api/chat/groups', { kind: 'group', title: 'Science fair', userIds: [u.rose], openToAsk: true });
  assert.equal(g.status, 201);
  const id = g.body.id;
  assert.equal((await rose.post(`/api/chat/threads/${id}/members`, { userIds: [u.mary] })).status, 403, 'only an admin adds people');
  assert.ok((await mary.get('/api/chat/discover')).body.some((d: any) => d.id === id && d.people === 2 && !d.asked));
  assert.equal((await mary.get(`/api/chat/threads/${id}`)).status, 404);
  assert.equal((await mary.post(`/api/chat/threads/${id}/ask`)).status, 200);
  assert.equal((await threads(caroline)).find((t) => t.id === id).asking, 1);
  assert.deepEqual((await open(caroline, id)).asking.map((a: any) => a.userId), [u.mary]);
  assert.equal((await caroline.post(`/api/chat/threads/${id}/members`, { userIds: [u.mary] })).body.added, 1);
  const view = await open(mary, id);
  assert.equal(view.members.length, 3);
  assert.ok(view.messages.at(-1).kind === 'note' && /added Mary/.test(view.messages.at(-1).body));
  assert.equal((await rose.patch(`/api/chat/threads/${id}`, { title: 'Mine now' })).status, 403);
  assert.equal((await rose.del(`/api/chat/threads/${id}/members/${u.mary}`)).status, 403);
  // The last admin leaves: someone else looks after the group.
  assert.equal((await caroline.del(`/api/chat/threads/${id}/members/${u.caroline}`)).status, 200);
  assert.equal((await open(rose, id)).thread.role, 'admin');
  assert.equal((await rose.del(`/api/chat/threads/${id}/members/${u.mary}`)).status, 200);
  assert.equal((await mary.get(`/api/chat/threads/${id}`)).status, 404);
  // A closed group is not listed.
  const closed = (await caroline.post('/api/chat/groups', { kind: 'group', title: 'Surprise party', userIds: [u.rose] })).body.id;
  assert.equal((await mary.get('/api/chat/discover')).body.some((d: any) => d.id === closed), false);
  assert.equal((await mary.post(`/api/chat/threads/${closed}/ask`)).status, 404);
});

test('channels: only admins write', async () => {
  const id = (await threads(mary)).find((t) => t.title === 'Staff notices').id;
  const v = await open(mary, id);
  assert.equal(v.thread.canWrite, false);
  assert.equal((await mary.post(`/api/chat/threads/${id}/messages`, { body: 'Hi all' })).status, 409);
  assert.equal((await mary.post(`/api/chat/messages/${v.messages.at(-1).id}/react`, { emoji: '✅' })).status, 200, 'people can still react');
  assert.equal((await grace.post(`/api/chat/threads/${id}/messages`, { body: 'Reminder: meeting at 3:30.' })).status, 201);
});

test('each department has its own group that follows who is in it', async () => {
  const deps = (await caroline.get('/api/departments')).body.departments;
  const sci = deps.find((d: any) => d.name === 'Sciences');
  const t = (await threads(caroline)).find((x) => x.departmentId === sci.id);
  assert.ok(t, 'it is simply there');
  assert.equal((await caroline.get(`/api/chat/department/${sci.id}`)).body.id, t.id);
  assert.equal((await open(caroline, t.id)).thread.role, 'admin', 'the head looks after it');
  assert.equal((await rose.get(`/api/chat/department/${sci.id}`)).status, 404);
  assert.equal((await caroline.del(`/api/chat/threads/${t.id}/members/${u.caroline}`)).status, 422);
  const people = (await grace.get('/api/departments/setup/people')).body.staff;
  const now = (await grace.get(`/api/departments/${sci.id}`)).body.people.map((p: any) => ({ staffId: p.staffId, role: p.role }));
  const roseStaff = people.find((p: any) => p.name.startsWith('Rose')).id;
  assert.equal((await grace.patch(`/api/departments/${sci.id}`, { members: [...now, { staffId: roseStaff, role: 'member' }] })).status, 200);
  assert.equal((await rose.get(`/api/chat/threads/${t.id}`)).status, 200);
  assert.equal((await grace.patch(`/api/departments/${sci.id}`, { members: now })).status, 200);
  assert.equal((await rose.get(`/api/chat/threads/${t.id}`)).status, 404);
});

test('other schools: connect first; a child’s name asks before it leaves the school', async () => {
  assert.equal((await joseph.post('/api/chat/direct', { userId: u.mary })).status, 409);
  await joseph.post(`/api/people/${u.mary}/connect`, {});
  const req = (await mary.get('/api/people/connections')).body.waiting.find((w: any) => w.person.userId === u.joseph);
  assert.equal((await joseph.post('/api/chat/direct', { userId: u.mary })).status, 409, 'asking is not enough');
  await mary.post(`/api/people/connections/${req.id}/answer`, { answer: 'accept' });
  const id = await direct(joseph, u.mary);
  assert.ok(id);
  assert.equal((await joseph.post(`/api/chat/threads/${id}/messages`, { body: 'Hello Mary' })).status, 201);
  const t = (await threads(mary)).find((x) => x.id === id);
  assert.equal(t.crossSchool, true);
  assert.match(t.subtitle, /Imara/);
  const child = (await withSystem(async (tx) => (await tx.query<{ n: string }>(`select first_name || ' ' || last_name as n from students where institution_id = $1 and status = 'active' limit 1`, [MW])).rows[0].n));
  const warn = await mary.post(`/api/chat/threads/${id}/messages`, { body: `I am worried about ${child.toLowerCase()} this term` });
  assert.equal(warn.status, 428);
  assert.equal((await mary.post(`/api/chat/threads/${id}/messages`, { body: `${child} won the race`, sure: true })).status, 201);
  // Groups across schools: only people you are connected with.
  assert.equal((await mary.post('/api/chat/groups', { kind: 'group', title: 'Reading friends', userIds: [u.joseph, u.ruth] })).status, 422);
  assert.equal((await mary.post('/api/chat/groups', { kind: 'group', title: 'Reading friends', userIds: [u.joseph, u.rose] })).status, 201);
  // Blocking closes the chat at once.
  await mary.post(`/api/people/connections/${req.id}/answer`, { answer: 'block' });
  assert.equal((await joseph.post(`/api/chat/threads/${id}/messages`, { body: 'Hello?' })).status, 409);
  assert.equal((await open(joseph, id)).thread.canWrite, false);
});

test('reports: leaders of the reporter’s school see the message and a little before it, nothing more', async () => {
  const id = await direct(rose, u.caroline);
  for (let i = 1; i <= 14; i++) await rose.post(`/api/chat/threads/${id}/messages`, { body: `message ${i}` });
  const bad = (await rose.post(`/api/chat/threads/${id}/messages`, { body: 'something unkind' })).body.id;
  await rose.post(`/api/chat/threads/${id}/messages`, { body: 'after' });
  assert.equal((await rose.post(`/api/chat/messages/${bad}/report`, { reason: 'rude' })).status, 404, 'you cannot report yourself');
  assert.equal((await caroline.post(`/api/chat/messages/${bad}/report`, { reason: 'rude', details: 'Please help' })).status, 201);
  assert.equal((await mary.get('/api/chat/reports')).status, 403);
  const [r] = (await grace.get('/api/chat/reports')).body;
  assert.equal(r.copy.length, 11);
  assert.equal(r.copy.at(-1).reported, true);
  assert.equal(r.copy.some((m: any) => m.body === 'after' || m.body === 'message 1'), false);
  assert.equal((await margaret.get('/api/chat/reports')).body.length, 0, 'other schools do not see it');
  assert.equal((await grace.post(`/api/chat/reports/${r.id}`, { action: 'remove' })).status, 200);
  assert.equal((await open(caroline, id)).messages.find((m: any) => m.id === bad).deleted, true);
});

test('joint events: interested, ask, accept, and a limit on schools', async () => {
  const soon = new Date(Date.now() + 20 * 86400_000).toISOString();
  const made = await grace.post('/api/network/posts', {
    kind: 'event', title: 'Music festival', body: 'Choirs welcome.', event: { startsAt: soon, location: 'Mwangaza hall', joint: { name: 'Mwangaza and Friends Music Day', schoolLimit: 2, applyBy: null } },
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id;
  assert.equal(made.body.event.joint.name, 'Mwangaza and Friends Music Day');
  assert.equal((await grace.post(`/api/network/events/${id}/join`, { status: 'applied' })).status, 422);
  assert.equal((await ruth.post(`/api/network/events/${id}/join`, { status: 'interested' })).body.interested, 1);
  assert.equal((await joseph.post(`/api/network/events/${id}/join`, { status: 'applied', learners: 20, note: 'One choir' })).body.mine, 'applied');
  const mine = (await grace.get(`/api/network/posts/${id}`)).body.event.joint;
  assert.deepEqual([mine.interested, mine.waiting, mine.joined.length], [2, 1, 0]);
  assert.equal((await margaret.get(`/api/network/posts/${id}`)).body.event.joint.waiting, 0, 'who is waiting is for the host');
  assert.equal((await ruth.get(`/api/network/events/${id}/schools`)).status, 403);
  const list = (await grace.get(`/api/network/events/${id}/schools`)).body;
  assert.equal(list[0].note, 'One choir');
  const imara = list[0].school.id;
  assert.equal((await joseph.post(`/api/network/events/${id}/schools/${imara}`, { accept: true })).status, 403);
  assert.equal((await grace.post(`/api/network/events/${id}/schools/${imara}`, { accept: true })).status, 200);
  const after = (await margaret.get(`/api/network/posts/${id}`)).body.event.joint;
  assert.equal(after.joined[0].name, 'Imara Senior School');
  assert.equal(after.joined[0].learners, null, 'numbers are for the host');
  assert.equal(after.full, true);
  await ruth.post(`/api/network/events/${id}/join`, { status: 'applied', learners: 5 });
  const elimu = (await grace.get(`/api/network/events/${id}/schools`)).body.find((s: any) => s.status === 'applied').school.id;
  assert.equal((await grace.post(`/api/network/events/${id}/schools/${elimu}`, { accept: true })).status, 409, 'full');
  assert.ok((await joseph.get('/api/network/notifications')).body.some((n: any) => n.kind === 'event_answer'));
  // A school cannot accept itself by going around the app.
  await assert.rejects(withTenant({ institutionId: elimu, userId: u.ruth }, (tx) => tx.query(`update network_event_schools set status = 'accepted' where post_id = $1 and institution_id = $2`, [id, elimu])));
});
