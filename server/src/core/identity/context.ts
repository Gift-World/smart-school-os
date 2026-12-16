import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { withSystem, withTenant, systemRead, dbKind, type Tx } from '../db/client.js';
import { sha256, newToken } from './crypto.js';
import { HttpError, forbidden } from '../lib/http.js';
import { runWithLocale, platformDefaultLocale, type RequestLocale } from '../locale/context.js';
import { DASHBOARD_PRIORITY, MODULES, type Dashboard, type Module, type Permission } from '../authz/permissions.js';

/** Browsers share cookies between ports on localhost, so the test copy (npm run dev:local) uses its own name. */
export const SESSION_COOKIE = process.env.SESSION_COOKIE || 'sso_session';
const SESSION_DAYS = 7;

export interface RoleRef {
  id: string;
  key: string;
  name: string;
  dashboard: Dashboard;
}

export interface Auth {
  sessionId: string;
  user: { id: string; email: string; fullName: string; isPlatformAdmin: boolean; language: 'en' | 'sw' };
  institutionId: string | null;
  roles: RoleRef[];
  activeRole: RoleRef | null;
  permissions: Set<string>;
  /** Signed in through password-free demo mode: confined to demo schools. */
  demo: boolean;
  /** Modules included in the institution's current plan (empty when no institution). */
  modules: Set<string>;
  locale: RequestLocale;
}

/**
 * Password-free "explore as anyone" sign-in for the demo. On by default only for the
 * local PGlite database outside production; DEMO_LOGIN=true|false overrides.
 */
export function demoLoginEnabled() {
  if (process.env.DEMO_LOGIN) return process.env.DEMO_LOGIN === 'true';
  return dbKind() === 'pglite' && process.env.NODE_ENV !== 'production';
}

export type Env = { Variables: { auth: Auth | null } };

export async function createSession(c: Context, tx: Tx, userId: string, institutionId: string | null, roleId: string | null = null, opts: { demo?: boolean } = {}) {
  const token = newToken();
  await tx.query(
    `insert into sessions (token_hash, user_id, institution_id, active_role_id, ip, user_agent, expires_at, is_demo)
     values ($1,$2,$3,$4,$5,$6, now() + interval '${SESSION_DAYS} days', $7)`,
    [sha256(token), userId, institutionId, roleId, c.req.header('x-forwarded-for') ?? null, c.req.header('user-agent')?.slice(0, 200) ?? null, !!opts.demo],
  );
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: process.env.COOKIE_SECURE === 'true',
    path: '/',
    maxAge: SESSION_DAYS * 86400,
  });
}

export function clearSessionCookie(c: Context) {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/** Loads session → user → memberships for the active institution. */
export const loadAuth: MiddlewareHandler<Env> = async (c, next) => {
  c.set('auth', null);
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const auth = await (async () => {
      // One round trip: session, user, the school's locale, this user's roles there and the plan's modules.
      const s = (
        await systemRead<any>(
          `select s.id, s.institution_id, s.active_role_id, s.is_demo, u.id as user_id, u.email, u.full_name, u.is_platform_admin,
             to_jsonb(u)->>'language' as language,
             i.country, i.timezone, i.currency, i.locale,
             coalesce((select json_agg(json_build_object('id', r.id, 'key', r.key, 'name', r.name, 'dashboard', r.dashboard, 'permissions', r.permissions))
                       from memberships m join roles r on r.id = m.role_id
                       where m.user_id = u.id and m.institution_id = s.institution_id and m.status = 'active' and i.status = 'active'
                         and (not s.is_demo or i.is_demo)), '[]') as roles,
             coalesce((select p.modules from subscriptions sub join plans p on p.id = sub.plan_id
                       where sub.institution_id = s.institution_id and sub.status <> 'cancelled' order by sub.created_at desc limit 1), '{}') as modules
           from sessions s join users u on u.id = s.user_id
           left join institutions i on i.id = s.institution_id
           where s.token_hash = $1 and s.expires_at > now()`,
          [sha256(token)],
        )
      )[0];
      if (!s) return null;
      const roles: (RoleRef & { permissions: string[] })[] = typeof s.roles === 'string' ? JSON.parse(s.roles) : s.roles;
      const permissions = new Set<string>(roles.flatMap((r) => r.permissions));
      const modules: string[] = roles.length ? s.modules : [];
      const byPriority = [...roles].sort((a, b) => DASHBOARD_PRIORITY.indexOf(a.dashboard) - DASHBOARD_PRIORITY.indexOf(b.dashboard));
      const chosen = roles.find((r) => r.id === s.active_role_id);
      const isStaffRole = (r: RoleRef) => r.dashboard !== 'parent' && r.dashboard !== 'student';
      // One sign-in covers every job. A staff member who is also a parent works from the staff app,
      // where "My children" is one tap away, whichever role they joined or last signed in with.
      const activeRole = (chosen && (isStaffRole(chosen) || !roles.some(isStaffRole)) ? chosen : byPriority[0]) ?? null;
      const strip = ({ permissions: _p, ...r }: RoleRef & { permissions: string[] }) => r;
      return {
        sessionId: s.id,
        // A password-free demo session never gets platform-wide powers (it could see real schools).
        // to_jsonb above: the language column only exists once migration 0024 is applied.
        user: { id: s.user_id, email: s.email, fullName: s.full_name, isPlatformAdmin: s.is_platform_admin && !s.is_demo, language: s.language === 'sw' ? 'sw' : 'en' },
        demo: !!s.is_demo,
        institutionId: roles.length ? s.institution_id : null,
        roles: roles.map(strip),
        activeRole: activeRole ? strip(activeRole) : null,
        permissions,
        modules: new Set(modules),
        locale: s.country
          ? { country: s.country, timezone: s.timezone, currency: s.currency, locale: s.locale }
          : platformDefaultLocale(),
      } satisfies Auth;
    })();
    c.set('auth', auth);
    // "Last seen" for the devices list: at most one write per session every 5 minutes, off the request path.
    if (auth) touchSession(auth.sessionId);
    // Every date ("today"), lateness rule and phone format in this request follows the school's locale.
    if (auth) return runWithLocale(auth.locale, () => next());
  }
  await next();
};

const lastTouch = new Map<string, number>();
function touchSession(sessionId: string) {
  const now = Date.now();
  if ((lastTouch.get(sessionId) ?? 0) > now - 5 * 60_000) return;
  lastTouch.set(sessionId, now);
  if (lastTouch.size > 5000) lastTouch.clear();
  void withSystem((tx) => tx.query('update sessions set last_seen_at = now() where id = $1', [sessionId])).catch(() => {});
}

export function requireAuth(c: Context<Env>): Auth {
  const auth = c.get('auth');
  if (!auth) throw new HttpError(401, 'Please sign in');
  return auth;
}

export type TenantAuth = Auth & { institutionId: string };

export function requireTenant(c: Context<Env>): TenantAuth {
  const auth = requireAuth(c);
  if (!auth.institutionId) throw new HttpError(403, 'No active institution for this account');
  return auth as TenantAuth;
}

export function can(auth: Auth, ...perms: Permission[]) {
  return perms.some((p) => auth.permissions.has(p));
}

/** Throws 403 unless the user holds at least one of the permissions. */
export function requirePerm(c: Context<Env>, ...perms: Permission[]): TenantAuth {
  const auth = requireTenant(c);
  if (!can(auth, ...perms)) throw forbidden();
  return auth;
}

/** Throws 402 unless the institution's plan includes the module. */
export function requireModule(auth: Auth, mod: Module) {
  if (!auth.modules.has(mod)) throw new HttpError(402, `${MODULES[mod]} are not included in your plan. Upgrade in Settings → Plan & billing.`);
}

/** Run a callback in the caller's tenant context (RLS-enforced). */
export function tenant<T>(auth: TenantAuth, fn: (tx: Tx) => Promise<T>) {
  return withTenant({ institutionId: auth.institutionId, userId: auth.user.id }, fn);
}

export async function audit(tx: Tx, auth: { institutionId: string | null; user: { id: string } }, action: string, entity: string, entityId: string | null, data: object = {}) {
  await tx.query(`insert into audit_log (institution_id, actor_user_id, action, entity, entity_id, data) values ($1,$2,$3,$4,$5,$6)`, [
    auth.institutionId,
    auth.user.id,
    action,
    entity,
    entityId,
    JSON.stringify(data),
  ]);
}

/** Staff record linked to the signed-in user in the current tenant, if any. */
export async function myStaffId(tx: Tx, auth: TenantAuth): Promise<string | null> {
  return (await tx.query<{ id: string }>(`select id from staff where user_id = $1 and status <> 'exited' limit 1`, [auth.user.id])).rows[0]?.id ?? null;
}
