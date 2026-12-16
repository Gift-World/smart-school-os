import { getCountry, isSupportedCountry, COUNTRIES, publicCountry } from '../locale/countries.js';
import { runWithLocale } from '../locale/context.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { withSystem, withTenant } from '../db/client.js';
import { hashPassword, verifyPassword, sha256 } from './crypto.js';
import { createSession, clearSessionCookie, requireAuth, audit, demoLoginEnabled, type Env } from './context.js';
import { body, HttpError, zEmail, zPhone, zUuid } from '../lib/http.js';
import { curriculumLabel, isSection, planningYear, sectionChoices, sectionsFor, structureFor, tidySections, typeFor } from '../../operations/academics/sections.js';
import { understand } from '../../operations/academics/understand.js';
import { clock } from '../lib/time.js';
import { createInstitution, roleNameFor } from '../tenancy/bootstrap.js';
import { buildMe } from './me.js';
import { startTwoFactorChallenge, completeLogin } from './security.js';
import { issueCode, verifyCode, deliverCode, isTrustedDevice, trustDevice, deviceCheckEnabled } from './onboarding.js';
import { asLang } from '../messaging/lang.js';

const zLang = z.enum(['en', 'sw']);

export const authRoutes = new Hono<Env>();

const zPassword = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(200)
  .regex(/[a-zA-Z]/, 'Include a letter')
  .regex(/[0-9]/, 'Include a number');

// ───── Simple in-memory login throttle (per IP + email). Move to shared store for multi-instance.
const attempts = new Map<string, { count: number; resetAt: number }>();
function throttle(key: string) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + 15 * 60_000 });
    return;
  }
  a.count++;
  if (a.count > 10) throw new HttpError(429, 'Too many sign-in attempts. Try again in 15 minutes.');
}
export function resetThrottle() {
  attempts.clear();
}

const registerSchema = z.object({
  institution: z.object({
    name: z.string().trim().min(3, 'Enter the institution name').max(120),
    type: z.enum(['primary', 'comprehensive', 'junior', 'senior', 'secondary', 'tvet', 'college', 'university']).optional(),
    /** What the school runs; its type follows from this. */
    sections: z.array(z.string()).max(13).optional(),
    dayBoarding: z.enum(['day', 'boarding', 'both']).optional(),
    ownership: z.enum(['public', 'private', 'faith', 'community']).optional(),
    learnerMix: z.enum(['mixed', 'boys', 'girls']).optional(),
    divisionWord: z.enum(['department', 'school', 'faculty']).optional(),
    website: z.string().trim().max(300).optional().transform((v) => (v ? (/^https?:\/\//i.test(v) ? v : `https://${v}`) : undefined)).refine((v) => !v || /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(v), 'Check the website address'),
    curriculum: z.string().trim().min(2).max(40).optional(),
    country: z.string().toUpperCase().refine(isSupportedCountry, 'Owlbrain is not available in this country yet').default('KE'),
    region: z.string().trim().max(60).optional(),
    phone: zPhone.optional(),
  }),
  admin: z.object({
    fullName: z.string().trim().min(3, 'Enter your full name').max(120),
    email: zEmail,
    phone: zPhone.optional(),
    password: zPassword,
  }),
  consent: z.literal(true, { errorMap: () => ({ message: 'You must accept the terms and data processing agreement' }) }),
  /** The 6-digit code sent to admin.email by POST /signup/send-code. */
  verification: z.object({ codeId: zUuid, code: z.string().trim().min(6).max(8) }),
});

const ip = (c: any) => (c.req.header('x-forwarded-for') ?? 'local').split(',')[0].trim();

/** Step 1 of registering a school: email the founder a 6-digit code. */
authRoutes.post('/signup/send-code', async (c) => {
  const input = await body(c, z.object({ email: zEmail, language: zLang.optional() }));
  throttle(`signup|${ip(c)}`);
  const r = await withSystem(async (tx) => {
    const exists = (await tx.query('select 1 from users where lower(email) = $1', [input.email])).rows.length;
    if (exists) throw new HttpError(409, 'An account with this email already exists. Sign in instead.', { email: ['Already registered'] });
    return issueCode(tx, { email: input.email, purpose: 'signup', ip: ip(c) });
  });
  return c.json({ codeId: r.id, ...(await deliverCode({ email: input.email, code: r.code, purpose: 'signup', lang: input.language })) });
});

/** The kinds of school to choose from, as they stand this year. */
authRoutes.get('/school-options', (c) => {
  const year = planningYear(clock.now());
  return c.json({ year, choices: sectionChoices(year) });
});

/** What a chosen mix of sections would set up: shown while signing up. */
authRoutes.get('/school-preview', (c) => {
  const sections = tidySections((c.req.query('sections') ?? '').split(',').filter(isSection));
  if (!sections.length) return c.json({ type: null, levels: [], subjects: [], departments: [], periods: [] });
  const s = structureFor(sections, planningYear(clock.now()));
  return c.json({
    type: s.type, curriculum: s.curriculum, periodKind: s.periodKind, periods: s.periods.map((p) => p.name),
    levels: s.levels.filter((l) => l.on).map((l) => l.name), subjects: s.subjects.filter((x) => x.on).map((x) => x.name), departments: s.departments.map((d) => d.name),
  });
});

/** "We are a girls' boarding high school in Kisii": fills the form from a sentence. Nothing is stored. */
authRoutes.post('/understand-school', async (c) => {
  const input = await body(c, z.object({ text: z.string().trim().min(2).max(600) }));
  return c.json({ changes: understand(input.text, { subjects: [], departments: [], levels: [], sections: [] }, planningYear(clock.now())).filter((x) => !x.op.includes('.')) });
});

authRoutes.post('/register-institution', async (c) => {
  // Phone numbers are validated for the country being registered, not the server's default.
  const raw = (await c.req.json().catch(() => ({}))) as { institution?: { country?: unknown } };
  const code = typeof raw?.institution?.country === 'string' ? raw.institution.country.toUpperCase() : 'KE';
  const country = getCountry(code);
  const input = await runWithLocale(
    { country: country.code, timezone: country.timezone, currency: country.currency, locale: country.locale },
    () => body(c, registerSchema),
  );
  const passwordHash = await hashPassword(input.admin.password);
  const taken = await withSystem(async (tx) => (await tx.query('select 1 from users where lower(email) = $1', [input.admin.email])).rows.length > 0);
  if (taken) throw new HttpError(409, 'An account with this email already exists. Sign in instead.', { email: ['Already registered'] });
  await verifyCode({ id: input.verification.codeId, code: input.verification.code, purpose: 'signup', email: input.admin.email });
  await withSystem(async (tx) => {
    const exists = (await tx.query('select 1 from users where lower(email) = $1', [input.admin.email])).rows.length;
    if (exists) throw new HttpError(409, 'An account with this email already exists. Sign in instead.', { email: ['Already registered'] });
    const user = (
      await tx.query<{ id: string }>(`insert into users (email, full_name, phone, password_hash, email_verified_at) values ($1,$2,$3,$4, now()) returning id`, [
        input.admin.email,
        input.admin.fullName,
        input.admin.phone ?? null,
        passwordHash,
      ])
    ).rows[0];
    const asked = tidySections((input.institution.sections ?? []).filter(isSection));
    const sections = asked.length ? asked : sectionsFor(input.institution.type ?? 'comprehensive');
    const type = asked.length ? typeFor(asked) : (input.institution.type ?? 'comprehensive');
    const inst = await createInstitution(tx, { ...input.institution, type, sections, curriculum: input.institution.curriculum ?? curriculumLabel(sections), email: input.admin.email });
    for (const key of ['owner', 'principal']) {
      await tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3)`, [inst.id, user.id, inst.roleIds[key]]);
    }
    await tx.query(
      `insert into staff (institution_id, user_id, staff_no, full_name, email, phone, job_title, is_teaching) values ($1,$2,'STF-001',$3,$4,$5,$6,false)`,
      [inst.id, user.id, input.admin.fullName, input.admin.email, input.admin.phone ?? null, roleNameFor(type, 'principal')],
    );
    await audit(tx, { institutionId: inst.id, user }, 'institution.registered', 'institution', inst.id, { type, sections });
    await createSession(c, tx, user.id, inst.id, inst.roleIds.principal);
    await trustDevice(c, tx, user.id); // email just proven on this device
  });
  return c.json({ ok: true }, 201);
});

authRoutes.post('/login', async (c) => {
  const input = await body(c, z.object({ email: zEmail, password: z.string().min(1).max(200) }));
  throttle(`${c.req.header('x-forwarded-for') ?? 'local'}|${input.email}`);
  const user = await withSystem(async (tx) => (await tx.query<any>('select id, password_hash from users where lower(email) = $1', [input.email])).rows[0]);
  const ok = await verifyPassword(input.password, user?.password_hash ?? null);
  if (!user || !ok) throw new HttpError(401, 'Email or password is incorrect');
  // Two-step sign-in: the password was right, but no session until the code (POST /2fa/verify).
  const challenge = await withSystem((tx) => startTwoFactorChallenge(tx, user.id));
  if (challenge) return c.json({ twoFactorRequired: true, challenge });
  // First sign-in on this device: prove it with a code sent to the account's email.
  if (deviceCheckEnabled()) {
    const pending = await withSystem(async (tx) => {
      if (await isTrustedDevice(c, tx, user.id)) return null;
      // to_jsonb: the language column only exists once migration 0024 is applied.
      const u = (await tx.query<any>(`select email, to_jsonb(u)->>'language' as language from users u where id = $1`, [user.id])).rows[0];
      const school = (await tx.query<any>(`select i.name from memberships m join institutions i on i.id = m.institution_id where m.user_id = $1 order by m.created_at limit 1`, [user.id])).rows[0]?.name ?? null;
      const code = await issueCode(tx, { email: u.email, purpose: 'device', userId: user.id, ip: ip(c) });
      return { code, email: u.email, school, lang: asLang(u.language) };
    });
    if (pending) {
      const sent = await deliverCode({ email: pending.email, code: pending.code.code, purpose: 'device', school: pending.school, lang: pending.lang });
      return c.json({ verifyDevice: true, challenge: pending.code.id, ...sent });
    }
  }
  await withSystem(async (tx) => {
    const inst = (
      await tx.query<{ institution_id: string }>(
        `select m.institution_id from memberships m join institutions i on i.id = m.institution_id
         where m.user_id = $1 and m.status = 'active' and i.status = 'active' order by m.created_at limit 1`,
        [user.id],
      )
    ).rows[0];
    await tx.query('update users set last_login_at = now() where id = $1', [user.id]);
    await createSession(c, tx, user.id, inst?.institution_id ?? null);
    if (inst) await audit(tx, { institutionId: inst.institution_id, user }, 'auth.login', 'user', user.id);
  });
  return c.json({ ok: true });
});

/** Second step of a new-device sign-in: the emailed code. Remembers the device unless told not to. */
authRoutes.post('/device/verify', async (c) => {
  const input = await body(c, z.object({ challenge: zUuid, code: z.string().trim().min(6).max(8), remember: z.boolean().default(true) }));
  throttle(`device|${ip(c)}`);
  const v = await verifyCode({ id: input.challenge, code: input.code, purpose: 'device' });
  const userId = v.userId;
  if (!userId) throw new HttpError(410, 'This code is no longer valid. Sign in again.');
  await withSystem(async (tx) => {
    await tx.query('update users set email_verified_at = coalesce(email_verified_at, now()) where id = $1', [userId]);
    if (input.remember) await trustDevice(c, tx, userId);
    await completeLogin(c, tx, userId, 'email_code');
  });
  return c.json({ ok: true });
});

authRoutes.post('/logout', async (c) => {
  const auth = c.get('auth');
  if (auth) await withSystem((tx) => tx.query('delete from sessions where id = $1', [auth.sessionId]));
  clearSessionCookie(c);
  return c.json({ ok: true });
});

authRoutes.get('/me', async (c) => {
  const auth = c.get('auth');
  if (!auth) return c.json({ user: null, demoMode: demoLoginEnabled() });
  return c.json(await buildMe(auth));
});

/** Switch active institution and/or role (dashboard). */
authRoutes.post('/switch', async (c) => {
  const auth = requireAuth(c);
  const input = await body(c, z.object({ institutionId: zUuid, roleId: zUuid.optional() }));
  await withSystem(async (tx) => {
    const ok = (
      await tx.query(
        `select 1 from memberships m join institutions i on i.id = m.institution_id
         where m.user_id = $1 and m.institution_id = $2 and m.status = 'active' and ($3::uuid is null or m.role_id = $3) and (not $4::bool or i.is_demo)`,
        [auth.user.id, input.institutionId, input.roleId ?? null, !!auth.demo],
      )
    ).rows.length;
    if (!ok) throw new HttpError(403, 'You are not a member of that institution');
    await tx.query('update sessions set institution_id = $1, active_role_id = $2 where id = $3', [input.institutionId, input.roleId ?? null, auth.sessionId]);
  });
  return c.json({ ok: true });
});

// ───── Invitations
async function findInvite(token: string) {
  return withSystem(
    async (tx) =>
      (
        await tx.query<any>(
          `select inv.*, i.name as institution_name, r.name as role_name,
             exists(select 1 from users u where lower(u.email) = lower(inv.email)) as has_account
           from invitations inv join institutions i on i.id = inv.institution_id join roles r on r.id = inv.role_id
           where inv.token_hash = $1`,
          [sha256(token)],
        )
      ).rows[0],
  );
}

authRoutes.get('/invitations/:token', async (c) => {
  const inv = await findInvite(c.req.param('token'));
  if (!inv) throw new HttpError(404, 'This invitation link is not valid');
  if (inv.accepted_at) throw new HttpError(410, 'This invitation has already been used. Sign in instead.');
  if (new Date(inv.expires_at) < new Date()) throw new HttpError(410, 'This invitation has expired. Ask the school to send a new one.');
  return c.json({ institutionName: inv.institution_name, roleName: inv.role_name, email: inv.email, fullName: inv.full_name, hasAccount: inv.has_account });
});

/** Joining via an invitation link: email a 6-digit code to the invited address. */
authRoutes.post('/invitations/:token/send-code', async (c) => {
  const inv = await findInvite(c.req.param('token'));
  if (!inv || inv.accepted_at || new Date(inv.expires_at) < new Date()) throw new HttpError(410, 'This invitation is no longer valid');
  throttle(`invite|${ip(c)}`);
  const lang = asLang(((await c.req.json().catch(() => ({}))) as { language?: unknown })?.language);
  const r = await withSystem((tx) => issueCode(tx, { email: inv.email, purpose: 'invite', context: { invitationId: inv.id }, ip: ip(c) }));
  return c.json({ codeId: r.id, ...(await deliverCode({ email: inv.email, code: r.code, purpose: 'invite', school: inv.institution_name, lang })) });
});

authRoutes.post('/invitations/:token/accept', async (c) => {
  const inv = await findInvite(c.req.param('token'));
  if (!inv || inv.accepted_at || new Date(inv.expires_at) < new Date()) throw new HttpError(410, 'This invitation is no longer valid');
  const input = await body(
    c,
    z.object({
      password: z.string().min(1).max(200),
      fullName: z.string().trim().min(3).max(120).optional(),
      verification: z.object({ codeId: zUuid, code: z.string().trim().min(6).max(8) }).optional(),
    }),
  );
  // A new account must prove the invited email first; an existing account proves itself with its password.
  if (!inv.has_account) {
    if (!input.verification) throw new HttpError(422, 'Enter the 6-digit code we emailed you', { code: ['Required'] });
    const v = await verifyCode({ id: input.verification.codeId, code: input.verification.code, purpose: 'invite', email: inv.email });
    if (v.context?.invitationId !== inv.id) throw new HttpError(410, 'This code is for a different invitation. Request a new one.');
  }

  let userId: string;
  if (inv.has_account) {
    const u = await withSystem(async (tx) => (await tx.query<any>('select id, password_hash from users where lower(email) = lower($1)', [inv.email])).rows[0]);
    if (!(await verifyPassword(input.password, u.password_hash))) throw new HttpError(401, 'Enter the password for your existing account');
    userId = u.id;
  } else {
    const parsed = zPassword.safeParse(input.password);
    if (!parsed.success) throw new HttpError(422, 'Choose a stronger password', { password: parsed.error.issues.map((i) => i.message) });
    const hash = await hashPassword(input.password);
    userId = await withSystem(
      async (tx) =>
        (await tx.query<{ id: string }>('insert into users (email, full_name, phone, password_hash, email_verified_at) values ($1,$2,$3,$4, now()) returning id', [inv.email, input.fullName ?? inv.full_name, inv.phone ?? null, hash])).rows[0].id,
    );
  }

  await withSystem(async (tx) => {
    await tx.query('update invitations set accepted_at = now() where id = $1 and accepted_at is null', [inv.id]);
    await tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3) on conflict do nothing`, [inv.institution_id, userId, inv.role_id]);
    await tx.query('update sessions set institution_id = $1 where user_id = $2 and institution_id is null', [inv.institution_id, userId]);
  });
  // Link the person record inside the tenant (RLS applies).
  await withTenant({ institutionId: inv.institution_id, userId }, async (tx) => {
    if (inv.staff_id) await tx.query('update staff set user_id = $1 where id = $2', [userId, inv.staff_id]);
    if (inv.guardian_id) await tx.query('update guardians set user_id = $1 where id = $2', [userId, inv.guardian_id]);
    if (inv.student_id) await tx.query('update students set user_id = $1 where id = $2', [userId, inv.student_id]);
    await audit(tx, { institutionId: inv.institution_id, user: { id: userId } }, 'invitation.accepted', 'invitation', inv.id);
  });
  await withSystem(async (tx) => {
    await createSession(c, tx, userId, inv.institution_id, inv.role_id);
    await trustDevice(c, tx, userId);
  });
  return c.json({ ok: true });
});

// ───── Demo: explore as any person without a password (local development only)
function requireDemo() {
  if (!demoLoginEnabled()) throw new HttpError(404, 'Not found');
}

/** Everyone who can sign in, grouped by institution, for the "Explore as" picker. */
authRoutes.get('/demo/accounts', async (c) => {
  requireDemo();
  const data = await withSystem(async (tx) => {
    const rows = (
      await tx.query<any>(
        `select i.id as institution_id, i.name as institution_name, i.institution_type as institution_type, i.region,
           u.id as user_id, u.full_name, u.email, r.id as role_id, r.key as role_key, r.name as role_name, r.dashboard,
           coalesce(st.job_title, case when r.dashboard = 'parent' then 'Parent / Guardian' when r.dashboard = 'student' then 'Learner' end) as title,
           coalesce(c.name, '') as class_name
         from memberships m
         join users u on u.id = m.user_id
         join institutions i on i.id = m.institution_id and i.status = 'active' and i.is_demo
         join roles r on r.id = m.role_id
         left join staff st on st.user_id = u.id and st.institution_id = i.id
         left join students sd on sd.user_id = u.id and sd.institution_id = i.id
         left join classes c on c.id = sd.class_id
         where m.status = 'active'
         order by i.name, array_position(array['owner','principal','deputy','teacher','finance','hr','registrar','parent','student'], r.key), u.full_name`,
      )
    ).rows;
    const institutions = new Map<string, any>();
    for (const r of rows) {
      let inst = institutions.get(r.institution_id);
      if (!inst) institutions.set(r.institution_id, (inst = { id: r.institution_id, name: r.institution_name, type: r.institution_type, region: r.region, people: [] }));
      // One entry per person + role, skipping "owner" when the same person is also principal.
      if (r.role_key === 'owner' && rows.some((o) => o.user_id === r.user_id && o.institution_id === r.institution_id && o.role_key === 'principal')) continue;
      inst.people.push({ userId: r.user_id, fullName: r.full_name, email: r.email, roleId: r.role_id, roleKey: r.role_key, roleName: r.role_name, dashboard: r.dashboard, title: r.title, className: r.class_name || null });
    }
    const admins: { userId: string; fullName: string; email: string }[] = []; // platform console needs a real sign-in
    // Schools with real people first; peers that only exist for network benchmarks last.
    const list = [...institutions.values()].sort((a, b) => b.people.length - a.people.length || a.name.localeCompare(b.name));
    return { institutions: list, platformAdmins: admins };
  });
  return c.json(data);
});

authRoutes.post('/demo/login', async (c) => {
  requireDemo();
  const input = await body(c, z.object({ userId: zUuid.optional(), institutionId: zUuid.optional(), roleId: zUuid.optional() }));
  await withSystem(async (tx) => {
    let { userId, institutionId, roleId } = input;
    if (!userId) {
      // Default: Charles (the overall admin) if the demo has him, otherwise the principal of
      // the best-populated demo school. Either way, the busiest school first.
      const d = (
        await tx.query<any>(
          `select m.user_id, m.institution_id, m.role_id from memberships m join roles r on r.id = m.role_id join institutions i on i.id = m.institution_id
           join users u on u.id = m.user_id
           where r.key = 'principal' and m.status = 'active' and i.status = 'active' and i.is_demo
           order by (lower(u.email) = 'charles@eduos.test') desc,
             (select count(*) from memberships m2 where m2.institution_id = m.institution_id) desc, i.created_at limit 1`,
        )
      ).rows[0];
      if (!d) throw new HttpError(404, 'No demo accounts. Run npm run db:reset to load the demo schools.');
      ({ user_id: userId, institution_id: institutionId, role_id: roleId } = d);
    }
    const user = (await tx.query<any>('select id, is_platform_admin from users where id = $1', [userId])).rows[0];
    if (!user) throw new HttpError(404, 'That person no longer exists');
    if (!institutionId) {
      institutionId = (
        await tx.query<any>(
          `select m.institution_id from memberships m join institutions i on i.id = m.institution_id where m.user_id = $1 and m.status = 'active' and i.is_demo order by m.created_at limit 1`,
          [userId],
        )
      ).rows[0]?.institution_id;
    }
    // Password-free sign-in only ever reaches demo schools; real schools always need a real sign-in.
    if (!institutionId) throw new HttpError(403, 'Only people in the demo schools can be explored without signing in');
    const ok = (
      await tx.query(
        `select 1 from memberships m join institutions i on i.id = m.institution_id
         where m.user_id = $1 and m.institution_id = $2 and m.status = 'active' and i.is_demo and ($3::uuid is null or m.role_id = $3)`,
        [userId, institutionId, roleId ?? null],
      )
    ).rows.length;
    if (!ok) throw new HttpError(403, 'Only people in the demo schools can be explored without signing in');
    const current = c.get('auth');
    if (current) await tx.query('delete from sessions where id = $1', [current.sessionId]);
    await createSession(c, tx, userId!, institutionId, roleId ?? null, { demo: true });
    await audit(tx, { institutionId, user: { id: userId! } }, 'auth.demo_login', 'user', userId!);
  });
  return c.json({ ok: true });
});

/** Countries Owlbrain can onboard, with their defaults (used by the registration form). */
authRoutes.get('/countries', (c) => c.json(Object.values(COUNTRIES).map(publicCountry)));
