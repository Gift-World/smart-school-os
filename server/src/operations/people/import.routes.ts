import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, type Env } from '../../core/identity/context.js';
import { body, HttpError } from '../../core/lib/http.js';
import { normalizePhone } from '../../core/locale/countries.js';
import { currentLocale } from '../../core/locale/context.js';
import { createInvitation, invitationMeta, sendInvitationWith } from './invite.js';

/**
 * Bulk import of learners (with their primary guardian) and of staff, from a spreadsheet.
 *
 * The browser turns the CSV / pasted Excel cells into rows with known field names; the server
 * checks every row and, with dryRun, only reports what would happen. Without dryRun it imports
 * the rows that are valid and lists the rest, so one bad row never blocks a whole class.
 * Large files are sent in chunks by the browser (each request is one transaction).
 */
export const importRoutes = new Hono<Env>();

const MAX_ROWS = 500;
const cell = z.union([z.string(), z.number()]).optional().transform((v) => (v == null ? '' : String(v).trim()));

type RowError = { row: number; field: string; message: string };

const GENDER: Record<string, 'female' | 'male'> = { f: 'female', female: 'female', girl: 'female', g: 'female', m: 'male', male: 'male', boy: 'male', b: 'male' };
const RELATIONSHIPS = ['mother', 'father', 'guardian', 'grandparent', 'sponsor', 'other'] as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Accepts 2014-03-09, 9/3/2014 and 09-03-2014 (day first, as written in Kenya). */
export function parseDate(raw: string): string | null | undefined {
  if (!raw) return undefined;
  let y: number, m: number, d: number;
  let r = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (r) [y, m, d] = [+r[1], +r[2], +r[3]];
  else if ((r = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [d, m, y] = [+r[1], +r[2], +r[3]];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// ───────────────────────── Learners
const studentRow = z.object({
  admissionNo: cell, firstName: cell, lastName: cell, otherNames: cell, gender: cell, dateOfBirth: cell, className: cell, upi: cell,
  guardianName: cell, guardianPhone: cell, guardianEmail: cell, guardianRelationship: cell,
});

importRoutes.post('/students/import', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const input = await body(
    c,
    z.object({
      rows: z.array(studentRow).min(1).max(MAX_ROWS),
      /** Row numbers as the school sees them (header is row 1), so errors point at the right line. */
      firstRowNumber: z.number().int().min(1).default(2),
      dryRun: z.boolean().default(true),
      /** The school confirms it holds guardian consent for records (e.g. on admission forms). */
      consentOnFile: z.boolean(),
      consents: z.object({ parent_portal: z.boolean(), sms_notifications: z.boolean(), photos: z.boolean() }).default({ parent_portal: true, sms_notifications: true, photos: false }),
      inviteGuardians: z.boolean().default(false),
      defaultClassId: z.string().uuid().optional(),
    }),
  );
  if (!input.dryRun && !input.consentOnFile) throw new HttpError(422, 'Confirm that the school holds guardian consent to keep these records', { consentOnFile: ['Required'] });
  if (input.inviteGuardians && !input.consents.parent_portal) throw new HttpError(422, 'Parent portal consent is needed to invite guardians');
  if (input.inviteGuardians && !can(auth, 'users.invite')) throw new HttpError(403, 'You cannot invite users');
  const country = currentLocale().country;

  const result = await tenant(auth, async (tx) => {
    const classes = (await tx.query<{ id: string; name: string }>('select id, name from classes')).rows;
    const classByName = new Map(classes.map((k) => [norm(k.name), k]));
    const existingAdm = new Set((await tx.query<{ a: string }>('select lower(admission_no) as a from students')).rows.map((r) => r.a));
    let nextAdm = (await tx.query<{ n: number }>(`select coalesce(max(nullif(regexp_replace(admission_no, '\\D', '', 'g'), '')::int), 0) + 1 as n from students`)).rows[0].n;
    const seenAdm = new Set<string>();

    const errors: RowError[] = [];
    const ready: { n: number; r: z.infer<typeof studentRow>; gender: 'female' | 'male'; dob?: string; classId: string; className: string; phone: string; email?: string; relationship: (typeof RELATIONSHIPS)[number] }[] = [];
    input.rows.forEach((r, i) => {
      const n = input.firstRowNumber + i;
      const before = errors.length;
      const err = (field: string, message: string) => errors.push({ row: n, field, message });
      if (r.firstName.length < 2) err('firstName', 'First name is missing');
      if (r.lastName.length < 2) err('lastName', 'Last name is missing');
      const gender = GENDER[r.gender.toLowerCase()];
      if (!gender) err('gender', r.gender ? `“${r.gender}” isn’t a gender we recognise (use F or M)` : 'Gender is missing (F or M)');
      const dob = parseDate(r.dateOfBirth);
      if (dob === null) err('dateOfBirth', `“${r.dateOfBirth}” isn’t a date (use 2014-03-09 or 9/3/2014)`);
      const klass = r.className ? classByName.get(norm(r.className)) : classes.find((k) => k.id === input.defaultClassId);
      if (!klass) err('className', r.className ? `No class called “${r.className}”. Create it first or fix the name.` : 'Class is missing');
      if (r.admissionNo) {
        const a = r.admissionNo.toLowerCase();
        if (existingAdm.has(a)) err('admissionNo', `Admission number ${r.admissionNo} is already in Owlbrain`);
        else if (seenAdm.has(a)) err('admissionNo', `Admission number ${r.admissionNo} appears twice in the file`);
        seenAdm.add(a);
      }
      if (r.guardianName.length < 3) err('guardianName', 'Parent/guardian name is missing');
      const phone = normalizePhone(r.guardianPhone, country);
      if (!phone) err('guardianPhone', r.guardianPhone ? `“${r.guardianPhone}” isn’t a valid mobile number` : 'Parent/guardian phone is missing');
      if (r.guardianEmail && !EMAIL.test(r.guardianEmail)) err('guardianEmail', `“${r.guardianEmail}” isn’t a valid email`);
      const rel = (r.guardianRelationship.toLowerCase() || 'guardian') as (typeof RELATIONSHIPS)[number];
      const relationship = RELATIONSHIPS.includes(rel) ? rel : 'guardian';
      if (errors.length === before)
        ready.push({ n, r, gender: gender!, dob: dob ?? undefined, classId: klass!.id, className: klass!.name, phone: phone!, email: r.guardianEmail.toLowerCase() || undefined, relationship });
    });

    const preview = ready.slice(0, 8).map((x) => ({ row: x.n, name: `${x.r.firstName} ${x.r.lastName}`, className: x.className, guardian: x.r.guardianName, admissionNo: x.r.admissionNo || null }));
    const byClass: Record<string, number> = {};
    for (const x of ready) byClass[x.className] = (byClass[x.className] ?? 0) + 1;
    if (input.dryRun) return { dryRun: true, valid: ready.length, errors, preview, byClass, created: 0, invites: [] as { email: string; fullName: string; url: string }[] };

    const consents = { core_records: true, ...input.consents };
    const invites: { email: string; fullName: string; url: string }[] = [];
    const invitedGuardians = new Set<string>();
    for (const x of ready) {
      let adm = x.r.admissionNo;
      if (!adm) {
        while (existingAdm.has(String(nextAdm).padStart(4, '0')) || seenAdm.has(String(nextAdm).padStart(4, '0'))) nextAdm++;
        adm = String(nextAdm++).padStart(4, '0');
      }
      const s = (
        await tx.query<{ id: string }>(
          `insert into students (institution_id, admission_no, upi, first_name, last_name, other_names, gender, date_of_birth, class_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [auth.institutionId, adm, x.r.upi || null, x.r.firstName, x.r.lastName, x.r.otherNames || null, x.gender, x.dob ?? null, x.classId],
        )
      ).rows[0];
      // Siblings share a guardian: match on phone.
      let g = (await tx.query<{ id: string; user_id: string | null; email: string | null }>('select id, user_id, email from guardians where phone = $1 limit 1', [x.phone])).rows[0];
      if (!g)
        g = (
          await tx.query<{ id: string; user_id: string | null; email: string | null }>(
            `insert into guardians (institution_id, full_name, phone, email, relationship) values ($1,$2,$3,$4,$5) returning id, user_id, email`,
            [auth.institutionId, x.r.guardianName, x.phone, x.email ?? null, x.relationship],
          )
        ).rows[0];
      await tx.query(`insert into student_guardians (institution_id, student_id, guardian_id, is_primary) values ($1,$2,$3,true)`, [auth.institutionId, s.id, g.id]);
      for (const [purpose, granted] of Object.entries(consents))
        await tx.query(`insert into consents (institution_id, student_id, guardian_id, purpose, granted, recorded_by) values ($1,$2,$3,$4,$5,$6)`, [auth.institutionId, s.id, g.id, purpose, granted, auth.user.id]);
      const email = x.email ?? g.email ?? undefined;
      if (input.inviteGuardians && email && !g.user_id && !invitedGuardians.has(g.id)) {
        invitedGuardians.add(g.id);
        const url = await createInvitation(tx, { institutionId: auth.institutionId, invitedBy: auth.user.id, email, fullName: x.r.guardianName, roleKey: 'parent', phone: x.phone, guardianId: g.id });
        invites.push({ email, fullName: x.r.guardianName, url });
      }
    }
    await audit(tx, auth, 'students.imported', 'student', null, { created: ready.length, skipped: input.rows.length - ready.length, invited: invites.length });
    return { dryRun: false, valid: ready.length, errors, preview, byClass, created: ready.length, invites };
  });

  const emailed = result.invites.length ? await emailInvites(auth, result.invites, 'parent') : 0;
  return c.json({ ...result, invites: undefined, invited: result.invites.length, emailed });
});

// ───────────────────────── Staff
const staffRow = z.object({ fullName: cell, email: cell, phone: cell, jobTitle: cell, role: cell, tscNo: cell, employmentType: cell, teaching: cell });

const EMPLOYMENT: Record<string, string> = { permanent: 'permanent', contract: 'contract', bom: 'bom', 'board of management': 'bom', intern: 'intern', volunteer: 'volunteer', pnp: 'permanent' };
const YES = new Set(['yes', 'y', 'true', '1', 'teaching', 'teacher']);
const NO = new Set(['no', 'n', 'false', '0', 'non-teaching', 'nonteaching', 'support']);

/** Same guess the web form makes from a job title. */
export function roleFromTitle(title: string): string {
  const t = title.toLowerCase();
  if (/driver|transport/.test(t)) return 'driver';
  if (/cook|chef|catering|kitchen/.test(t)) return 'cook';
  if (/security|guard|gate|watchman/.test(t)) return 'security';
  if (/matron|house ?(parent|mother|father|master|mistress)|\bdean\b|boarding/.test(t)) return 'house_parent';
  if (/\bstores?\b|store ?keeper|storeman/.test(t)) return 'storekeeper';
  if (/nurse|clinic|health/.test(t)) return 'nurse';
  if (/librar/.test(t)) return 'librarian';
  if (/bursar|account|finance|cashier/.test(t)) return 'finance';
  if (/\bhr\b|human resource/.test(t)) return 'hr';
  if (/registrar|admission|secretary/.test(t)) return 'registrar';
  if (/deputy/.test(t)) return 'deputy';
  return 'teacher';
}

importRoutes.post('/staff/import', async (c) => {
  const auth = requirePerm(c, 'staff.manage');
  const input = await body(c, z.object({ rows: z.array(staffRow).min(1).max(MAX_ROWS), firstRowNumber: z.number().int().min(1).default(2), dryRun: z.boolean().default(true), invite: z.boolean().default(false) }));
  if (input.invite && !can(auth, 'users.invite')) throw new HttpError(403, 'You cannot invite users');
  const country = currentLocale().country;
  const leadership = can(auth, 'roles.manage');

  const result = await tenant(auth, async (tx) => {
    const roles = (await tx.query<{ key: string; name: string }>(`select key, name from roles where key not in ('owner','parent','student')`)).rows;
    const roleBy = new Map<string, string>();
    for (const r of roles) { roleBy.set(norm(r.key), r.key); roleBy.set(norm(r.name), r.key); }
    // Common words schools use for the built-in roles.
    for (const [alias, key] of Object.entries({ bursar: 'finance', accountant: 'finance', busdriver: 'driver', cateringstaff: 'cook', guard: 'security', matron: 'house_parent', houseparent: 'house_parent', dean: 'house_parent', storekeeper: 'storekeeper', stores: 'storekeeper', headteacher: 'principal', head: 'principal', deputyprincipal: 'deputy', deputyheadteacher: 'deputy' }))
      if (roles.some((r) => r.key === key)) roleBy.set(alias, key);
    const existingEmails = new Set((await tx.query<{ e: string }>('select lower(email) as e from staff where email is not null')).rows.map((r) => r.e));
    const seen = new Set<string>();
    const errors: RowError[] = [];
    const ready: { n: number; r: z.infer<typeof staffRow>; email?: string; phone?: string; roleKey: string; roleName: string; jobTitle: string; teaching: boolean; employment: string }[] = [];

    input.rows.forEach((r, i) => {
      const n = input.firstRowNumber + i;
      const before = errors.length;
      const err = (field: string, message: string) => errors.push({ row: n, field, message });
      if (r.fullName.length < 3) err('fullName', 'Full name is missing');
      const email = r.email.toLowerCase();
      if (email && !EMAIL.test(email)) err('email', `“${r.email}” isn’t a valid email`);
      else if (email && existingEmails.has(email)) err('email', `${r.email} is already on the staff list`);
      else if (email && seen.has(email)) err('email', `${r.email} appears twice in the file`);
      if (email) seen.add(email);
      const phone = r.phone ? normalizePhone(r.phone, country) : undefined;
      if (r.phone && !phone) err('phone', `“${r.phone}” isn’t a valid mobile number`);
      const jobTitle = r.jobTitle || 'Teacher';
      const roleKey = r.role ? roleBy.get(norm(r.role)) : roleFromTitle(jobTitle);
      if (!roleKey || !roles.some((x) => x.key === roleKey)) err('role', `No role called “${r.role}”. Use one of: ${roles.map((x) => x.name).join(', ')}`);
      else if (['principal', 'deputy'].includes(roleKey) && !leadership) err('role', 'Only the owner or principal can give leadership roles');
      const employment = r.employmentType ? EMPLOYMENT[r.employmentType.toLowerCase()] : 'permanent';
      if (!employment) err('employmentType', `“${r.employmentType}” should be permanent, contract, BOM, intern or volunteer`);
      const t = r.teaching.toLowerCase();
      const teaching = t ? (YES.has(t) ? true : NO.has(t) ? false : null) : ['teacher', 'deputy', 'principal'].includes(roleKey ?? '');
      if (teaching === null) err('teaching', `“${r.teaching}” should be Yes or No`);
      if (errors.length === before)
        ready.push({ n, r, email: email || undefined, phone: phone ?? undefined, roleKey: roleKey!, roleName: roles.find((x) => x.key === roleKey)!.name, jobTitle, teaching: teaching!, employment: employment! });
    });

    const preview = ready.slice(0, 8).map((x) => ({ row: x.n, name: x.r.fullName, jobTitle: x.jobTitle, role: x.roleName, email: x.email ?? null }));
    const byRole: Record<string, number> = {};
    for (const x of ready) byRole[x.roleName] = (byRole[x.roleName] ?? 0) + 1;
    const withEmail = ready.filter((x) => x.email).length;
    if (input.dryRun) return { dryRun: true, valid: ready.length, errors, preview, byRole, withEmail, created: 0, invites: [] as { email: string; fullName: string; url: string; roleKey: string }[] };

    let n = (await tx.query<{ n: number }>(`select coalesce(max(nullif(regexp_replace(staff_no, '\\D', '', 'g'), '')::int), 0) + 1 as n from staff`)).rows[0].n;
    const invites: { email: string; fullName: string; url: string; roleKey: string }[] = [];
    for (const x of ready) {
      const staffNo = `STF-${String(n++).padStart(3, '0')}`;
      const s = (
        await tx.query<{ id: string }>(
          `insert into staff (institution_id, staff_no, full_name, email, phone, tsc_no, job_title, is_teaching, employment_type) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [auth.institutionId, staffNo, x.r.fullName, x.email ?? null, x.phone ?? null, x.r.tscNo || null, x.jobTitle, x.teaching, x.employment],
        )
      ).rows[0];
      if (input.invite && x.email) {
        const url = await createInvitation(tx, { institutionId: auth.institutionId, invitedBy: auth.user.id, email: x.email, fullName: x.r.fullName, roleKey: x.roleKey, phone: x.phone ?? null, staffId: s.id });
        invites.push({ email: x.email, fullName: x.r.fullName, url, roleKey: x.roleKey });
      }
    }
    await audit(tx, auth, 'staff.imported', 'staff', null, { created: ready.length, skipped: input.rows.length - ready.length, invited: invites.length });
    return { dryRun: false, valid: ready.length, errors, preview, byRole, withEmail, created: ready.length, invites };
  });

  let emailed = 0;
  for (const roleKey of new Set(result.invites.map((i) => i.roleKey)))
    emailed += await emailInvites(auth, result.invites.filter((i) => i.roleKey === roleKey), roleKey);
  return c.json({ ...result, invites: undefined, invited: result.invites.length, emailed });
});

/**
 * Emails invitations after the import has committed, so a slow mail server never holds the
 * database transaction open. Returns how many were actually sent.
 */
async function emailInvites(auth: Parameters<typeof tenant>[0], invites: { email: string; fullName: string; url: string }[], roleKey: string) {
  const meta = await tenant(auth, (tx) => invitationMeta(tx, roleKey, auth.user.id));
  let sent = 0;
  for (const i of invites) if ((await sendInvitationWith(meta, { to: i.email, fullName: i.fullName, url: i.url })) === 'sent') sent++;
  return sent;
}
