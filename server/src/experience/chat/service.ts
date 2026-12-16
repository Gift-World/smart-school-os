import type { TenantAuth } from '../../core/identity/context.js';
import { withSystem, type Tx } from '../../core/db/client.js';
import { HttpError, notFound } from '../../core/lib/http.js';

/** Shared chat pieces: is the database ready, who is here, and department groups. */
let ready = false;
export async function chatReady(tx: Tx): Promise<boolean> {
  return (ready ||= !!(await tx.query<{ t: string | null }>(`select to_regclass('chat_threads')::text as t`)).rows[0]?.t);
}
export async function openChat(tx: Tx) {
  if (!(await chatReady(tx))) throw new HttpError(503, 'Chat is almost ready: the school database needs update 0033.');
}

export const ONLINE_SECONDS = 70; // the app says "I am here" at least every 30 s while it is open
export const TYPING_SECONDS = 7;
export const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(String(v)).toISOString());
export const directKey = (a: string, b: string) => [a, b].sort().join(':');

export interface Member { thread_id: string; institutionId: string; userId: string; role: 'admin' | 'member'; delivered: Date | null; read: Date | null; typing: boolean; muted: boolean; joinedAt: Date; active: boolean }
export async function membersOf(tx: Tx, threadIds: string[]): Promise<Member[]> {
  if (!threadIds.length) return [];
  return (
    await tx.query<Member>(
      `select thread_id, institution_id as "institutionId", user_id as "userId", role, last_delivered_at as delivered, last_read_at as read,
         coalesce(typing_at > now() - interval '${TYPING_SECONDS} seconds', false) as typing, muted, eduos_works_at(user_id, institution_id) as active, joined_at as "joinedAt"
       from chat_members where thread_id = any($1::uuid[]) order by joined_at, user_id`,
      [threadIds],
    )
  ).rows;
}

/**
 * "I am here": called by every poll. Marks waiting messages as delivered (two ticks) and, at most
 * every 20 seconds, keeps the person shown as online.
 */
export async function here(tx: Tx, auth: TenantAuth) {
  await tx.query(
    `update chat_members me set last_delivered_at = now() from chat_threads t
     where t.id = me.thread_id and me.user_id = $1 and me.institution_id = $2 and t.last_message_at > coalesce(me.last_delivered_at, '-infinity'::timestamptz)`,
    [auth.user.id, auth.institutionId],
  );
  await tx.query(
    `insert into chat_presence (user_id) values ($1) on conflict (user_id) do update set last_seen_at = now() where chat_presence.last_seen_at < now() - interval '20 seconds'`,
    [auth.user.id],
  );
}

export async function unreadChats(tx: Tx, auth: TenantAuth): Promise<number> {
  if (!(await chatReady(tx))) return 0;
  return (
    await tx.query<{ n: number }>(
      `select count(*)::int as n from chat_messages m join chat_members me on me.thread_id = m.thread_id and me.user_id = $1 and me.institution_id = $2 and not me.muted
       where m.created_at > coalesce(me.last_read_at, me.joined_at - interval '1 second') and m.user_id is distinct from $1 and m.deleted_at is null and m.kind = 'text'`,
      [auth.user.id, auth.institutionId],
    )
  ).rows[0].n;
}

/**
 * The department's own group. Heads and assistant heads look after it; people come and go with the
 * department. Made the first time it is needed, so schools that never chat never see it.
 */
export async function departmentGroup(institutionId: string, departmentId: string, create = true): Promise<string | null> {
  return withSystem(async (tx) => {
    if (!(await chatReady(tx))) return null;
    const d = (await tx.query<{ name: string }>(`select name from departments where id = $1 and institution_id = $2`, [departmentId, institutionId])).rows[0];
    if (!d) return null;
    let id = (await tx.query<{ id: string }>(`select id from chat_threads where department_id = $1`, [departmentId])).rows[0]?.id;
    if (!id && !create) return null;
    const title = d.name.slice(0, 60);
    id ??= (
      await tx.query<{ id: string }>(
        `insert into chat_threads (kind, title, institution_id, department_id) values ('group', $1, $2, $3) on conflict (department_id) do update set title = excluded.title returning id`,
        [title, institutionId, departmentId],
      )
    ).rows[0].id;
    await tx.query(`update chat_threads set title = $2 where id = $1 and title is distinct from $2`, [id, title]);
    await tx.query(
      `insert into chat_members (thread_id, institution_id, user_id, role)
       select $1, m.institution_id, s.user_id, case when bool_or(m.role <> 'member') then 'admin' else 'member' end
       from department_members m join staff s on s.id = m.staff_id where m.department_id = $2 and s.user_id is not null and s.status <> 'exited' group by 2, 3
       on conflict (thread_id, user_id) do update set role = excluded.role where chat_members.role <> excluded.role`,
      [id, departmentId],
    );
    await tx.query(
      `delete from chat_members c where c.thread_id = $1 and not exists (
         select 1 from department_members m join staff s on s.id = m.staff_id where m.department_id = $2 and s.user_id = c.user_id and s.status <> 'exited')`,
      [id, departmentId],
    );
    return id;
  });
}

/** Departments the person is in whose group they are not in yet (new person, or no group yet). */
export async function missingDepartmentGroups(tx: Tx, auth: TenantAuth): Promise<string[]> {
  return (
    await tx.query<{ id: string }>(
      `select m.department_id as id from department_members m join staff s on s.id = m.staff_id and s.user_id = $1 and s.status <> 'exited'
       where not exists (select 1 from chat_threads t join chat_members c on c.thread_id = t.id and c.user_id = $1 where t.department_id = m.department_id)`,
      [auth.user.id],
    )
  ).rows.map((r) => r.id);
}

/** The learner of the caller's school a message names in full, if any. Used to warn before it leaves the school. */
export async function namesLearner(tx: Tx, text: string): Promise<string | null> {
  if (!/\p{L}{2,}\s+\p{L}{2,}/u.test(text)) return null;
  return (
    (
      await tx.query<{ name: string }>(
        `select first_name || ' ' || last_name as name from students where status = 'active' and position(lower(first_name || ' ' || last_name) in lower(regexp_replace($1, '\\s+', ' ', 'g'))) > 0 limit 1`,
        [text],
      )
    ).rows[0]?.name ?? null
  );
}

export const TYPES: Record<string, { mime: string; label: string }> = {
  jpg: { mime: 'image/jpeg', label: 'Photo' },
  png: { mime: 'image/png', label: 'Photo' },
  webp: { mime: 'image/webp', label: 'Photo' },
  pdf: { mime: 'application/pdf', label: 'PDF' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: 'Word' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'Excel' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', label: 'Slides' },
};
/** Trusts what the file starts with, not what it is called. */
export function checkFile(name: string, data: string): { mime: string; size: number; base64: string } {
  const base64 = data.replace(/^data:[^,]*,/, '');
  if (!/^[A-Za-z0-9+/]+=*$/.test(base64)) throw new HttpError(422, 'That file could not be read');
  const buf = Buffer.from(base64, 'base64');
  if (!buf.length) throw notFound('File');
  if (buf.length > 3_000_000) throw new HttpError(413, 'That file is too big. Send one under 3 MB.');
  const head = buf.subarray(0, 12);
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const mime =
    head[0] === 0xff && head[1] === 0xd8 ? TYPES.jpg.mime
    : head.subarray(1, 4).toString() === 'PNG' ? TYPES.png.mime
    : head.subarray(0, 4).toString() === 'RIFF' && head.subarray(8, 12).toString() === 'WEBP' ? TYPES.webp.mime
    : head.subarray(0, 5).toString() === '%PDF-' ? TYPES.pdf.mime
    : head.subarray(0, 2).toString() === 'PK' && ['docx', 'xlsx', 'pptx'].includes(ext) ? TYPES[ext].mime
    : null;
  if (!mime) throw new HttpError(422, 'Send a photo, PDF, Word, Excel or PowerPoint file');
  return { mime, size: buf.length, base64 };
}
