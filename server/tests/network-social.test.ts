import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withTenant, withSystem } from '../src/core/db/client.js';

let app: App;
let grace: Client, ruth: Client, margaret: Client, joseph: Client, lake: Client;
const ids: Record<string, string> = {};

before(async () => {
  app = await setup();
  grace = await new Client(app).login('principal@mwangaza.test');
  ruth = await new Client(app).login('head@elimubora.test');
  margaret = await new Client(app).login('principal@hekima.test');
  joseph = await new Client(app).login('principal@imara.test');
  lake = await new Client(app).login('principal@lakeview.test');
  for (const [k, sql] of Object.entries({
    mwangaza: `select id from institutions where name like 'Mwangaza%'`,
    elimu: `select id from institutions where name = 'Elimu Bora Academy'`,
    hekima: `select id from institutions where name = 'Hekima Primary School'`,
    imara: `select id from institutions where name = 'Imara Senior School'`,
    lakeview: `select id from institutions where slug like 'lakeview%'`,
    grace: `select id from users where email = 'principal@mwangaza.test'`,
    ruth: `select id from users where email = 'head@elimubora.test'`,
    margaret: `select id from users where email = 'principal@hekima.test'`,
    joseph: `select id from users where email = 'principal@imara.test'`,
    lakeUser: `select id from users where email = 'principal@lakeview.test'`,
  }))
    ids[k] = (await idOf(sql))!;
});

const del = (c: Client, p: string) => c.req('DELETE', p);

test('seed: the network feels alive and Lakeview stays out', async () => {
  const feed = await grace.get('/api/network/feed?limit=20');
  assert.equal(feed.status, 200, JSON.stringify(feed.body));
  assert.equal(feed.body.listed, true);
  assert.ok(feed.body.posts.length >= 10);
  const kinds = new Set(feed.body.posts.map((p: any) => p.kind));
  for (const k of ['update', 'event', 'achievement', 'resource', 'question']) assert.ok(kinds.has(k), k);
  // Followed and connected schools rank ahead of others posted at a similar time.
  assert.ok(feed.body.posts.every((p: any) => p.school && p.author && !('email' in p.author)));
  const events = await grace.get('/api/network/events');
  assert.ok(events.body.length >= 3, 'upcoming events');
  assert.ok(events.body.every((e: any) => new Date(e.event.startsAt).getTime() > Date.now() - 6 * 3600_000));
  const dir = (await grace.get('/api/network/directory')).body.schools.map((s: any) => s.name);
  for (const n of ['Hekima', 'Imara', 'Kisima', 'Mlima', 'Kilele']) assert.ok(dir.some((d: string) => d.startsWith(n)), n);
  assert.ok(!dir.some((d: string) => d.startsWith('Lakeview')));
  const threads = (await grace.get('/api/chat/threads')).body.threads;
  assert.ok(threads.some((t: any) => t.kind === 'group' && t.crossSchool));
  assert.ok((await grace.get('/api/people/connections')).body.waiting.length >= 1);
});

test('feed visibility: connections-only posts are hidden from schools that are not connected', async () => {
  const created = await grace.post('/api/network/posts', { kind: 'update', title: 'Connected schools only', body: 'Our draft Grade 9 transition letter for connected schools.', visibility: 'connections', tags: ['#CBE', 'grade 9'] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body.tags, ['cbe', 'grade-9']);
  const id = created.body.id;
  // Hekima and Imara are connected to Mwangaza; Elimu Bora is not (its request is still pending).
  assert.equal((await margaret.get(`/api/network/posts/${id}`)).status, 200);
  assert.equal((await joseph.get(`/api/network/posts/${id}`)).status, 200);
  assert.equal((await ruth.get(`/api/network/posts/${id}`)).status, 404);
  const ruthFeed = (await ruth.get('/api/network/feed?limit=30')).body.posts;
  assert.ok(!ruthFeed.some((p: any) => p.id === id));
  // Hekima's seeded connections-only post: visible to Mwangaza (connected), not to Imara.
  const rota = (await grace.get('/api/network/feed?limit=30')).body.posts.find((p: any) => p.visibility === 'connections' && p.school.name.startsWith('Hekima'));
  assert.ok(rota);
  assert.equal((await joseph.get(`/api/network/posts/${rota.id}`)).status, 404);
  // Commenting or reacting on a hidden post is impossible too.
  assert.equal((await ruth.post(`/api/network/posts/${id}/react`, { emoji: 'clap' })).status, 404);
  assert.equal((await ruth.post(`/api/network/posts/${id}/comments`, { body: 'Hello' })).status, 404);
});

test('Lakeview (not opted in) sees nothing of the network and nobody sees it', async () => {
  const feed = await lake.get('/api/network/feed');
  assert.equal(feed.status, 200);
  assert.equal(feed.body.listed, false);
  assert.equal(feed.body.posts.length, 0);
  assert.deepEqual((await lake.get('/api/network/events')).body, []);
  assert.ok((await lake.get('/api/chat/threads')).body.threads.every((t: any) => !t.crossSchool));
  assert.equal((await lake.post('/api/network/posts', { kind: 'update', body: 'Hello network' })).status, 409);
  const anyPost = (await grace.get('/api/network/feed')).body.posts[0];
  assert.equal((await lake.get(`/api/network/posts/${anyPost.id}`)).status, 404);
  assert.equal((await lake.post(`/api/network/schools/${ids.mwangaza}/follow`)).status, 409);
  assert.equal((await lake.post('/api/chat/direct', { userId: ids.grace })).status, 409);

  // Directly in the database, under RLS, Lakeview reads zero rows from every network table.
  const seen = await withTenant({ institutionId: ids.lakeview, userId: ids.lakeUser }, async (tx) => {
    const out: Record<string, number> = {};
    for (const t of ['network_posts', 'network_comments', 'network_reactions', 'network_rsvps', 'network_people', 'network_threads', 'network_thread_members', 'network_messages', 'network_notifications', 'network_follows'])
      out[t] = (await tx.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0].n;
    return out;
  });
  assert.ok(Object.values(seen).every((n) => n === 0), JSON.stringify(seen));

  // A post that somehow exists for Lakeview is invisible to everyone else.
  await withSystem((tx) => tx.query(`insert into network_posts (institution_id, author_user_id, kind, body) values ($1,$2,'update','Lakeview secret')`, [ids.lakeview, ids.lakeUser]));
  const all = (await grace.get('/api/network/feed?limit=30')).body.posts;
  assert.ok(!all.some((p: any) => p.body === 'Lakeview secret'));
  const n = await withTenant({ institutionId: ids.mwangaza, userId: ids.grace }, async (tx) => (await tx.query<{ n: number }>(`select count(*)::int as n from network_posts where institution_id = $1`, [ids.lakeview])).rows[0].n);
  assert.equal(n, 0);
});

test('nobody can post, react or notify as another school', async () => {
  await assert.rejects(
    withTenant({ institutionId: ids.elimu, userId: ids.ruth }, (tx) => tx.query(`insert into network_posts (institution_id, author_user_id, kind, body) values ($1,$2,'update','Fake')`, [ids.mwangaza, ids.ruth])),
  );
  await assert.rejects(
    withTenant({ institutionId: ids.elimu, userId: ids.ruth }, (tx) => tx.query(`insert into network_posts (institution_id, author_user_id, kind, body) values ($1,$2,'update','Fake')`, [ids.elimu, ids.grace])),
  );
  await assert.rejects(
    withTenant({ institutionId: ids.elimu, userId: ids.ruth }, (tx) =>
      tx.query(`insert into network_notifications (institution_id, actor_institution_id, actor_user_id, kind, text) values ($1,$2,$3,'follow','x')`, [ids.hekima, ids.mwangaza, ids.grace]),
    ),
  );
});

test('cannot delete another school’s post; teachers cannot post', async () => {
  const hekimaPost = (await grace.get(`/api/network/feed?school=${ids.hekima}`)).body.posts[0];
  assert.ok(hekimaPost);
  assert.equal(hekimaPost.canDelete, false);
  assert.equal((await del(grace, `/api/network/posts/${hekimaPost.id}`)).status, 403);
  assert.equal((await grace.get(`/api/network/posts/${hekimaPost.id}`)).status, 200, 'still there');
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.post('/api/network/posts', { kind: 'update', body: 'Hi' })).status, 403);
  // Validation: events need a time and a place, resources need a link.
  assert.equal((await grace.post('/api/network/posts', { kind: 'event', title: 'Open day', body: 'Come!' })).status, 422);
  assert.equal((await grace.post('/api/network/posts', { kind: 'resource', title: 'Notes', body: 'Here' })).status, 422);
  // Own posts can be deleted.
  const mine = await grace.post('/api/network/posts', { kind: 'achievement', title: 'Reading champions', body: 'Our Grade 5 class read 400 books this term.' });
  assert.equal(mine.status, 201);
  assert.equal(mine.body.canDelete, true);
  assert.equal((await del(grace, `/api/network/posts/${mine.body.id}`)).status, 200);
  assert.equal((await grace.get(`/api/network/posts/${mine.body.id}`)).status, 404);
  const audit = await idOf(`select id from audit_log where action = 'network.post.deleted' and entity_id = $1`, [mine.body.id]);
  assert.ok(audit, 'deletion is audit-logged');
});

test('reactions and threaded comments, with notifications to the author school', async () => {
  const post = (await ruth.post('/api/network/posts', { kind: 'question', title: 'Best Grade 4 coding apps?', body: 'Which offline coding apps work well on shared tablets?' })).body;
  assert.ok(post.id);
  const r1 = await grace.post(`/api/network/posts/${post.id}/react`, { emoji: 'clap' });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.body.reactions, { clap: 1, heart: 0, idea: 0 });
  const r2 = await grace.post(`/api/network/posts/${post.id}/react`, { emoji: 'idea' });
  assert.deepEqual(r2.body.reactions, { clap: 0, heart: 0, idea: 1 }, 'one reaction per person, switchable');
  await margaret.post(`/api/network/posts/${post.id}/react`, { emoji: 'heart' });
  assert.equal((await grace.post(`/api/network/posts/${post.id}/react`, { emoji: null })).body.reactions.idea, 0);

  const c1 = await grace.post(`/api/network/posts/${post.id}/comments`, { body: 'ScratchJr works offline and is free.' });
  assert.equal(c1.status, 201);
  const reply = await ruth.post(`/api/network/posts/${post.id}/comments`, { body: 'Thank you!', parentId: c1.body.id });
  const deeper = await margaret.post(`/api/network/posts/${post.id}/comments`, { body: 'Agreed', parentId: reply.body.id });
  assert.equal(deeper.status, 201);
  const tree = (await ruth.get(`/api/network/posts/${post.id}/comments`)).body;
  assert.equal(tree.length, 1);
  assert.equal(tree[0].replies.length, 2, 'replies stay one level deep');

  // Hekima cannot remove Mwangaza's comment; Elimu Bora (the post's school) can moderate it.
  assert.equal((await del(margaret, `/api/network/comments/${c1.body.id}`)).status, 403);
  assert.equal((await del(ruth, `/api/network/comments/${deeper.body.id}`)).status, 200);

  const notes = (await ruth.get('/api/network/notifications')).body;
  assert.ok(notes.some((n: any) => n.kind === 'reaction' && n.postId === post.id));
  assert.ok(notes.some((n: any) => n.kind === 'comment' && n.postId === post.id));

  // Reports land in the author school's moderation queue.
  assert.equal((await margaret.post(`/api/network/posts/${post.id}/report`, { reason: 'spam' })).status, 201);
  const queue = (await ruth.get('/api/network/reports')).body;
  const rep = queue.find((r: any) => r.postId === post.id);
  assert.ok(rep && rep.status === 'open');
  assert.equal((await grace.get('/api/network/reports')).body.some((r: any) => r.postId === post.id), false);
  assert.equal((await ruth.post(`/api/network/reports/${rep.id}/resolve`, { action: 'dismiss' })).status, 200);
});

test('events: RSVP, capacity, host-only attendee list and calendar download', async () => {
  const startsAt = new Date(Date.now() + 7 * 86400_000).toISOString();
  const ev = await margaret.post('/api/network/posts', { kind: 'event', title: 'Reading circle for heads', body: 'A small circle.', event: { startsAt, location: 'Hekima library', capacity: 1 } });
  assert.equal(ev.status, 201, JSON.stringify(ev.body));
  const r = await grace.post(`/api/network/events/${ev.body.id}/rsvp`, { status: 'going' });
  assert.equal(r.status, 200);
  assert.equal(r.body.going, 1);
  assert.equal((await ruth.post(`/api/network/events/${ev.body.id}/rsvp`, { status: 'going' })).status, 409, 'full');
  assert.equal((await ruth.post(`/api/network/events/${ev.body.id}/rsvp`, { status: 'interested' })).body.interested, 1);
  const attendees = await margaret.get(`/api/network/events/${ev.body.id}/attendees`);
  assert.equal(attendees.status, 200);
  assert.equal(attendees.body.length, 2);
  assert.ok(attendees.body.some((a: any) => a.school.name.startsWith('Mwangaza') && a.status === 'going'));
  assert.equal((await grace.get(`/api/network/events/${ev.body.id}/attendees`)).status, 403);
  // Ruth sees counts but only her own RSVP row.
  const seen = await withTenant({ institutionId: ids.elimu, userId: ids.ruth }, async (tx) => (await tx.query<{ n: number }>(`select count(*)::int as n from network_rsvps where post_id = $1`, [ev.body.id])).rows[0].n);
  assert.equal(seen, 1);
  const ev2 = (await ruth.get(`/api/network/posts/${ev.body.id}`)).body.event;
  assert.deepEqual([ev2.going, ev2.interested, ev2.myRsvp], [1, 1, 'interested']);
  const ics = await app.request(`/api/network/events/${ev.body.id}/ics`, { headers: { cookie: grace.cookie } });
  assert.equal(ics.status, 200);
  assert.match(ics.headers.get('content-type') ?? '', /text\/calendar/);
  const text = await ics.text();
  assert.match(text, /BEGIN:VEVENT/);
  assert.match(text, /SUMMARY:Reading circle for heads/);
  assert.ok((await margaret.get('/api/network/notifications')).body.some((n: any) => n.kind === 'rsvp'));
});

test('unread counts: messages and notifications, cleared when read', async () => {
  const u = await grace.get('/api/network/unread');
  assert.equal(u.status, 200);
  assert.ok(u.body.messages >= 1, JSON.stringify(u.body));
  assert.ok(u.body.notifications >= 1);
  assert.equal((await grace.post('/api/network/notifications/read')).status, 200);
  assert.equal((await grace.get('/api/network/unread')).body.notifications, 0);
  const list = (await grace.get('/api/network/notifications')).body;
  assert.ok(list.length > 0 && list.every((n: any) => !n.unread));
  // Teachers have no network access at all.
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.get('/api/network/unread')).status, 403);
});

test('follow and school profiles', async () => {
  assert.equal((await ruth.post(`/api/network/schools/${ids.hekima}/follow`)).status, 200);
  const prof = (await ruth.get(`/api/network/schools/${ids.hekima}`)).body;
  assert.equal(prof.following, true);
  assert.ok(prof.followers >= 1);
  assert.ok(prof.people.some((p: any) => p.name.startsWith('Margaret')));
  assert.ok(prof.posts.length > 0);
  assert.ok(!('email' in prof) && !('phone' in prof));
  assert.equal((await del(ruth, `/api/network/schools/${ids.hekima}/follow`)).status, 200);
  assert.equal((await ruth.get(`/api/network/schools/${ids.hekima}`)).body.following, false);
  assert.equal((await ruth.get(`/api/network/schools/${ids.lakeview}`)).status, 404);
  assert.ok((await margaret.get('/api/network/notifications')).body.some((n: any) => n.kind === 'follow'));
});
