import type { DemoSeed } from '../../core/db/seed-context.js';
import { directKey } from './service.js';

/** Demo chats inside Mwangaza: a one-to-one, a group anyone can ask to join, and a notices channel. */
export const seedChat: DemoSeed = async (tx, ctx) => {
  if (!ctx.schoolName.startsWith('Mwangaza')) return;
  const id = async (like: string) => (await tx.query<{ id: string }>(`select user_id as id from staff where institution_id = $1 and full_name like $2 and user_id is not null limit 1`, [ctx.institutionId, like])).rows[0]?.id;
  const grace = ctx.users.principal;
  const mary = ctx.users.teacher;
  const [caroline, rose] = [await id('Caroline%'), await id('Rose%')];
  if (!grace || !mary || !caroline || !rose) return;
  const all = (await tx.query<{ id: string }>(`select distinct user_id as id from staff where institution_id = $1 and user_id is not null and status <> 'exited'`, [ctx.institutionId])).rows.map((r) => r.id);

  const thread = async (kind: string, title: string | null, about: string | null, by: string, members: string[], ask: boolean, messages: [string, string, number][], unreadFor: Record<string, number> = {}) => {
    const last = Math.min(...messages.map((m) => m[2]));
    const tid = (
      await tx.query<{ id: string }>(
        `insert into chat_threads (kind, title, about, institution_id, created_by, direct_key, open_to_ask, created_at, last_message_at) values ($1,$2,$3,$4,$5,$6,$7, now() - interval '20 days', now() - $8::interval) returning id`,
        [kind, title, about, ctx.institutionId, by, kind === 'direct' ? directKey(members[0], members[1]) : null, ask, `${last} minutes`],
      )
    ).rows[0].id;
    for (const u of members)
      await tx.query(
        `insert into chat_members (thread_id, institution_id, user_id, role, joined_at, last_read_at, last_delivered_at) values ($1,$2,$3,$4, now() - interval '20 days', now() - $5::interval, now() - $5::interval)`,
        [tid, ctx.institutionId, u, kind !== 'direct' && u === by ? 'admin' : 'member', `${unreadFor[u] ?? Math.max(0, last - 0.5)} minutes`],
      );
    const ids: string[] = [];
    for (const [who, text, ago] of messages)
      ids.push((await tx.query<{ id: string }>(`insert into chat_messages (thread_id, institution_id, user_id, body, created_at, changed_at) values ($1,$2,$3,$4, now() - $5::interval, now() - $5::interval) returning id`, [tid, ctx.institutionId, who, text, `${ago} minutes`])).rows[0].id);
    return { tid, ids };
  };
  const react = (tid: string, message: string, who: string, emoji: string) => tx.query(`insert into chat_reactions (message_id, thread_id, user_id, emoji) values ($1,$2,$3,$4) on conflict do nothing`, [message, tid, who, emoji]);

  const one = await thread('direct', null, null, grace, [grace, mary], false, [
    [grace, 'Good morning Mary. How is the reading hour going?', 1500],
    [mary, 'Morning Madam. Very well, the Grade 7 group finished three storybooks this month.', 1490],
    [grace, 'That is wonderful. Please share two of their book reviews at assembly.', 1485],
    [mary, 'I will choose them today and send you the names.', 95],
  ]);
  await react(one.tid, one.ids[1], grace, '👏');
  await thread('group', 'Exam committee', 'Planning end of term exams', caroline, [caroline, grace, mary, rose], true, [
    [caroline, 'Papers are due on Friday. Please send yours through Exam papers so I can check the marking schemes.', 400],
    [rose, 'Creative Arts is ready. I will send it this evening.', 390],
    [mary, 'English paper 2 needs one more day. Is Saturday morning all right?', 60],
    [caroline, 'Saturday is fine.', 42],
  ], { [mary]: 59 });
  await thread('channel', 'Staff notices', 'Short notices from the office. Only leaders write here.', grace, all, false, [
    [grace, 'Staff meeting on Thursday at 3:30 pm in the library. It will take 40 minutes.', 2900],
    [grace, 'Closing day: please have all report comments in by Wednesday noon.', 180],
  ], { [mary]: 200 });
  await thread('group', 'Games and sports', 'Fixtures, kit and transport', rose, [rose, caroline], true, [[rose, 'The bus is booked for the sports day at Imara.', 800]]);
};
