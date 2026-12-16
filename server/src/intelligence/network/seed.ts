import { directKey } from '../../experience/chat/service.js';
import type { DemoSeed } from '../../core/db/seed-context.js';
import type { Tx } from '../../core/db/client.js';

/**
 * Owlbrain Network 2.0 demo data.
 *
 * Runs once per sample institution (Mwangaza first, then Hekima, Imara, Kisima, Mlima and
 * Kilele). Each call opts its own school into the directory and lists its head as open to
 * contact. Cross-school content (posts, reactions, comments, events, follows, connections
 * and chat threads) is created exactly once: on the first call where every school it needs
 * already exists (in practice the last sample school), and never again (guarded by the posts
 * table being empty). Lakeview is never touched, so it stays out of the network.
 */

const SAMPLE_PROFILES: Record<string, { headline: string; about: string; highlights: string[]; openTo: string[]; share: boolean; title: string; cover?: string }> = {
  'Hekima Primary School': {
    headline: 'A CBE primary school in Nakuru where every learner reads by Grade 3',
    about: 'Public day school of 600 learners. We run a strong early literacy programme, a school feeding rota parents help organise, and a science club that keeps winning county fairs.',
    highlights: ['County science fair winners', 'Early literacy programme', 'Parent-run feeding rota'],
    openTo: ['peer_visits', 'resource_sharing', 'joint_events'],
    share: true,
    title: 'Headteacher',
    cover: 'https://images.unsplash.com/photo-1503676260728-1c00da094a0b?w=1200&q=70',
  },
  'Imara Senior School': {
    headline: 'Senior School in Eldoret offering all three CBE pathways',
    about: 'We opened Grade 10 with STEM, Social Sciences and Arts & Sports Science pathways. Athletics is in our blood, and we love hosting inter-school events.',
    highlights: ['All three CBE pathways', 'Athletics and sports science', 'Grade 10 elective timetabling'],
    openTo: ['joint_events', 'peer_visits', 'teacher_exchange'],
    share: true,
    title: 'Principal',
  },
  'Kisima Secondary School': {
    headline: 'An 8-4-4 secondary school in Meru seeing its last KCSE classes through',
    about: 'Our Form 3 and Form 4 students sit KCSE as planned while we prepare for Senior School. We share revision packs freely and run a moderation workshop for mocks every term.',
    highlights: ['KCSE revision packs', 'Mock moderation workshops', 'Agriculture project'],
    openTo: ['resource_sharing', 'peer_visits'],
    share: true,
    title: 'Principal',
  },
  'Mlima Technical and Vocational College': {
    headline: 'TVET college in Kiambu: ICT, electrical and hospitality programmes',
    about: 'CBET programmes at KNQF Levels 4 to 6. We run free digital literacy short courses for teachers in nearby schools.',
    highlights: ['Digital literacy for teachers', 'Industrial attachment partners', 'Solar installation lab'],
    openTo: ['resource_sharing', 'joint_events'],
    share: false,
    title: 'Principal',
  },
  'Kilele University': {
    headline: 'A public university in Machakos with a growing School of Computing',
    about: 'Our STEM ambassadors visit Senior Schools to talk about university pathways, and our education faculty partners with schools for teaching practice.',
    highlights: ['STEM ambassadors programme', 'Teaching practice partnerships', 'Career fairs'],
    openTo: ['joint_events', 'resource_sharing'],
    share: false,
    title: 'Vice-Chancellor',
    cover: 'https://images.unsplash.com/photo-1523050854058-8df90110c9f1?w=1200&q=70',
  },
};

async function idBy(tx: Tx, sql: string, param: string) {
  return (await tx.query<{ id: string }>(sql, [param])).rows[0]?.id ?? null;
}

export const seedNetworkSocial: DemoSeed = async (tx, ctx) => {
  // ── Per school: opt in and make the head reachable.
  const profile = SAMPLE_PROFILES[ctx.schoolName];
  if (profile) {
    await tx.query(
      `insert into network_profiles (institution_id, listed, share_benchmarks, headline, about, highlights, open_to, cover_url, updated_by)
       values ($1, true, $2, $3, $4, $5, $6, $7, $8) on conflict (institution_id) do nothing`,
      [ctx.institutionId, profile.share, profile.headline, profile.about, profile.highlights, profile.openTo, profile.cover ?? null, ctx.users.principal],
    );
    await tx.query(`insert into staff_profiles (user_id, visible_to_schools) values ($1, true) on conflict (user_id) do nothing`, [ctx.users.principal]);
  }
  if (ctx.schoolName.startsWith('Mwangaza')) {
    // Mwangaza's own directory profile comes from the core seed; here only its people.
    const charles = await idBy(tx, `select id from users where email = $1`, 'charles@eduos.test');
    await tx.query(`insert into staff_profiles (user_id, about, visible_to_schools) values ($1,'Happy to share how we run Junior School science and our weekly reading hour.',true) on conflict (user_id) do nothing`, [ctx.users.principal]);
    if (charles) await tx.query(`insert into staff_profiles (user_id, about, visible_to_schools) values ($1,'Ask me anything about running your school on Owlbrain.',true) on conflict (user_id) do nothing`, [charles]);
  }

  // ── Cross-school content, exactly once, as soon as every school involved exists.
  const already = (await tx.query(`select 1 from network_posts limit 1`)).rows.length;
  if (already) return;
  const school = async (name: string) => idBy(tx, `select id from institutions where name = $1`, name);
  const S = {
    mwangaza: await school('Mwangaza Comprehensive School'),
    elimu: await school('Elimu Bora Academy'),
    nuru: await school('Nuru Comprehensive School'),
    hekima: await school('Hekima Primary School'),
    imara: await school('Imara Senior School'),
    kisima: await school('Kisima Secondary School'),
    mlima: await school('Mlima Technical and Vocational College'),
    kilele: await school('Kilele University'),
  };
  const user = (email: string) => idBy(tx, `select id from users where email = $1`, email);
  const U = {
    grace: await user('principal@mwangaza.test'),
    charles: await user('charles@eduos.test'),
    ruth: await user('head@elimubora.test'),
    margaret: await user('principal@hekima.test'),
    joseph: await user('principal@imara.test'),
    francis: await user('principal@kisima.test'),
    elizabeth: await user('principal@mlima.test'),
    jacob: await user('principal@kilele.test'),
  };
  const listed = (await tx.query<{ n: number }>(`select count(*)::int as n from network_profiles where institution_id = any($1::uuid[]) and listed`, [[S.mwangaza, S.elimu, S.hekima, S.imara, S.kisima, S.mlima, S.kilele].filter(Boolean)])).rows[0].n;
  if (Object.values(S).some((v) => !v) || Object.values(U).some((v) => !v) || listed < 7) return; // not everyone is here yet
  const s = S as Record<keyof typeof S, string>;
  const u = U as Record<keyof typeof U, string>;
  await seedCrossSchool(tx, s, u);
};

type Ids<K extends string> = Record<K, string>;

async function seedCrossSchool(
  tx: Tx,
  S: Ids<'mwangaza' | 'elimu' | 'nuru' | 'hekima' | 'imara' | 'kisima' | 'mlima' | 'kilele'>,
  U: Ids<'grace' | 'charles' | 'ruth' | 'margaret' | 'joseph' | 'francis' | 'elizabeth' | 'jacob'>,
) {
  const ago = (days: number, hours = 0) => `${days * 24 + hours} hours`;
  const ahead = (days: number, hour: number) => `${days} days ${hour} hours`; // from today 00:00 UTC

  // Ruth (Elimu Bora) is open to contact; Elimu Bora is a peer school created by the core seed.
  await tx.query(`insert into staff_profiles (user_id, about, visible_to_schools) values ($1,'Opening Grade 9 next year. Always keen to learn from other heads.',true) on conflict (user_id) do nothing`, [U.ruth]);
  await tx.query(`insert into staff_profiles (user_id, visible_to_schools) values ($1, true) on conflict (user_id) do nothing`, [U.charles]);

  // ── Accepted connections between sample schools (never a pending request into Mwangaza).
  const connect = (from: string, to: string, purpose: string, message: string, by: string, to_by: string, days: number) =>
    tx.query(
      `insert into network_connections (from_institution_id, to_institution_id, purpose, message, status, created_by, responded_by, created_at, responded_at)
       values ($1,$2,$3,$4,'accepted',$5,$6, now() - $7::interval, now() - $8::interval)`,
      [from, to, purpose, message, by, to_by, ago(days), ago(days - 1)],
    );
  await connect(S.mwangaza, S.hekima, 'resource_sharing', 'Could we swap Grade 6 science project ideas ahead of the county fair? We have rubrics to share.', U.grace, U.margaret, 30);
  await connect(S.hekima, S.kisima, 'peer_visits', 'Our upper primary teachers would love to see how you run your agriculture project.', U.margaret, U.francis, 26);
  await connect(S.imara, S.kilele, 'joint_events', 'Would your STEM ambassadors speak to our Grade 10 learners about university pathways?', U.joseph, U.jacob, 24);
  await connect(S.mlima, S.kilele, 'resource_sharing', 'Can we share industrial attachment contacts for our ICT diploma students?', U.elizabeth, U.jacob, 21);
  await connect(S.imara, S.mwangaza, 'joint_events', 'We are planning an inter-school sports day next month. Would Mwangaza’s Junior School join?', U.joseph, U.grace, 18);

  // ── Follows
  const follows: [string, string, string][] = [
    [S.mwangaza, S.hekima, U.grace], [S.mwangaza, S.imara, U.grace], [S.mwangaza, S.kisima, U.charles],
    [S.hekima, S.mwangaza, U.margaret], [S.elimu, S.mwangaza, U.ruth], [S.elimu, S.kilele, U.ruth],
    [S.imara, S.kilele, U.joseph], [S.kisima, S.imara, U.francis], [S.mlima, S.kilele, U.elizabeth],
    [S.kilele, S.mlima, U.jacob], [S.kilele, S.imara, U.jacob], [S.hekima, S.kisima, U.margaret],
  ];
  for (const [a, b, by] of follows) await tx.query(`insert into network_follows (follower_institution_id, followed_institution_id, created_by, created_at) values ($1,$2,$3, now() - interval '20 days') on conflict do nothing`, [a, b, by]);

  // ── Posts
  type P = {
    key: string; school: string; by: string; kind: string; title?: string; body: string; tags: string[]; ago: string;
    link?: string; cover?: string; visibility?: string; event?: { starts: string; hours: number; location?: string; online?: string; capacity?: number; past?: boolean };
  };
  const posts: P[] = [
    {
      key: 'fair', school: S.hekima, by: U.margaret, kind: 'achievement', title: 'Grade 6 wins the Nakuru County science fair',
      body: 'So proud of our Grade 6 team! Their low-cost water filter made from sand, charcoal and gravel took first place at the county science and engineering fair. They now go to the regional round in January. Thank you to every parent who collected bottles for the prototypes.',
      tags: ['science-fair', 'cbe', 'grade-6'], ago: ago(3, 5), cover: 'https://images.unsplash.com/photo-1532094349884-543bc11b234d?w=1200&q=70',
    },
    {
      key: 'kcse', school: S.kisima, by: U.francis, kind: 'update', title: 'KCSE prep: five things that worked for our Form 4s',
      body: '1. A shared revision timetable that every subject teacher signs off.\n2. Past papers marked within 48 hours, so feedback lands while the paper is fresh.\n3. Small study groups mixed by strengths, not by stream.\n4. A quiet room open until 9 pm with a teacher on duty.\n5. Calling parents of students who miss two evening preps in a row.\nWhat would you add?',
      tags: ['kcse', 'revision', 'exams'], ago: ago(6, 2),
    },
    {
      key: 'pack', school: S.kisima, by: U.francis, kind: 'resource', title: 'Free KCSE revision pack: Maths, Chemistry and Biology',
      body: 'We have put together our past papers with marking schemes and teacher notes for Form 4. Free for any school to use. Please share feedback so we can improve it for next year.',
      link: 'https://www.knec.ac.ke', tags: ['kcse', 'resources', 'past-papers'], ago: ago(9, 1),
    },
    {
      key: 'pathways', school: S.mwangaza, by: U.grace, kind: 'question', title: 'How are you explaining Senior School pathways to Grade 9 parents?',
      body: 'Our Grade 9 parents have many questions about STEM, Social Sciences and Arts & Sports Science pathways and how placement works. Has anyone run a parents’ session that worked well? Slides, formats, anything helps.',
      tags: ['cbe', 'grade-9', 'pathways', 'parents'], ago: ago(4, 8),
    },
    {
      key: 'sports', school: S.imara, by: U.joseph, kind: 'event', title: 'Inter-school sports day at Imara',
      body: 'Athletics, football, volleyball and a tug of war for staff. Junior and Senior School teams welcome. Bring your learners for a day of friendly competition. Lunch is provided for teams that register.',
      tags: ['sports', 'joint-events'], ago: ago(5, 3), cover: 'https://images.unsplash.com/photo-1461896836934-ffe607ba8211?w=1200&q=70',
      event: { starts: ahead(12, 6), hours: 8, location: 'Imara Senior School grounds, Eldoret', capacity: 12 },
    },
    {
      key: 'labday', school: S.mwangaza, by: U.charles, kind: 'event', title: 'Junior School science lab open day for Grade 9 teachers',
      body: 'Come and see how we run practical science for Grades 7 to 9 with simple, affordable kits. We will share our lab timetable, safety rules and assessment rubrics. Two teachers per school, please.',
      tags: ['science', 'junior-school', 'peer-visits'], ago: ago(2, 4),
      event: { starts: ahead(9, 6), hours: 4, location: 'Mwangaza Comprehensive School, Embakasi, Nairobi', capacity: 30 },
    },
    {
      key: 'webinar', school: S.mlima, by: U.elizabeth, kind: 'event', title: 'Free webinar: digital literacy for teachers',
      body: 'A one hour online session for teachers new to digital tools: Google Forms for quick checks, safe internet use with learners, and sharing work on low data. Certificates of participation for everyone who attends.',
      tags: ['digital-literacy', 'training'], ago: ago(1, 6),
      event: { starts: ahead(5, 13), hours: 1, online: 'https://meet.google.com/eduos-demo', capacity: 100 },
    },
    {
      key: 'ambassadors', school: S.kilele, by: U.jacob, kind: 'update', title: 'Our STEM ambassadors can visit your Senior School',
      body: 'Kilele University students from Computing, Engineering and Health Sciences are available on Fridays to talk with Grade 10 to 12 learners about university pathways and careers. Message us to book a visit.',
      tags: ['stem', 'careers', 'senior-school'], ago: ago(8, 2),
    },
    {
      key: 'coders', school: S.elimu, by: U.ruth, kind: 'achievement', title: 'Grade 4 coders built their first Scratch games',
      body: 'After six weeks of coding club, every Grade 4 learner presented a game to their parents on Friday. Our favourite: a maths quiz where a goat climbs Mount Kilimanjaro with each right answer.',
      tags: ['coding', 'grade-4', 'ict'], ago: ago(10, 4),
    },
    {
      key: 'reading', school: S.mwangaza, by: U.grace, kind: 'update', title: 'Weekly reading hour: twelve weeks in',
      body: 'Every Wednesday at 2 pm the whole school stops and reads, staff included. Library borrowing has doubled and our Grade 5 teachers report better comprehension in class. Happy to share our book box rotation plan.',
      tags: ['reading', 'literacy'], ago: ago(12, 3), cover: 'https://images.unsplash.com/photo-1481627834876-b7833e8f5570?w=1200&q=70',
    },
    {
      key: 'rota', school: S.hekima, by: U.margaret, kind: 'resource', title: 'Our parent feeding rota template (connected schools)',
      body: 'A simple spreadsheet we use to plan which parents help with lunch each week, with a shopping list per menu. Shared with our connected schools first while we tidy it up.',
      link: 'https://docs.google.com/spreadsheets/d/eduos-demo-feeding-rota', tags: ['school-feeding', 'parents'], ago: ago(7, 6), visibility: 'connections',
    },
    {
      key: 'electives', school: S.imara, by: U.joseph, kind: 'question', title: 'Timetabling Grade 10 electives: how do you avoid clashes?',
      body: 'With three pathways and electives inside each, our timetable keeps producing clashes for learners who mix subjects. How are other Senior Schools handling this? Blocks? Fixed combinations?',
      tags: ['timetable', 'senior-school', 'pathways'], ago: ago(14, 2),
    },
    {
      key: 'moderation', school: S.kisima, by: U.francis, kind: 'event', title: 'Mock exams moderation workshop',
      body: 'Subject heads from nearby schools moderated each other’s mock papers and marking schemes. Thank you to everyone who came.',
      tags: ['kcse', 'moderation'], ago: ago(20, 2),
      event: { starts: `-${10 * 24 - 8} hours`, hours: 6, location: 'Kisima Secondary School, Meru', capacity: 25, past: true },
    },
    {
      key: 'welcome', school: S.kilele, by: U.jacob, kind: 'update', title: 'Teaching practice placements for 2027',
      body: 'Our Faculty of Education is matching third year students with partner schools for teaching practice next year. Schools that would like student teachers in Mathematics, Sciences or Languages can reply here.',
      tags: ['teaching-practice', 'partnerships'], ago: ago(17, 1),
    },
  ];
  const postId: Record<string, string> = {};
  for (const p of posts) {
    const ev = p.event;
    postId[p.key] = (
      await tx.query<{ id: string }>(
        `insert into network_posts (institution_id, author_user_id, kind, title, body, link_url, cover_url, tags, visibility, created_at,
           starts_at, ends_at, location, online_url, capacity)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() - $10::interval,
           case when $11::text is null then null else date_trunc('day', now()) + $11::interval end,
           case when $11::text is null then null else date_trunc('day', now()) + $11::interval + make_interval(hours => $12::int) end,
           $13, $14, $15)
         returning id`,
        [p.school, p.by, p.kind, p.title ?? null, p.body, p.link ?? null, p.cover ?? null, p.tags, p.visibility ?? 'network', p.ago,
          ev ? ev.starts : null, ev?.hours ?? 0, ev?.location ?? null, ev?.online ?? null, ev?.capacity ?? null],
      )
    ).rows[0].id;
  }

  // ── Reactions
  const people: Record<string, [string, string]> = {
    grace: [S.mwangaza, U.grace], charles: [S.mwangaza, U.charles], ruth: [S.elimu, U.ruth], margaret: [S.hekima, U.margaret],
    joseph: [S.imara, U.joseph], francis: [S.kisima, U.francis], elizabeth: [S.mlima, U.elizabeth], jacob: [S.kilele, U.jacob],
  };
  const reactions: [string, string, string][] = [
    ['fair', 'grace', 'clap'], ['fair', 'charles', 'heart'], ['fair', 'ruth', 'clap'], ['fair', 'joseph', 'clap'], ['fair', 'francis', 'heart'], ['fair', 'jacob', 'clap'],
    ['kcse', 'grace', 'idea'], ['kcse', 'margaret', 'idea'], ['kcse', 'joseph', 'clap'], ['kcse', 'ruth', 'idea'],
    ['pack', 'joseph', 'heart'], ['pack', 'charles', 'clap'], ['pack', 'jacob', 'idea'],
    ['pathways', 'ruth', 'idea'], ['pathways', 'margaret', 'heart'], ['pathways', 'joseph', 'idea'],
    ['sports', 'grace', 'clap'], ['sports', 'francis', 'clap'], ['sports', 'jacob', 'heart'],
    ['labday', 'ruth', 'heart'], ['labday', 'margaret', 'clap'],
    ['webinar', 'charles', 'idea'], ['webinar', 'grace', 'clap'],
    ['ambassadors', 'joseph', 'heart'], ['ambassadors', 'elizabeth', 'clap'],
    ['coders', 'grace', 'heart'], ['coders', 'charles', 'clap'], ['coders', 'jacob', 'idea'],
    ['reading', 'margaret', 'heart'], ['reading', 'ruth', 'clap'], ['reading', 'francis', 'idea'],
    ['rota', 'grace', 'idea'], ['electives', 'grace', 'idea'], ['electives', 'jacob', 'idea'],
  ];
  for (const [post, who, emoji] of reactions)
    await tx.query(`insert into network_reactions (post_id, institution_id, user_id, emoji, created_at) values ($1,$2,$3,$4, now() - interval '1 day')`, [postId[post], people[who][0], people[who][1], emoji]);

  // ── Comments (one level of replies)
  const comment = async (post: string, who: string, body: string, hoursAgo: number, parent?: string) =>
    (
      await tx.query<{ id: string }>(
        `insert into network_comments (post_id, parent_id, institution_id, author_user_id, body, created_at) values ($1,$2,$3,$4,$5, now() - $6::interval) returning id`,
        [postId[post], parent ?? null, people[who][0], people[who][1], body, `${hoursAgo} hours`],
      )
    ).rows[0].id;
  await comment('fair', 'grace', 'Congratulations Hekima! Would your team present the filter to our Grade 6 class on a video call?', 70);
  const f2 = await comment('fair', 'francis', 'Brilliant work. Our Form 2 chemistry class would love the design notes.', 66);
  await comment('fair', 'margaret', 'Thank you both! Francis, I will share the notes in our chat this week.', 60, f2);
  const p1 = await comment('pathways', 'ruth', 'We ran a Saturday session with three stations, one per pathway, staffed by teachers and a former learner. Parents rotated every 20 minutes. Much better than one long talk.', 96);
  await comment('pathways', 'grace', 'Love the stations idea. Did parents bring learners along?', 92, p1);
  await comment('pathways', 'ruth', 'Yes, and that made the questions far more practical.', 90, p1);
  await comment('pathways', 'joseph', 'From the Senior School side: show parents real subject combinations and what each leads to. We are happy to send a teacher to speak at your session.', 80);
  await comment('pathways', 'margaret', 'Following this thread. Our Grade 6 parents are already asking!', 50);
  await comment('kcse', 'grace', 'Point 2 is gold. Feedback within 48 hours changed our Grade 9 results too.', 130);
  await comment('kcse', 'ruth', 'I would add a short daily quiz at the start of each lesson. It keeps revision alive.', 120);
  await comment('electives', 'jacob', 'Our Faculty of Education timetable team can share how we block electives. It might translate well.', 300);
  await comment('electives', 'charles', 'In Owlbrain you can build pathway blocks first and slot electives into them. Happy to show you on a call.', 290);
  await comment('sports', 'grace', 'Mwangaza Junior School will bring two athletics teams!', 100);
  await comment('labday', 'ruth', 'We will be there with two of our science teachers. Thank you for hosting.', 30);
  await comment('ambassadors', 'joseph', 'Booking you for a Friday in January. Our Grade 10s will be thrilled.', 150);

  // ── RSVPs to upcoming events
  const rsvps: [string, string, string][] = [
    ['sports', 'grace', 'going'], ['sports', 'charles', 'interested'], ['sports', 'francis', 'going'], ['sports', 'ruth', 'going'], ['sports', 'jacob', 'interested'],
    ['labday', 'ruth', 'going'], ['labday', 'margaret', 'interested'], ['labday', 'francis', 'going'],
    ['webinar', 'grace', 'going'], ['webinar', 'margaret', 'going'], ['webinar', 'joseph', 'interested'], ['webinar', 'ruth', 'going'],
    ['moderation', 'margaret', 'going'],
  ];
  for (const [post, who, status] of rsvps)
    await tx.query(`insert into network_rsvps (post_id, institution_id, user_id, status, created_at, updated_at) values ($1,$2,$3,$4, now() - interval '20 hours', now() - interval '20 hours')`, [postId[post], people[who][0], people[who][1], status]);

  // ── Notifications (unseen) for the schools whose posts got activity
  const note = (to: string, actor: string, kind: string, text: string, hoursAgo: number, ref: { post?: string; thread?: string; user?: string } = {}) =>
    tx.query(
      `insert into network_notifications (institution_id, user_id, actor_institution_id, actor_user_id, kind, post_id, thread_id, text, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8, now() - $9::interval)`,
      [to, ref.user ?? null, people[actor][0], people[actor][1], kind, ref.post ? postId[ref.post] : null, ref.thread ?? null, text, `${hoursAgo} hours`],
    );
  await note(S.mwangaza, 'ruth', 'comment', 'Elimu Bora Academy answered “How are you explaining Senior School pathways to Grade 9 parents?”', 96, { post: 'pathways' });
  await note(S.mwangaza, 'joseph', 'comment', 'Imara Senior School answered “How are you explaining Senior School pathways to Grade 9 parents?”', 80, { post: 'pathways' });
  await note(S.mwangaza, 'ruth', 'rsvp', 'Elimu Bora Academy is going to “Junior School science lab open day for Grade 9 teachers”', 20, { post: 'labday' });
  await note(S.mwangaza, 'francis', 'rsvp', 'Kisima Secondary School is going to “Junior School science lab open day for Grade 9 teachers”', 18, { post: 'labday' });
  await note(S.mwangaza, 'margaret', 'reaction', 'Hekima Primary School reacted ❤️ to “Weekly reading hour: twelve weeks in”', 26, { post: 'reading' });
  await note(S.mwangaza, 'ruth', 'follow', 'Elimu Bora Academy started following your school', 200);
  await note(S.hekima, 'grace', 'comment', 'Mwangaza Comprehensive School commented on “Grade 6 wins the Nakuru County science fair”', 70, { post: 'fair' });
  await note(S.hekima, 'joseph', 'reaction', 'Imara Senior School reacted 👏 to “Grade 6 wins the Nakuru County science fair”', 40, { post: 'fair' });
  await note(S.imara, 'grace', 'rsvp', 'Mwangaza Comprehensive School is going to “Inter-school sports day at Imara”', 20, { post: 'sports' });
  await note(S.kisima, 'grace', 'comment', 'Mwangaza Comprehensive School commented on “KCSE prep: five things that worked for our Form 4s”', 130, { post: 'kcse' });

  // ── Conversations: people who talk are connected with each other
  const link = (from: string, to: string, status: string, note: string | null, hours: number) =>
    tx.query(
      `insert into people_connections (from_user_id, from_institution_id, to_user_id, to_institution_id, status, note, created_at, answered_at)
       values ($1,$2,$3,$4,$5,$6, now() - $7::interval, case when $5 = 'accepted' then now() - $7::interval end) on conflict do nothing`,
      [people[from][1], people[from][0], people[to][1], people[to][0], status, note, `${hours} hours`],
    );
  const thread = async (kind: 'direct' | 'group', title: string | null, creator: string, members: string[], messages: [string, string, number][], readUpTo: Record<string, number> = {}) => {
    const lastAt = Math.min(...messages.map((m) => m[2]));
    const began = Math.max(...messages.map((m) => m[2])) + 1;
    if (kind === 'direct') await link(members[0], members[1], 'accepted', null, began);
    const id = (
      await tx.query<{ id: string }>(
        `insert into chat_threads (kind, title, institution_id, created_by, direct_key, created_at, last_message_at) values ($1,$2,$3,$4,$5, now() - $6::interval, now() - $7::interval) returning id`,
        [kind, title, people[creator][0], people[creator][1], kind === 'direct' ? directKey(people[members[0]][1], people[members[1]][1]) : null, `${began} hours`, `${lastAt} hours`],
      )
    ).rows[0].id;
    for (const m of members) {
      // Everyone has read everything except the messages newer than their readUpTo (hours ago).
      const upTo = readUpTo[m] ?? lastAt - 0.01;
      await tx.query(
        `insert into chat_members (thread_id, institution_id, user_id, role, last_read_at, last_delivered_at, joined_at) values ($1,$2,$3,$4, now() - $5::interval, now() - $6::interval, now() - $7::interval)`,
        [id, people[m][0], people[m][1], kind === 'group' && m === creator ? 'admin' : 'member', `${upTo} hours`, `${Math.min(upTo, lastAt - 0.01)} hours`, `${began} hours`],
      );
    }
    for (const [who, body, hoursAgo] of messages)
      await tx.query(`insert into chat_messages (thread_id, institution_id, user_id, body, created_at, changed_at) values ($1,$2,$3,$4, now() - $5::interval, now() - $5::interval)`, [id, people[who][0], people[who][1], body, `${hoursAgo} hours`]);
    return id;
  };

  // Grace ↔ Ruth: started as a message request (the schools are not yet connected), accepted.
  await thread('direct', null, 'ruth', ['ruth', 'grace'], [
    ['ruth', 'Hello Grace, I am Ruth, head at Elimu Bora in Machakos. We are opening Grade 9 next year and I saw your science lab open day. Could we talk before then?', 50],
    ['grace', 'Karibu Ruth! Of course. What would help most?', 48],
    ['ruth', 'Mainly how you timetable practicals for three Junior School grades with one lab.', 47.5],
    ['grace', 'We split each class into two groups and run practicals on alternate weeks. I will bring our lab timetable to the open day.', 46],
    ['ruth', 'Perfect. Two of my science teachers will come along. Is parking available?', 6],
    ['ruth', 'Also, could we stay for your Wednesday reading hour? I would love to see it in action.', 5.5],
  ], { grace: 46 });

  // Charles ↔ Ruth
  await thread('direct', null, 'charles', ['charles', 'ruth'], [
    ['charles', 'Hi Ruth, welcome to Owlbrain Network. Shout if anything about the timetable or registers is unclear.', 72],
    ['ruth', 'Thank you Charles. The QR gate kiosk is already a hit with our staff.', 70],
    ['charles', 'Great to hear. Did your bursar find the M-Pesa reconciliation?', 30],
    ['ruth', 'Yes, it saved her a whole afternoon. One question: can parents see homework in the portal?', 3],
  ], { charles: 30 });

  // Heads' circle (group)
  await thread('group', 'Heads’ circle: CBE transition', 'charles', ['charles', 'grace', 'ruth', 'margaret', 'joseph', 'francis'], [
    ['charles', 'Welcome all. A small circle of heads to share what is working as we move through the CBE transition. No question is too small.', 120],
    ['margaret', 'Asante Charles. First question from Hekima: how are you all handling Grade 6 to Grade 7 transition letters for parents?', 110],
    ['grace', 'We send one letter per learner with their portfolio highlights and the Junior School they are placed in. Happy to share the template.', 108],
    ['joseph', 'From the Senior School side, our biggest need is accurate pathway interests from Grade 9 schools. A short form helps us plan.', 100],
    ['francis', 'Kisima is still on 8-4-4 for our last cohorts but we are watching closely. The pathway form idea is useful for us too.', 98],
    ['ruth', 'Thank you for having me. Grace, could you share the letter template here?', 9],
    ['grace', 'Here is the outline: learner strengths, portfolio highlights, placement, and a contact for questions. I will post the full template in the feed this week.', 4],
  ], { charles: 98, joseph: 9, margaret: 9 });

  // Francis (Kisima) has asked to connect with Grace.
  await link('francis', 'grace', 'pending', 'Could two of our Form 3 science teachers watch a Grade 9 practical at Mwangaza next month?', 2);
  await note(S.mwangaza, 'francis', 'person_request', 'Francis Mugambi Kiogora from Kisima Secondary School wants to connect with you', 2, { user: U.grace });

  // ── The sports day is a joint event: some schools are in, one is waiting for an answer.
  await tx.query(`update network_posts set joint = true, joint_name = 'Nairobi & Kiambu Schools Sports Day', school_limit = 6 where id = $1`, [postId.sports]);
  const joining: [string, string, string, number | null, string | null][] = [
    [S.mwangaza, U.grace, 'accepted', 24, 'Two athletics teams and one relay team.'],
    [S.elimu, U.ruth, 'accepted', 16, null],
    [S.kisima, U.francis, 'applied', 30, 'We can also bring two trained judges.'],
    [S.kilele, U.jacob, 'interested', null, null],
  ];
  for (const [inst, by, status, learners, words] of joining)
    await tx.query(`insert into network_event_schools (post_id, institution_id, status, learners, note, asked_by, answered_by) values ($1,$2,$3,$4,$5,$6,$7)`, [postId.sports, inst, status, learners, words, by, status === 'accepted' ? U.joseph : null]);
}
