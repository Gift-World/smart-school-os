import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, type Env } from '../identity/context.js';
import { body, HttpError, zUuid, isUniqueViolation } from '../lib/http.js';
import type { Tx } from '../db/client.js';
import { PERMISSIONS, ROLE_TEMPLATES, type Permission } from './permissions.js';

export const roleRoutes = new Hono<Env>();

const DASHBOARDS = {
  principal: 'Command center (principal)',
  staff: 'Staff workspace',
  teacher: 'Teacher workspace',
  parent: 'Parent portal',
  student: 'Learner portal',
} as const;
type DashboardKey = keyof typeof DASHBOARDS;

/** Plain-language areas for the permission matrix. Unlisted keys fall into "Other". */
const AREAS: { key: string; label: string; description: string; match: (p: string) => boolean }[] = [
  { key: 'people', label: 'People', description: 'Learners, guardians, staff, classes and leave', match: (p) => /^(students|staff|classes|leave)\./.test(p) || p === 'users.invite' },
  { key: 'attendance', label: 'Attendance', description: 'Registers, gate kiosk and staff clock-in', match: (p) => p.startsWith('attendance.') },
  { key: 'academics', label: 'Academics', description: 'Structure, assessments, report cards and timetable', match: (p) => /^(academics|assessments|reports|timetable)\./.test(p) },
  { key: 'finance', label: 'Finance', description: 'Fees, invoices, payments and expenses', match: (p) => p.startsWith('finance.') },
  { key: 'communication', label: 'Communication', description: 'Announcements, SMS and the message outbox', match: (p) => /^(announcements|messages)\./.test(p) },
  { key: 'insights', label: 'Insights and network', description: 'Operational insights and the Owlbrain Network', match: (p) => /^(insights|network)\./.test(p) },
  { key: 'administration', label: 'Administration', description: 'School profile, roles, audit log, plan and billing', match: (p) => ['institution.manage', 'roles.manage', 'audit.view', 'subscription.view', 'billing.manage'].includes(p) },
  { key: 'family', label: 'Family and learner access', description: 'What parents and learners see about themselves', match: (p) => p === 'children.view' || p === 'self.view' },
];

export function permissionAreas() {
  const keys = Object.keys(PERMISSIONS) as Permission[];
  const used = new Set<string>();
  const areas = AREAS.map((a) => {
    const perms = keys.filter((k) => !used.has(k) && a.match(k));
    perms.forEach((k) => used.add(k));
    return { key: a.key, label: a.label, description: a.description, permissions: perms.map((k) => ({ key: k, description: PERMISSIONS[k] })) };
  });
  const rest = keys.filter((k) => !used.has(k));
  if (rest.length) areas.push({ key: 'other', label: 'Other', description: 'Other permissions', permissions: rest.map((k) => ({ key: k, description: PERMISSIONS[k] })) });
  return areas.filter((a) => a.permissions.length);
}

const zPermissions = z
  .array(z.string())
  .max(200)
  .transform((a) => [...new Set(a)])
  .refine((a) => a.every((p) => p in PERMISSIONS), { message: 'Unknown permission' });
const zDashboard = z.enum(Object.keys(DASHBOARDS) as [DashboardKey, ...DashboardKey[]]);

/**
 * The school must always keep at least one active member able to manage roles.
 * Call after a change, inside the same transaction, so a violating change rolls back.
 */
async function assertNotLockedOut(tx: Tx) {
  const n = (
    await tx.query<{ n: number }>(`select count(*)::int as n from memberships m join roles r on r.id = m.role_id where m.status = 'active' and 'roles.manage' = any(r.permissions)`)
  ).rows[0].n;
  if (n === 0) throw new HttpError(422, 'This would leave nobody able to manage roles. Keep "Create and edit roles" on at least one role that has members.');
}

async function loadRole(tx: Tx, id: string) {
  const r = (await tx.query<any>(`select id, key, name, dashboard, permissions, is_system from roles where id = $1`, [id])).rows[0];
  if (!r) throw new HttpError(404, 'Role not found');
  return r as { id: string; key: string; name: string; dashboard: string; permissions: string[]; is_system: boolean };
}

roleRoutes.get('/roles', async (c) => {
  const auth = requirePerm(c, 'roles.manage');
  const roles = await tenant(auth, async (tx) =>
    (
      await tx.query<any>(
        `select r.id, r.key, r.name, r.dashboard, r.permissions, r.is_system as "isSystem",
           (select count(*) from memberships m where m.role_id = r.id and m.status = 'active')::int as "memberCount",
           (select count(*) from invitations i where i.role_id = r.id and i.accepted_at is null and i.expires_at > now())::int as "pendingInvites"
         from roles r order by r.is_system desc, array_position(array['owner','principal','deputy','teacher','finance','hr','registrar','parent','student'], r.key), r.name`,
      )
    ).rows,
  );
  return c.json({
    roles: roles.map((r) => ({ ...r, locked: r.key === 'owner' && r.isSystem, dashboardName: DASHBOARDS[r.dashboard as DashboardKey] ?? r.dashboard })),
    areas: permissionAreas(),
    dashboards: Object.entries(DASHBOARDS).map(([key, name]) => ({ key, name })),
    templates: ROLE_TEMPLATES.map((t) => ({ key: t.key, name: t.name, dashboard: t.dashboard, permissions: t.permissions })),
  });
});

roleRoutes.post('/roles', async (c) => {
  const auth = requirePerm(c, 'roles.manage');
  const input = await body(
    c,
    z.object({
      name: z.string().trim().min(3, 'Give the role a name').max(60),
      dashboard: zDashboard.optional(),
      fromTemplate: z.string().max(40).optional(),
      fromRoleId: zUuid.optional(),
      permissions: zPermissions.optional(),
    }),
  );
  try {
    const role = await tenant(auth, async (tx) => {
      let perms: string[] = [];
      let dashboard: string = 'staff';
      if (input.fromRoleId) {
        const src = await loadRole(tx, input.fromRoleId);
        perms = src.permissions;
        dashboard = src.dashboard;
      } else if (input.fromTemplate) {
        const t = ROLE_TEMPLATES.find((x) => x.key === input.fromTemplate);
        if (!t) throw new HttpError(422, 'Choose a template', { fromTemplate: ['Unknown template'] });
        perms = t.permissions;
        dashboard = t.dashboard;
      }
      if (input.permissions) perms = input.permissions;
      if (input.dashboard) dashboard = input.dashboard;
      const base = 'custom-' + (input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'role');
      let key = base;
      for (let i = 2; (await tx.query('select 1 from roles where key = $1', [key])).rows.length; i++) key = `${base}-${i}`;
      if ((await tx.query('select 1 from roles where lower(name) = lower($1)', [input.name])).rows.length) throw new HttpError(409, 'A role with that name already exists', { name: ['Already used'] });
      const row = (
        await tx.query<{ id: string }>(`insert into roles (institution_id, key, name, dashboard, permissions, is_system) values ($1,$2,$3,$4,$5,false) returning id`, [
          auth.institutionId, key, input.name, dashboard, perms,
        ])
      ).rows[0];
      await audit(tx, auth, 'role.created', 'role', row.id, { key, name: input.name, dashboard, permissions: perms, fromTemplate: input.fromTemplate ?? null, fromRoleId: input.fromRoleId ?? null });
      return { id: row.id, key, name: input.name, dashboard, permissions: perms };
    });
    return c.json(role, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A role with that name already exists', { name: ['Already used'] });
    throw e;
  }
});

roleRoutes.patch('/roles/:id', async (c) => {
  const auth = requirePerm(c, 'roles.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ name: z.string().trim().min(3, 'Give the role a name').max(60).optional(), dashboard: zDashboard.optional(), permissions: zPermissions.optional() }));
  const out = await tenant(auth, async (tx) => {
    const role = await loadRole(tx, id);
    if (role.is_system && role.key === 'owner') throw new HttpError(403, 'The Owner role is locked so the school always has someone with full access.');
    const next = { name: input.name ?? role.name, dashboard: input.dashboard ?? role.dashboard, permissions: input.permissions ?? role.permissions };
    await tx.query(`update roles set name = $2, dashboard = $3, permissions = $4 where id = $1`, [id, next.name, next.dashboard, next.permissions]);
    await assertNotLockedOut(tx);
    const added = next.permissions.filter((p) => !role.permissions.includes(p));
    const removed = role.permissions.filter((p) => !next.permissions.includes(p));
    await audit(tx, auth, 'role.updated', 'role', id, { key: role.key, name: next.name, dashboard: next.dashboard, added, removed });
    return { id, ...next, added, removed };
  });
  return c.json(out);
});

roleRoutes.delete('/roles/:id', async (c) => {
  const auth = requirePerm(c, 'roles.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const role = await loadRole(tx, id);
    if (role.is_system) throw new HttpError(409, 'Built-in roles cannot be deleted. You can change their permissions instead.');
    const members = (await tx.query<{ n: number }>(`select count(*)::int as n from memberships where role_id = $1`, [id])).rows[0].n;
    if (members) throw new HttpError(409, `Remove the ${members} member${members === 1 ? '' : 's'} from this role before deleting it.`);
    const invites = (await tx.query<{ n: number }>(`select count(*)::int as n from invitations where role_id = $1 and accepted_at is null and expires_at > now()`, [id])).rows[0].n;
    if (invites) throw new HttpError(409, `This role has ${invites} pending invitation${invites === 1 ? '' : 's'}. Wait for them to expire or be accepted first.`);
    await tx.query(`delete from roles where id = $1`, [id]);
    await audit(tx, auth, 'role.deleted', 'role', id, { key: role.key, name: role.name });
  });
  return c.json({ ok: true });
});

// ───── People with accounts and their roles
roleRoutes.get('/roles/people', async (c) => {
  const auth = requirePerm(c, 'roles.manage');
  const rows = await tenant(auth, async (tx) =>
    (
      await tx.query<any>(
        `select u.id as "userId", u.full_name as "fullName", u.email,
           (select st.job_title from staff st where st.user_id = u.id limit 1) as "jobTitle",
           json_agg(json_build_object('roleId', r.id, 'key', r.key, 'name', r.name, 'status', m.status) order by r.name) as roles
         from memberships m join users u on u.id = m.user_id join roles r on r.id = m.role_id
         group by u.id order by u.full_name`,
      )
    ).rows,
  );
  return c.json(rows);
});

roleRoutes.post('/roles/:id/members', async (c) => {
  const auth = requirePerm(c, 'roles.manage');
  const id = zUuid.parse(c.req.param('id'));
  const { userId } = await body(c, z.object({ userId: zUuid }));
  const out = await tenant(auth, async (tx) => {
    const role = await loadRole(tx, id);
    const existing = (await tx.query<{ role_id: string; status: string }>(`select role_id, status from memberships where user_id = $1`, [userId])).rows;
    if (!existing.length) throw new HttpError(404, 'That person has no account at this school. Invite them first.');
    if (existing.some((m) => m.role_id === id)) throw new HttpError(409, `They already have the ${role.name} role`);
    await tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3)`, [auth.institutionId, userId, id]);
    await audit(tx, auth, 'role.member_added', 'role', id, { userId, role: role.key });
    return { ok: true };
  });
  return c.json(out, 201);
});

roleRoutes.delete('/roles/:id/members/:userId', async (c) => {
  const auth = requirePerm(c, 'roles.manage');
  const id = zUuid.parse(c.req.param('id'));
  const userId = zUuid.parse(c.req.param('userId'));
  await tenant(auth, async (tx) => {
    const role = await loadRole(tx, id);
    const mine = (await tx.query<{ role_id: string }>(`select role_id from memberships where user_id = $1`, [userId])).rows;
    if (!mine.some((m) => m.role_id === id)) throw new HttpError(404, 'They do not have this role');
    if (mine.length === 1) throw new HttpError(422, 'This is their only role. Give them another role first, or deactivate their account from the staff page.');
    await tx.query(`delete from memberships where user_id = $1 and role_id = $2`, [userId, id]);
    await assertNotLockedOut(tx);
    await audit(tx, auth, 'role.member_removed', 'role', id, { userId, role: role.key });
  });
  return c.json({ ok: true });
});
