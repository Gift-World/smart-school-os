import type { Tx } from '../db/client.js';
import { getCountry } from '../locale/countries.js';
import { ROLE_TEMPLATES } from '../authz/permissions.js';
import type { InstitutionType } from '../../operations/academics/presets.js';

export function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'school'
  );
}

type RoleNames = Partial<Record<string, string>>;
const SCHOOL_K12: RoleNames = { principal: 'Principal', deputy: 'Deputy Principal', student: 'Student' };
/** Role display names that fit each institution type. Role keys never change. */
const ROLE_NAMES: Partial<Record<InstitutionType, RoleNames>> = {
  primary: { principal: 'Headteacher', deputy: 'Deputy Headteacher', student: 'Learner' },
  junior: { principal: 'Principal / Headteacher', deputy: 'Deputy Principal', student: 'Learner' },
  senior: { ...SCHOOL_K12, owner: 'Owner / Board of Management' },
  secondary: { ...SCHOOL_K12, owner: 'Owner / Board of Management' },
  tvet: {
    owner: 'Owner / Governing Council', principal: 'Principal', deputy: 'Deputy Principal (Academics)', teacher: 'Trainer', finance: 'Finance Officer',
    registrar: 'Registrar', nurse: 'Institute Nurse', security: 'Security / Gate', student: 'Trainee', parent: 'Parent / Sponsor', house_parent: 'Hostel Warden',
  },
  college: {
    owner: 'Owner / Governing Council', principal: 'Principal', deputy: 'Deputy Principal (Academics)', teacher: 'Lecturer', finance: 'Finance Officer',
    nurse: 'College Nurse', student: 'Student', parent: 'Parent / Sponsor', house_parent: 'Hostel Warden',
  },
  university: {
    owner: 'University Council / Owner', principal: 'Vice-Chancellor', deputy: 'Deputy Vice-Chancellor / Dean', teacher: 'Lecturer', finance: 'Finance Officer',
    hr: 'Human Resources', registrar: 'Academic Registrar', driver: 'University Driver', cook: 'Catering Staff', security: 'Campus Security',
    nurse: 'Health Centre Nurse', librarian: 'University Librarian', student: 'Student', parent: 'Sponsor / Guardian', house_parent: 'Hall Warden',
  },
};

/** The display name for a system role in an institution of this type (comprehensive keeps the defaults). */
export function roleNameFor(type: InstitutionType, key: string, fallback: string) {
  return ROLE_NAMES[type]?.[key] ?? fallback;
}

/**
 * Creates an institution with its system roles, default attendance policy and a
 * trial subscription. Runs in system context (the tenant does not exist yet).
 */
export async function createInstitution(
  tx: Tx,
  input: { name: string; type: InstitutionType; curriculum: string; country?: string; region?: string; phone?: string; email?: string; motto?: string },
  opts: { trialPlan?: string; trialDays?: number } = {},
) {
  const country = getCountry(input.country);
  const base = slugify(input.name);
  let slug = base;
  for (let i = 2; (await tx.query('select 1 from institutions where slug = $1', [slug])).rows.length; i++) slug = `${base}-${i}`;

  const inst = (
    await tx.query<{ id: string }>(
      `insert into institutions (name, slug, institution_type, curriculum, region, phone, email, motto, country, currency, locale, timezone)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [input.name, slug, input.type, input.curriculum, input.region ?? null, input.phone ?? null, input.email ?? null, input.motto ?? null,
       country.code, country.currency, country.locale, country.timezone],
    )
  ).rows[0];

  const roleIds: Record<string, string> = {};
  for (const r of ROLE_TEMPLATES) {
    const row = (
      await tx.query<{ id: string }>(
        `insert into roles (institution_id, key, name, dashboard, permissions, is_system) values ($1,$2,$3,$4,$5,true) returning id`,
        [inst.id, r.key, roleNameFor(input.type, r.key, r.name), r.dashboard, r.permissions],
      )
    ).rows[0];
    roleIds[r.key] = row.id;
  }

  await tx.query(`insert into attendance_policies (institution_id) values ($1)`, [inst.id]);

  const plan = (await tx.query<{ id: string }>(`select id from plans where code = $1`, [opts.trialPlan ?? 'growth'])).rows[0];
  if (plan) {
    await tx.query(
      `insert into subscriptions (institution_id, plan_id, status, billing_model, trial_ends_at, current_period_end)
       values ($1,$2,'trialing','termly', now() + ($3 || ' days')::interval, now() + ($3 || ' days')::interval)`,
      [inst.id, plan.id, String(opts.trialDays ?? 30)],
    );
  }
  return { id: inst.id, slug, roleIds };
}
