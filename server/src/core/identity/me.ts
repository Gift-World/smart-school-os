import { getCountry, publicCountry } from '../locale/countries.js';
import { withSystem, withTenant } from '../db/client.js';
import { demoLoginEnabled, type Auth } from './context.js';

export async function buildMe(auth: Auth) {
  const memberships = await withSystem(
    async (tx) =>
      (
        await tx.query<any>(
          `select i.id, i.name, i.institution_type as type, i.logo_url, i.primary_color,
             json_agg(json_build_object('id', r.id, 'key', r.key, 'name', r.name, 'dashboard', r.dashboard)) as roles
           from memberships m join institutions i on i.id = m.institution_id join roles r on r.id = m.role_id
           where m.user_id = $1 and m.status = 'active' and i.status = 'active'
           group by i.id order by i.name`,
          [auth.user.id],
        )
      ).rows,
  );

  let institution = null;
  let subscription = null;
  if (auth.institutionId) {
    const ctx = { institutionId: auth.institutionId, userId: auth.user.id };
    ({ institution, subscription } = await withTenant(ctx, async (tx) => ({
      institution: (
        await tx.query<any>(
          `select id, name, slug, institution_type as type, curriculum, region, motto, phone, email, logo_url as "logoUrl",
             primary_color as "primaryColor", timezone, country, currency, locale from institutions where id = $1`,
          [auth.institutionId],
        )
      ).rows[0],
      subscription: (
        await tx.query<any>(
          `select s.status, s.billing_model as "billingModel", s.trial_ends_at as "trialEndsAt", p.code as "planCode", p.name as "planName", p.modules, p.limits
           from subscriptions s join plans p on p.id = s.plan_id where s.institution_id = $1 order by s.created_at desc limit 1`,
          [auth.institutionId],
        )
      ).rows[0] ?? null,
    })));
  }

  return {
    user: auth.user,
    country: publicCountry(getCountry(auth.locale.country)),
    institution,
    subscription,
    memberships,
    roles: auth.roles,
    activeRole: auth.activeRole,
    permissions: [...auth.permissions].sort(),
    modules: [...auth.modules].sort(),
    demoMode: demoLoginEnabled(),
  };
}
