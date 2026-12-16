import { Hono } from 'hono';
import { z } from 'zod';
import { withTenant, type Tx } from '../../core/db/client.js';
import { requirePerm, tenant, audit, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid, isUniqueViolation } from '../../core/lib/http.js';
import { runWithLocale } from '../../core/locale/context.js';
import { localDate, addDays } from '../../core/lib/time.js';
import { appUrl, smsMoney } from '../../core/messaging/outbox.js';
import { rateLimit, clientIp } from '../../core/identity/security.js';
import { formatDocNo, reserveNumbers } from '../finance/ledger.js';
import { NEXT, STATUSES, STATUS_LABEL, schoolOf, notifyGuardian, defaultOfferLetter, fmtWhen, type School, type Status } from './service.js';
import { applicationSchema, insertApplication, isClosed, loadApp, publicSchool, setStatus, settingsOf, zText, type Settings } from './store.js';
import { ensurePlace, expiredOffer, fasterReady, HELD_SQL, levelPlaces, needFaster, openToNew, placeRoutes } from './places.js';
import { attachDrafts, documentRoutes, documentsOf } from './documents.js';
import { readsDocuments } from './document-reader.js';
import { applyDeposits, depositRoutes, depositsOf } from './deposits.js';
import { onEnrolTransfer, transferFor, transferRoutes } from './transfers.js';
import { returningRoutes } from './returning.js';

/**
 * Admissions: a public application form per school (/apply/:slug), and a staff pipeline from
 * "submitted" to "enrolled" with interviews, offer letters, guardian updates and one-click
 * enrolment into a class (learner + guardian + consents + the term's invoice).
 */
export const admissionRoutes = new Hono<Env>();
for (const r of [placeRoutes, documentRoutes, depositRoutes, transferRoutes, returningRoutes]) admissionRoutes.route('/', r);

// Many families share one address: the school's own Wi-Fi on open day, or a mobile network.
const applyByIp = rateLimit(40, 60 * 60_000);
const applyByPhone = rateLimit(5, 24 * 60 * 60_000);

// ───────────────────────── Public: apply
admissionRoutes.get('/public/admissions/:slug', async (c) => {
  const s = await publicSchool(c.req.param('slug'));
  const loc = { country: s.country, timezone: s.timezone, currency: s.currency, locale: s.locale };
  const data = await runWithLocale(loc, () =>
    withTenant({ institutionId: s.id, userId: '' }, async (tx) => {
      const st = await settingsOf(tx);
      const today = localDate();
      const school = { name: s.name, slug: s.slug, type: s.type, motto: s.motto, logoUrl: s.logoUrl, primaryColor: s.primaryColor, phone: s.phone, email: s.email, region: s.region, country: s.country };
      if (!st || isClosed(st, today)) return { open: false, school, intakeYear: st?.intake_year ?? null, closedOn: st?.closes_on && st.closes_on < today ? st.closes_on : null };
      const faster = await fasterReady(tx);
      const levels = faster
        ? (await levelPlaces(tx, st.intake_year, st.level_ids)).map((l) => ({ id: l.levelId, name: l.name, left: openToNew(l) }))
        : (await tx.query(`select id, name, null as left from levels where id = any($1::uuid[]) order by sort_order, name`, [st.level_ids])).rows;
      return {
        open: true,
        faster,
        readsDocuments: faster && readsDocuments(),
        school,
        intakeYear: st.intake_year,
        levels,
        programmes: st.programmes,
        requiredDocuments: st.required_documents,
        feeNote: st.fee_note,
        closesOn: st.closes_on,
        intro: st.intro,
      };
    }),
  );
  return c.json(data);
});

admissionRoutes.post('/public/admissions/:slug/apply', async (c) => {
  const s = await publicSchool(c.req.param('slug'));
  const loc = { country: s.country, timezone: s.timezone, currency: s.currency, locale: s.locale };
  // Phone numbers are validated for the school's country.
  const input = await runWithLocale(loc, () => body(c, applicationSchema));
  if (input.website) throw new HttpError(400, 'We could not accept this application. Please try again.');
  if (!applyByIp(clientIp(c))) throw new HttpError(429, 'Too many applications from this network. Please try again in an hour, or call the school.');
  if (!applyByPhone(`${s.id}|${input.guardian.phone}`)) throw new HttpError(429, 'We have several applications from this phone number today. Please call the school if you need to apply for more children.');
  const out = await runWithLocale(loc, () =>
    withTenant({ institutionId: s.id, userId: '' }, async (tx) => {
      const st = await settingsOf(tx);
      if (!st || isClosed(st, localDate())) throw new HttpError(403, `${s.name} is not taking applications online right now.`);
      if (!st.level_ids.includes(input.levelId)) throw new HttpError(422, 'Choose one of the open grades', { levelId: ['Not open for applications'] });
      if (st.programmes.length && (!input.programme || !st.programmes.includes(input.programme))) throw new HttpError(422, 'Choose a programme', { programme: ['Choose one of the listed programmes'] });
      const level = (await tx.query<{ name: string }>(`select name from levels where id = $1`, [input.levelId])).rows[0];
      if (!level) throw new HttpError(422, 'Choose a grade', { levelId: ['Not found'] });
      const app = await insertApplication(tx, s.id, input, { intakeYear: st.intake_year, levelName: level.name, source: 'online', userId: null });
      await attachDrafts(tx, input.draft, app.id);
      // A full grade still takes the form: the child goes straight onto the waiting list.
      const l = (await fasterReady(tx)) ? (await levelPlaces(tx, st.intake_year, [input.levelId]))[0] : null;
      const waitlisted = !!l && openToNew(l) === 0;
      if (waitlisted) {
        await tx.query(`update admission_applications set status = 'waitlisted' where id = $1`, [app.id]);
        await tx.query(`insert into admission_events (institution_id, application_id, kind, body, from_status, to_status) values ($1,$2,'status',$3,'submitted','waitlisted')`, [s.id, app.id, `${level.name} was full, so the child joined the waiting list`]);
      }
      const school = await schoolOf(tx, s.id);
      const row = await loadApp(tx, app.id);
      const sent = await notifyGuardian(tx, row, school, waitlisted ? 'waitlisted' : 'received', null);
      return { reference: app.reference, learner: input.firstName, level: level.name, programme: input.programme ?? null, intakeYear: st.intake_year, confirmationSent: sent.sms || sent.email, waitlisted };
    }),
  );
  return c.json(out, 201);
});

// ───────────────────────── Staff: settings
const guard = (c: any) => requirePerm(c, 'admissions.manage');

function programmeSuggestions(classNames: string[]) {
  // "Diploma in ICT · Level 6" → "Diploma in ICT"; "BSc Computer Science · Year 2" → "BSc Computer Science"
  return [...new Set(classNames.filter((n) => n.includes(' · ')).map((n) => n.split(' · ')[0]))].sort();
}

admissionRoutes.get('/admissions/settings', async (c) => {
  const auth = guard(c);
  const data = await tenant(auth, async (tx) => {
    const st = await settingsOf(tx);
    const inst = (await tx.query<{ slug: string; institution_type: string }>(`select slug, institution_type from institutions where id = $1`, [auth.institutionId])).rows[0];
    const levels = (await tx.query(`select id, name from levels order by sort_order, name`)).rows;
    const classes = (await tx.query<{ name: string }>(`select name from classes order by name`)).rows.map((r) => r.name);
    const year = Number(localDate().slice(0, 4));
    return {
      settings: st
        ? { isOpen: st.is_open, intakeYear: st.intake_year, levelIds: st.level_ids, programmes: st.programmes, requiredDocuments: st.required_documents, feeNote: st.fee_note, closesOn: st.closes_on, intro: st.intro, depositAmount: st.deposit_amount, depositNote: st.deposit_note }
        : { isOpen: false, intakeYear: year + 1, levelIds: [], programmes: [], requiredDocuments: ['Birth certificate', 'Latest report card'], feeNote: null, closesOn: null, intro: null, depositAmount: null, depositNote: null },
      faster: await fasterReady(tx),
      canDeposit: auth.modules.has('finance'),
      levels,
      programmeSuggestions: programmeSuggestions(classes),
      publicUrl: `${appUrl()}/apply/${inst.slug}`,
      applyPath: `/apply/${inst.slug}`,
    };
  });
  return c.json(data);
});

admissionRoutes.put('/admissions/settings', async (c) => {
  const auth = guard(c);
  const year = Number(localDate().slice(0, 4));
  const input = await body(
    c,
    z.object({
      isOpen: z.boolean(),
      intakeYear: z.coerce.number().int().min(year - 1).max(year + 3),
      levelIds: z.array(zUuid).max(40),
      programmes: z.array(z.string().trim().min(2).max(120)).max(60).default([]),
      requiredDocuments: z.array(z.string().trim().min(2).max(80)).max(15).default([]),
      feeNote: z.string().trim().max(300).nullable().optional(),
      closesOn: zDate.nullable().optional().or(z.literal('').transform(() => null)),
      intro: z.string().trim().max(600).nullable().optional(),
      depositAmount: z.number({ invalid_type_error: 'Enter an amount' }).int('Use whole shillings').min(1, 'Enter at least KSh 1, or leave it empty').max(250_000, 'M-Pesa allows up to KSh 250,000').nullable().optional(),
      depositNote: z.string().trim().max(300).nullable().optional(),
    }),
  );
  if (input.isOpen && !input.levelIds.length) throw new HttpError(422, 'Choose at least one grade to open for applications', { levelIds: ['Choose at least one'] });
  await tenant(auth, async (tx) => {
    const known = (await tx.query<{ n: number }>(`select count(*)::int as n from levels where id = any($1::uuid[])`, [input.levelIds])).rows[0].n;
    if (known !== new Set(input.levelIds).size) throw new HttpError(422, 'One of the grades no longer exists', { levelIds: ['Unknown grade'] });
    await tx.query(
      `insert into admission_settings (institution_id, is_open, intake_year, level_ids, programmes, required_documents, fee_note, closes_on, intro, updated_by, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
       on conflict (institution_id) do update set is_open = excluded.is_open, intake_year = excluded.intake_year, level_ids = excluded.level_ids, programmes = excluded.programmes,
         required_documents = excluded.required_documents, fee_note = excluded.fee_note, closes_on = excluded.closes_on, intro = excluded.intro, updated_by = excluded.updated_by, updated_at = now()`,
      [auth.institutionId, input.isOpen, input.intakeYear, [...new Set(input.levelIds)], input.programmes, input.requiredDocuments, input.feeNote || null, input.closesOn ?? null, input.intro || null, auth.user.id],
    );
    if (input.depositAmount !== undefined && auth.modules.has('finance') && (await fasterReady(tx)))
      await tx.query(`update admission_settings set deposit_amount = $2, deposit_note = $3 where institution_id = $1`, [auth.institutionId, input.depositAmount, input.depositNote || null]);
    await audit(tx, auth, input.isOpen ? 'admissions.opened' : 'admissions.closed', 'admission_settings', auth.institutionId, { intakeYear: input.intakeYear, levels: input.levelIds.length });
  });
  return c.json({ ok: true });
});

// ───────────────────────── Staff: pipeline
admissionRoutes.get('/admissions/applications', async (c) => {
  const auth = guard(c);
  const q = query(c, z.object({ status: z.enum(STATUSES).optional(), levelId: zUuid.optional(), q: z.string().trim().max(60).optional(), intakeYear: z.coerce.number().int().optional() }));
  const rows = await tenant(auth, async (tx) => {
    const params: unknown[] = [];
    const where: string[] = ['true'];
    const add = (sql: string, v: unknown) => (params.push(v), where.push(sql.replaceAll('$?', `$${params.length}`)));
    if (q.status) add('a.status = $?', q.status);
    if (q.levelId) add('a.level_id = $?', q.levelId);
    if (q.intakeYear) add('a.intake_year = $?', q.intakeYear);
    if (q.q) add(`(lower(a.first_name || ' ' || a.last_name) like $? or lower(a.reference) like $? or a.guardian_phone like $? or lower(a.guardian_name) like $?)`, `%${q.q.toLowerCase()}%`);
    const faster = await fasterReady(tx);
    if (faster) params.push(localDate());
    const extra = faster
      ? `, a.offer_reply_by::text as "replyBy", ${expiredOffer(`$${params.length}`)} as "offerExpired", (a.status in ('offered','accepted') and ${HELD_SQL}) as "depositPaid",
           (select count(*)::int from admission_documents d where d.application_id = a.id) as "photoCount"`
      : '';
    return (
      await tx.query(
        `select a.id, a.reference, a.intake_year as "intakeYear", a.level_id as "levelId", a.level_name as "levelName", a.programme, a.first_name as "firstName", a.last_name as "lastName",
           a.gender, a.guardian_name as "guardianName", a.guardian_phone as "guardianPhone", a.status, a.source, a.created_at as "createdAt", a.status_changed_at as "statusChangedAt",
           a.interview_at as "interviewAt", a.interview_location as "interviewLocation", a.student_id as "studentId", a.previous_school as "previousSchool",
           (extract(epoch from now() - a.status_changed_at) / 86400)::int as "daysInStage",
           (select count(*)::int from admission_events e where e.application_id = a.id and e.kind = 'note') as "noteCount"${extra}
         from admission_applications a where ${where.join(' and ')}
         order by case a.status when 'interview_scheduled' then 0 else 1 end, a.interview_at nulls last, a.created_at desc limit 1000`,
        params,
      )
    ).rows;
  });
  return c.json(rows);
});

admissionRoutes.post('/admissions/applications', async (c) => {
  const auth = guard(c);
  const input = await body(c, applicationSchema.omit({ website: true }).extend({ intakeYear: z.coerce.number().int().optional() }));
  const out = await tenant(auth, async (tx) => {
    const st = await settingsOf(tx);
    const level = (await tx.query<{ name: string }>(`select name from levels where id = $1`, [input.levelId])).rows[0];
    if (!level) throw new HttpError(422, 'Choose a grade', { levelId: ['Not found'] });
    const intakeYear = input.intakeYear ?? st?.intake_year ?? Number(localDate().slice(0, 4)) + 1;
    const app = await insertApplication(tx, auth.institutionId, { ...input, website: undefined }, { intakeYear, levelName: level.name, source: 'walk_in', userId: auth.user.id });
    await audit(tx, auth, 'admission.created', 'admission_application', app.id, { reference: app.reference });
    return app;
  });
  return c.json(out, 201);
});

admissionRoutes.get('/admissions/applications/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const a = await loadApp(tx, id);
    const school = await schoolOf(tx, auth.institutionId);
    const st = await settingsOf(tx);
    const faster = await fasterReady(tx);
    const expired = faster && !!(await tx.query<{ x: boolean }>(`select ${expiredOffer('$2')} as x from admission_applications a where a.id = $1`, [id, localDate()])).rows[0]?.x;
    const place = faster && a.level_id ? (await levelPlaces(tx, a.intake_year, [a.level_id]))[0] : null;
    const events = (
      await tx.query(
        `select e.id, e.kind, e.body, e.from_status as "fromStatus", e.to_status as "toStatus", e.created_at as "createdAt", u.full_name as "author"
         from admission_events e left join users u on u.id = e.author_user_id where e.application_id = $1 order by e.created_at desc`,
        [id],
      )
    ).rows;
    const messages = (
      await tx.query(`select id, channel, to_address as "to", body, status, created_at as "createdAt" from notifications where entity = 'admission_application' and entity_id = $1 order by created_at desc limit 50`, [id])
    ).rows;
    const classes = (
      await tx.query(
        `select c.id, c.name, c.level_id = $1 as "matchesLevel", c.capacity, (select count(*)::int from students s where s.class_id = c.id and s.status = 'active') as learners
         from classes c order by (c.level_id = $1) desc, c.name`,
        [a.level_id],
      )
    ).rows;
    const student = a.student_id
      ? (await tx.query(`select id, admission_no as "admissionNo", first_name || ' ' || last_name as name from students where id = $1`, [a.student_id])).rows[0] ?? null
      : null;
    return {
      id: a.id, reference: a.reference, intakeYear: a.intake_year, levelId: a.level_id, levelName: a.level_name, programme: a.programme,
      firstName: a.first_name, lastName: a.last_name, otherNames: a.other_names, gender: a.gender, dateOfBirth: a.date_of_birth,
      previousSchool: a.previous_school, previousLevel: a.previous_level,
      guardian: { fullName: a.guardian_name, phone: a.guardian_phone, email: a.guardian_email, relationship: a.guardian_relationship },
      documents: a.documents, consents: a.consents, note: a.applicant_note, source: a.source, status: a.status, statusLabel: STATUS_LABEL[a.status as Status],
      statusChangedAt: a.status_changed_at, decidedAt: a.decided_at, createdAt: a.created_at,
      interview: a.interview_at ? { at: a.interview_at, label: fmtWhen(a.interview_at, school.timezone), location: a.interview_location, panel: a.interview_panel } : null,
      offerText: a.offer_text, offeredAt: a.offered_at, enrolledAt: a.enrolled_at, student,
      next: NEXT[a.status as Status],
      canMessage: !!a.consents?.sms_notifications,
      requiredDocuments: st?.required_documents ?? [],
      feeNote: st?.fee_note ?? null,
      school: { name: school.name, phone: school.phone, email: school.email },
      events, messages, classes,
      feeStructure: await matchingStructure(tx, a.level_id),
      faster,
      replyBy: a.offer_reply_by ?? null,
      offerExpired: expired,
      place: place?.places != null ? { places: place.places, taken: place.taken, left: place.left } : null,
      photos: await documentsOf(tx, id),
      deposits: await depositsOf(tx, id),
      depositAmount: st?.deposit_amount ?? null,
      canDeposit: faster && auth.modules.has('finance'),
      transfer: await transferFor(tx, a.transfer_pack_id),
    };
  });
  return c.json(data);
});

admissionRoutes.post('/admissions/applications/:id/status', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ status: z.enum(STATUSES), note: zText(1000), notify: z.boolean().default(true), overPlaces: z.boolean().default(false) }));
  if (input.status === 'enrolled') throw new HttpError(422, 'Use Enrol to create the learner record');
  if (input.status === 'interview_scheduled') throw new HttpError(422, 'Use Schedule interview to set a date and time');
  const out = await tenant(auth, async (tx) => {
    const a = await loadApp(tx, id, { lock: true });
    const school = await schoolOf(tx, auth.institutionId);
    const st = await settingsOf(tx);
    const offer = input.status === 'offered' && a.status !== 'offered';
    if (offer || input.status === 'accepted') await ensurePlace(tx, auth, a as any, input.overPlaces);
    if (offer) {
      // The standard letter, with today's reply date (an older offer's letter would name an old date).
      a.offer_text = offerLetter(a, school, st, auth, defaultReplyBy());
      await tx.query(`update admission_applications set offer_text = $2, offered_at = now() where id = $1`, [id, a.offer_text]);
      await setReplyBy(tx, id, defaultReplyBy());
    }
    await setStatus(tx, auth, a, input.status, input.note ?? `Moved to ${STATUS_LABEL[input.status].toLowerCase()}`);
    if (a.status === 'offered' && input.status !== 'offered') await setReplyBy(tx, id, null);
    const sent = input.notify ? await notifyGuardian(tx, a, school, input.status, auth.user.id, { docs: [], ...(offer ? await offerExtras(tx, school, st, defaultReplyBy()) : {}) }) : null;
    return { ok: true, status: input.status, notified: sent };
  });
  return c.json(out);
});

/** Two weeks from today in the school's calendar. */
const defaultReplyBy = () => addDays(localDate(), 14);
/** "18 December 2026", as written in the letter. */
const longDate = (d: string) => new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

async function setReplyBy(tx: Tx, id: string, date: string | null) {
  if (await fasterReady(tx)) await tx.query(`update admission_applications set offer_reply_by = $2 where id = $1`, [id, date]);
}
async function currencyOf(tx: Tx, institutionId: string) {
  return (await tx.query<{ currency: string }>(`select currency from institutions where id = $1`, [institutionId])).rows[0].currency;
}
function offerLetter(a: any, school: School, st: Settings | null, auth: TenantAuth, replyBy: string) {
  const deposit = st?.deposit_amount ? `A deposit of KSh ${st.deposit_amount.toLocaleString('en-KE')} holds the place and is counted as part of the school fees.` : null;
  return defaultOfferLetter(a, school, { signatory: auth.user.fullName, title: auth.activeRole?.name ?? 'Admissions', feeNote: [deposit, st?.fee_note].filter(Boolean).join(' '), docs: st?.required_documents ?? [], replyBy: longDate(replyBy) });
}
/** What the offer SMS adds: the date, and where to pay the deposit that holds the place. */
async function offerExtras(tx: Tx, school: School, st: Settings | null, replyBy: string | null) {
  if (!(await fasterReady(tx))) return {};
  return {
    replyBy: replyBy ? longDate(replyBy) : null,
    deposit: st?.deposit_amount ? `Pay the ${smsMoney(st.deposit_amount, await currencyOf(tx, school.id))} deposit to hold the place: ${appUrl()}/apply/${school.slug}/status` : null,
  };
}

/** More time to answer an offer (or less). An offer that had ended takes a place again if one is free. */
admissionRoutes.put('/admissions/applications/:id/reply-by', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ replyBy: zDate, overPlaces: z.boolean().default(false) }));
  if (input.replyBy < localDate()) throw new HttpError(422, 'Choose a date that is not in the past', { replyBy: ['In the past'] });
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const a = await loadApp(tx, id, { lock: true });
    if (a.status !== 'offered') throw new HttpError(409, 'There is no open offer to change');
    await ensurePlace(tx, auth, a as any, input.overPlaces);
    await setReplyBy(tx, id, input.replyBy);
    if (a.offer_text && a.offer_reply_by) await tx.query(`update admission_applications set offer_text = replace(offer_text, $2, $3) where id = $1`, [id, longDate(a.offer_reply_by), longDate(input.replyBy)]);
    await tx.query(`insert into admission_events (institution_id, application_id, kind, body, author_user_id) values ($1,$2,'offer',$3,$4)`, [auth.institutionId, id, `Reply date moved to ${longDate(input.replyBy)}`, auth.user.id]);
    await audit(tx, auth, 'admission.reply_by_changed', 'admission_application', id, { from: a.offer_reply_by, to: input.replyBy });
  });
  return c.json({ ok: true });
});

admissionRoutes.post('/admissions/applications/:id/interview', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(
    c,
    z.object({
      at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Choose a date and time'),
      location: zText(120),
      panel: zText(300),
      notify: z.boolean().default(true),
    }),
  );
  const out = await tenant(auth, async (tx) => {
    const a = await loadApp(tx, id);
    const school = await schoolOf(tx, auth.institutionId);
    const at = (await tx.query<{ at: string; past: boolean }>(`select ($1::timestamp at time zone $2) as at, ($1::timestamp at time zone $2) < now() - interval '1 day' as past`, [input.at.replace('T', ' '), school.timezone])).rows[0];
    if (at.past) throw new HttpError(422, 'Choose a date that is not in the past', { at: ['In the past'] });
    const allowed = NEXT[a.status as Status] ?? [];
    if (!allowed.includes('interview_scheduled')) throw new HttpError(409, `An application that is ${STATUS_LABEL[a.status as Status].toLowerCase()} cannot be invited to an interview`);
    await tx.query(`update admission_applications set interview_at = $2, interview_location = $3, interview_panel = $4 where id = $1`, [id, at.at, input.location ?? null, input.panel ?? null]);
    const label = fmtWhen(at.at, school.timezone);
    const rescheduled = a.status === 'interview_scheduled';
    await setStatus(tx, auth, a, 'interview_scheduled', `${rescheduled ? 'Interview moved to' : 'Interview set for'} ${label}${input.location ? ` · ${input.location}` : ''}${input.panel ? ` · Panel: ${input.panel}` : ''}`, 'interview');
    const st = await settingsOf(tx);
    const sent = input.notify ? await notifyGuardian(tx, { ...a, interview_at: at.at, interview_location: input.location ?? null }, school, 'interview_scheduled', auth.user.id, { docs: st?.required_documents ?? [] }) : null;
    return { ok: true, interviewAt: at.at, label, notified: sent };
  });
  return c.json(out);
});

/** Drafts the offer letter (GET) or makes the offer with the (edited) letter (POST). */
admissionRoutes.get('/admissions/applications/:id/offer-draft', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const text = await tenant(auth, async (tx) => {
    const a = await loadApp(tx, id);
    if (a.offer_text && ['offered', 'accepted', 'enrolled'].includes(a.status)) return { text: a.offer_text, replyBy: a.offer_reply_by ?? null };
    const school = await schoolOf(tx, auth.institutionId);
    return { text: offerLetter(a, school, await settingsOf(tx), auth, defaultReplyBy()), replyBy: defaultReplyBy() };
  });
  return c.json(text);
});

admissionRoutes.post('/admissions/applications/:id/offer', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ offerText: z.string().trim().min(40, 'Write the offer letter').max(6000), notify: z.boolean().default(true), replyBy: zDate.optional(), overPlaces: z.boolean().default(false) }));
  if (input.replyBy && input.replyBy < localDate()) throw new HttpError(422, 'Choose a date that is not in the past', { replyBy: ['In the past'] });
  const out = await tenant(auth, async (tx) => {
    const a = await loadApp(tx, id, { lock: true });
    const school = await schoolOf(tx, auth.institutionId);
    if (a.status === 'offered') {
      // Editing the letter of an offer already made.
      if (input.replyBy && input.replyBy !== a.offer_reply_by) {
        await ensurePlace(tx, auth, a as any, input.overPlaces);
        await setReplyBy(tx, id, input.replyBy);
      }
      await tx.query(`update admission_applications set offer_text = $2 where id = $1`, [id, input.offerText]);
      await tx.query(`insert into admission_events (institution_id, application_id, kind, body, author_user_id) values ($1,$2,'offer','Offer letter updated',$3)`, [auth.institutionId, id, auth.user.id]);
      return { ok: true, notified: null };
    }
    const by = input.replyBy ?? defaultReplyBy();
    await ensurePlace(tx, auth, a as any, input.overPlaces);
    await tx.query(`update admission_applications set offer_text = $2, offered_at = now() where id = $1`, [id, input.offerText]);
    await setStatus(tx, auth, a, 'offered', 'Offer of a place made', 'offer');
    await setReplyBy(tx, id, by);
    const sent = input.notify ? await notifyGuardian(tx, { ...a, offer_text: input.offerText }, school, 'offered', auth.user.id, await offerExtras(tx, school, await settingsOf(tx), by)) : null;
    return { ok: true, notified: sent };
  });
  return c.json(out);
});

admissionRoutes.post('/admissions/applications/:id/notes', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ body: z.string().trim().min(1, 'Write a note').max(2000) }));
  await tenant(auth, async (tx) => {
    await loadApp(tx, id);
    await tx.query(`insert into admission_events (institution_id, application_id, kind, body, author_user_id) values ($1,$2,'note',$3,$4)`, [auth.institutionId, id, input.body, auth.user.id]);
  });
  return c.json({ ok: true }, 201);
});

admissionRoutes.post('/admissions/applications/:id/message', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ body: z.string().trim().min(5, 'Write the message').max(450) }));
  const out = await tenant(auth, async (tx) => {
    const a = await loadApp(tx, id);
    const school = await schoolOf(tx, auth.institutionId);
    const sent = await notifyGuardian(tx, a, school, 'custom', auth.user.id, { custom: input.body });
    if (sent.skipped) throw new HttpError(409, `${sent.skipped}. Call them on ${a.guardian_phone} instead.`);
    await tx.query(`insert into admission_events (institution_id, application_id, kind, body, author_user_id) values ($1,$2,'message',$3,$4)`, [auth.institutionId, id, input.body, auth.user.id]);
    return { ok: true, ...sent };
  });
  return c.json(out);
});

// ───────────────────────── Enrol
async function matchingStructure(tx: Tx, levelId: string | null) {
  const fs = (
    await tx.query<any>(
      `select fs.id, fs.name, fs.due_date as "dueDate", coalesce((select sum(amount)::float8 from fee_structure_items i where i.fee_structure_id = fs.id), 0) as total
       from fee_structures fs join academic_periods p on p.id = fs.academic_period_id
       where p.is_current and (fs.level_id = $1 or fs.level_id is null) order by (fs.level_id is null), fs.created_at desc limit 1`,
      [levelId],
    )
  ).rows[0];
  return fs ?? null;
}

admissionRoutes.post('/admissions/applications/:id/enrol', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(
    c,
    z.object({
      classId: zUuid,
      admissionNo: z.string().trim().max(20).optional().or(z.literal('').transform(() => undefined)),
      createInvoice: z.boolean().default(true),
      notify: z.boolean().default(true),
      overPlaces: z.boolean().default(false),
    }),
  );
  try {
    const out = await tenant(auth, async (tx) => {
      const a = await loadApp(tx, id, { lock: true });
      if (a.student_id) throw new HttpError(409, 'This applicant is already enrolled');
      if (!(NEXT[a.status as Status] ?? []).includes('enrolled')) throw new HttpError(409, 'Make an offer first: only offered or accepted applicants can be enrolled');
      await ensurePlace(tx, auth, a as any, input.overPlaces);
      const cls = (await tx.query<{ id: string; level_id: string; name: string }>('select id, level_id, name from classes where id = $1', [input.classId])).rows[0];
      if (!cls) throw new HttpError(422, 'Choose a class', { classId: ['Not found'] });
      let admissionNo = input.admissionNo;
      if (!admissionNo) {
        const n = (await tx.query<{ n: number }>(`select coalesce(max(nullif(regexp_replace(admission_no, '\\D', '', 'g'), '')::bigint), 0) + 1 as n from students where admission_no ~ '^[0-9]+$'`)).rows[0].n;
        admissionNo = String(n).padStart(4, '0');
      }
      const s = (
        await tx.query<{ id: string }>(
          `insert into students (institution_id, admission_no, first_name, last_name, other_names, gender, date_of_birth, class_id) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [auth.institutionId, admissionNo, a.first_name, a.last_name, a.other_names ?? null, a.gender, a.date_of_birth ?? null, cls.id],
        )
      ).rows[0];
      // Re-use a guardian already on file with the same phone (siblings).
      let guardian = (await tx.query<{ id: string }>('select id from guardians where phone = $1 order by created_at limit 1', [a.guardian_phone])).rows[0];
      const reusedGuardian = !!guardian;
      if (!guardian)
        guardian = (
          await tx.query<{ id: string }>(`insert into guardians (institution_id, full_name, phone, email, relationship) values ($1,$2,$3,$4,$5) returning id`, [
            auth.institutionId, a.guardian_name, a.guardian_phone, a.guardian_email ?? null, a.guardian_relationship,
          ])
        ).rows[0];
      await tx.query(`insert into student_guardians (institution_id, student_id, guardian_id, is_primary) values ($1,$2,$3,true)`, [auth.institutionId, s.id, guardian.id]);
      const consents = { core_records: true, parent_portal: !!a.consents?.parent_portal, sms_notifications: !!a.consents?.sms_notifications, photos: !!a.consents?.photos };
      for (const [purpose, granted] of Object.entries(consents))
        await tx.query(`insert into consents (institution_id, student_id, guardian_id, purpose, granted, recorded_by) values ($1,$2,$3,$4,$5,$6)`, [auth.institutionId, s.id, guardian.id, purpose, granted, auth.user.id]);

      await onEnrolTransfer(tx, auth, a.transfer_pack_id, s.id, a.guardian_phone);

      let invoice: { id: string; invoiceNo: string; amount: number; name: string } | null = null;
      let invoiceNote: string | null = null;
      if (input.createInvoice) {
        const fs = auth.modules.has('finance') ? await matchingStructure(tx, cls.level_id) : null;
        if (!auth.modules.has('finance')) invoiceNote = 'Fees are not part of this plan, so no invoice was created';
        else if (!fs) invoiceNote = `No fee structure for ${cls.name} this term yet, so no invoice was created`;
        else if (!(fs.total > 0)) invoiceNote = 'The matching fee structure has no amounts yet, so no invoice was created';
        else {
          const issuedOn = localDate();
          const year = Number(issuedOn.slice(0, 4));
          const invoiceNo = formatDocNo('INV', year, await reserveNumbers(tx, auth.institutionId, 'invoice', year));
          const inv = (
            await tx.query<{ id: string }>(
              `insert into invoices (institution_id, student_id, fee_structure_id, invoice_no, description, amount, issued_on, due_date, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
              [auth.institutionId, s.id, fs.id, invoiceNo, fs.name, fs.total, issuedOn, fs.dueDate && fs.dueDate > issuedOn ? fs.dueDate : addDays(issuedOn, 14), auth.user.id],
            )
          ).rows[0];
          await tx.query(
            `insert into invoice_lines (institution_id, invoice_id, name, amount, sort_order) select institution_id, $2, name, amount, sort_order from fee_structure_items where fee_structure_id = $1`,
            [fs.id, inv.id],
          );
          invoice = { id: inv.id, invoiceNo, amount: fs.total, name: fs.name };
        }
      }
      await tx.query(`update admission_applications set student_id = $2, enrolled_at = now() where id = $1`, [id, s.id]);
      // After the invoice, so the receipt shows what is still owed.
      const deposits = await applyDeposits(tx, auth, id, s.id, a.reference, input.notify);
      await setStatus(tx, auth, a, 'enrolled', `Enrolled in ${cls.name}, admission number ${admissionNo}${invoice ? ` · invoice ${invoice.invoiceNo}` : ''}${deposits.map((d) => ` · deposit of KSh ${d.amount.toLocaleString('en-KE')} added to fees, receipt ${d.receiptNo}`).join('')}`, 'enrolled', { studentId: s.id });
      await audit(tx, auth, 'student.registered', 'student', s.id, { admissionNo, classId: cls.id, fromApplication: a.reference });
      const school = await schoolOf(tx, auth.institutionId);
      const sent = input.notify ? await notifyGuardian(tx, a, school, 'enrolled', auth.user.id, { admissionNo }) : null;
      return { ok: true, studentId: s.id, admissionNo, className: cls.name, guardianReused: reusedGuardian, invoice, invoiceNote, deposits, notified: sent };
    });
    return c.json(out, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That admission number is already in use', { admissionNo: ['Already used'] });
    throw e;
  }
});

// ───────────────────────── Stats
admissionRoutes.get('/admissions/stats', async (c) => {
  const auth = guard(c);
  const q = query(c, z.object({ intakeYear: z.coerce.number().int().optional() }));
  const data = await tenant(auth, async (tx) => {
    const st = await settingsOf(tx);
    const years = (await tx.query<{ y: number }>(`select distinct intake_year as y from admission_applications order by 1 desc`)).rows.map((r) => r.y);
    const year = q.intakeYear ?? st?.intake_year ?? years[0] ?? Number(localDate().slice(0, 4)) + 1;
    const rows = (await tx.query<{ level: string; status: Status; n: number }>(`select level_name as level, status, count(*)::int as n from admission_applications where intake_year = $1 group by 1, 2`, [year])).rows;
    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
    const levels = new Map<string, { level: string; total: number; byStatus: Record<string, number> }>();
    for (const r of rows) {
      byStatus[r.status] += r.n;
      const l = levels.get(r.level) ?? { level: r.level, total: 0, byStatus: {} };
      l.total += r.n;
      l.byStatus[r.status] = (l.byStatus[r.status] ?? 0) + r.n;
      levels.set(r.level, l);
    }
    const total = rows.reduce((a, r) => a + r.n, 0);
    const placed = byStatus.accepted + byStatus.enrolled;
    const offeredEver = byStatus.offered + placed;
    const timing = (
      await tx.query<{ avg: number | null; median: number | null }>(
        `select avg(extract(epoch from decided_at - created_at) / 86400)::float8 as avg,
           percentile_cont(0.5) within group (order by extract(epoch from decided_at - created_at) / 86400)::float8 as median
         from admission_applications where intake_year = $1 and decided_at is not null`,
        [year],
      )
    ).rows[0];
    const week = (
      await tx.query<{ interviews: number; fresh: number; waiting: number }>(
        `select count(*) filter (where status = 'interview_scheduled' and interview_at between now() - interval '12 hours' and now() + interval '7 days')::int as interviews,
           count(*) filter (where created_at > now() - interval '7 days')::int as fresh,
           count(*) filter (where status = 'submitted' and created_at < now() - interval '7 days')::int as waiting
         from admission_applications where intake_year = $1`,
        [year],
      )
    ).rows[0];
    const levelOrder = (await tx.query<{ name: string }>(`select name from levels order by sort_order, name`)).rows.map((r) => r.name);
    return {
      intakeYear: year,
      years: [...new Set([year, ...years])].sort((a, b) => b - a),
      open: !!st && !isClosed(st, localDate()),
      total,
      byStatus,
      byLevel: [...levels.values()].sort((a, b) => levelOrder.indexOf(a.level) - levelOrder.indexOf(b.level)),
      conversionRate: total ? Math.round((100 * placed) / total) : null,
      offerAcceptanceRate: offeredEver ? Math.round((100 * placed) / offeredEver) : null,
      avgDaysToDecision: timing.avg == null ? null : Math.round(timing.avg * 10) / 10,
      medianDaysToDecision: timing.median == null ? null : Math.round(timing.median * 10) / 10,
      interviewsThisWeek: week.interviews,
      newThisWeek: week.fresh,
      waitingOverAWeek: week.waiting,
    };
  });
  return c.json(data);
});
