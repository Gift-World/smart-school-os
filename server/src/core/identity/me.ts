import { getCountry, publicCountry } from '../locale/countries.js';
import { systemRead } from '../db/client.js';
import { demoLoginEnabled, type Auth } from './context.js';
import { photoUrl } from './photo.js';

export async function buildMe(auth: Auth) {
  // One round trip. System context is safe here: every subquery is pinned to this user's
  // memberships or to the institution the session is already authorised for.
  const row = (
        await systemRead<any>(
          `select
             coalesce((select json_agg(x order by x.name) from (
                select i.id, i.name, i.institution_type as type, i.logo_url, i.primary_color,
                  json_agg(json_build_object('id', r.id, 'key', r.key, 'name', r.name, 'dashboard', r.dashboard)) as roles
                from memberships m join institutions i on i.id = m.institution_id join roles r on r.id = m.role_id
                where m.user_id = $1 and m.status = 'active' and i.status = 'active' and (not $3::bool or i.is_demo)
                group by i.id) x), '[]') as memberships,
             (select row_to_json(i) from (
                select id, name, slug, institution_type as type, curriculum, region, motto, phone, email, logo_url as "logoUrl",
                  primary_color as "primaryColor", timezone, country, currency, locale from institutions where id = $2) i) as institution,
             (select to_jsonb(u)->>'photo_updated_at' from users u where u.id = $1) as photo_at,
             (select row_to_json(sb) from (
                select s.status, s.billing_model as "billingModel", s.trial_ends_at as "trialEndsAt", p.code as "planCode", p.name as "planName", p.modules, p.limits
                from subscriptions s join plans p on p.id = s.plan_id where s.institution_id = $2 order by s.created_at desc limit 1) sb) as subscription`,
          [auth.user.id, auth.institutionId, auth.demo],
        )
  )[0];
  const parse = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v);
  const memberships = parse(row.memberships) ?? [];
  const institution = auth.institutionId ? parse(row.institution) : null;
  const subscription = auth.institutionId ? parse(row.subscription) : null;

  return {
    user: { ...auth.user, photoUrl: photoUrl(auth.user.id, row.photo_at) },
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
