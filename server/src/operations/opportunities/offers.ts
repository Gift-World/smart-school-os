import { Hono } from 'hono';
import { z } from 'zod';
import { withSystem, type Tx } from '../../core/db/client.js';
import { audit, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, isUniqueViolation, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { asJson, checkText, futureOrNull, needReady, opportunitiesReady, realSchools, SUPPORT_PERMS, tellSchool, TODAY, whoIs, whoText, zConsent, zDay, zLines } from './shared.js';

/** Scholarships and bursaries, and learners put forward for them by their own school. */
export const offerRoutes = new Hono<Env>();
const guard = (c: any) => requirePerm(c, ...SUPPORT_PERMS);

export const offerFields = {
  title: z.string().trim().min(3, 'Give it a short title').max(120),
  sponsorName: z.string().trim().min(2, 'Who is giving it?').max(120),
  sponsorKind: z.enum(['person', 'company', 'church', 'ngo', 'alumni', 'school']).default('school'),
  whoCanGet: z.string().trim().min(3, 'Who can get it?').max(500),
  value: z.string().trim().min(2, 'What does it pay for?').max(160),
  places: z.number({ invalid_type_error: 'Enter a number' }).int().min(1, 'At least 1').max(5000).nullish().transform((v) => v ?? null),
  requirements: zLines(12),
  deadline: zDay,
};
const offerSchema = z.object({ ...offerFields, listed: z.boolean().default(true), publish: z.boolean().default(false) });
export const offerTexts = (v: { title: string; sponsorName: string; whoCanGet: string; value: string; requirements: string[] }) => ({ title: v.title, sponsorName: v.sponsorName, whoCanGet: v.whoCanGet, value: v.value, requirements: v.requirements.join('; ') });

const OFFER_COLS = `o.id, o.title, o.sponsor_name as "sponsorName", o.sponsor_kind as "sponsorKind", o.who_can_get as "whoCanGet", o.value, o.places, o.requirements, o.deadline, o.status, o.listed,
  o.published_at as "publishedAt", o.taken_down_at as "takenDownAt", o.taken_down_reason as "takenDownReason", o.created_at as "createdAt"`;
export const OPEN_OFFER = `o.status = 'open' and o.taken_down_at is null and (o.deadline is null or o.deadline >= ${TODAY}) and i.status = 'active'`;

/** Open scholarships of every school, safe columns only. The sponsor's contacts never leave the school that runs it. */
export const openOffers = async (tx: Tx, where: string, params: unknown[] = []) =>
  (
    await tx.query<any>(
      `select o.id, o.title, o.sponsor_name as "sponsorName", o.sponsor_kind as "sponsorKind", o.who_can_get as "whoCanGet", o.value, o.places, o.requirements, o.deadline, o.institution_id as "institutionId",
         i.name as "schoolName", i.slug as "schoolSlug", i.region as county
       from support_offers o join institutions i on i.id = o.institution_id where ${OPEN_OFFER} and ${where} order by o.deadline nulls last, o.published_at desc limit 100`,
      params,
    )
  ).rows;

offerRoutes.get('/support/offers', async (c) => {
  const auth = guard(c);
  const own = await tenant(auth, async (tx) => {
    if (!(await opportunitiesReady(tx))) return null;
    const today = localDate();
    const mine = (
      await tx.query<any>(
        `select ${OFFER_COLS}, o.contact_name as "contactName", o.contact_phone as "contactPhone", o.contact_email as "contactEmail",
           (select count(*)::int from eduos_offer_nominations(o.id) x where x.status = 'sent') as waiting,
           (select count(*)::int from eduos_offer_nominations(o.id) x where x.status in ('accepted','agreed')) as accepted
         from support_offers o order by (o.status = 'proposed') desc, (o.status = 'open') desc, o.created_at desc limit 200`,
      )
    ).rows.map((o) => ({ ...o, state: o.takenDownAt ? 'taken_down' : o.status === 'open' && o.deadline && o.deadline < today ? 'ended' : o.status }));
    const nominated = (
      await tx.query<any>(
        `select n.id, n.offer_id as "offerId", n.status, n.reason, n.created_at as "createdAt", n.share_agreed_by as "shareAgreedBy", s.first_name || ' ' || s.last_name as learner, c.name as "className"
         from support_nominations n join students s on s.id = n.student_id left join classes c on c.id = s.class_id order by n.created_at desc limit 200`,
      )
    ).rows;
    return { mine, nominated };
  });
  if (!own) return c.json({ available: false, mine: [], others: [], nominated: [] });
  const { others, titles } = await withSystem(async (tx) => ({
    // A sample school still sees the other sample schools' scholarships, so the demo works everywhere.
    others: (await openOffers(tx, `o.institution_id <> $1 and o.listed and (${realSchools()} or (select me.is_demo from institutions me where me.id = $1))`, [auth.institutionId])).map(({ institutionId: _i, ...o }) => o),
    titles: own.nominated.length
      ? (await tx.query<{ id: string; title: string; school: string }>(`select o.id, o.title, i.name as school from support_offers o join institutions i on i.id = o.institution_id where o.id = any($1::uuid[])`, [own.nominated.map((n) => n.offerId)])).rows
      : [],
  }));
  const t = new Map(titles.map((x) => [x.id, x]));
  return c.json({ available: true, mine: own.mine, others, nominated: own.nominated.map((n) => ({ ...n, offerTitle: t.get(n.offerId)?.title ?? '', schoolName: t.get(n.offerId)?.school ?? '' })) });
});

async function saveOffer(tx: Tx, auth: TenantAuth, v: z.infer<typeof offerSchema>, id: string | null) {
  await needReady(tx);
  const old = id ? (await tx.query<any>(`select status, taken_down_at from support_offers where id = $1 for update`, [id])).rows[0] : null;
  if (id && !old) throw new HttpError(404, 'This scholarship was not found');
  if (old?.taken_down_at) throw new HttpError(409, 'Owlbrain took this post down, so it cannot be changed or published again. Contact Owlbrain support.');
  const open = v.publish || old?.status === 'open';
  if (open) {
    futureOrNull(v.deadline);
    await checkText(tx, offerTexts(v));
  }
  const status = open ? 'open' : (old?.status ?? 'draft');
  const vals = [v.title, v.sponsorName, v.sponsorKind, v.whoCanGet, v.value, v.places, v.requirements, v.deadline, v.listed, status];
  const oid = old
    ? (
        await tx.query<{ id: string }>(
          `update support_offers set title=$1, sponsor_name=$2, sponsor_kind=$3, who_can_get=$4, value=$5, places=$6, requirements=$7, deadline=$8, listed=$9, status=$10,
             published_at = case when $10::text = 'open' then coalesce(published_at, now()) else published_at end, updated_at = now() where id = $11 returning id`,
          [...vals, id],
        )
      ).rows[0].id
    : (
        await tx.query<{ id: string }>(
          `insert into support_offers (title, sponsor_name, sponsor_kind, who_can_get, value, places, requirements, deadline, listed, status, published_at, institution_id, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, case when $10::text = 'open' then now() end, $11, $12) returning id`,
          [...vals, auth.institutionId, auth.user.id],
        )
      ).rows[0].id;
  await audit(tx, auth, open && old?.status !== 'open' ? 'support_offer.published' : old ? 'support_offer.edited' : 'support_offer.created', 'support_offer', oid, { title: v.title });
  return { id: oid, status };
}
offerRoutes.post('/support/offers', async (c) => {
  const auth = guard(c);
  const input = await body(c, offerSchema);
  return c.json(await tenant(auth, (tx) => saveOffer(tx, auth, input, null)), 201);
});
offerRoutes.put('/support/offers/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, offerSchema);
  return c.json(await tenant(auth, (tx) => saveOffer(tx, auth, input, id)));
});
/** Closes an open one, or puts aside one a sponsor suggested. */
offerRoutes.post('/support/offers/:id/close', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needReady(tx);
    if (!(await tx.query(`update support_offers set status = 'closed', updated_at = now() where id = $1 and status <> 'closed' returning id`, [id])).rows.length) throw new HttpError(409, 'This scholarship is not open');
    await audit(tx, auth, 'support_offer.closed', 'support_offer', id);
  });
  return c.json({ ok: true });
});

// ───────────────────────── Learners put forward
/** For the school that runs the scholarship: anonymous until its yes and the guardian's yes. */
offerRoutes.get('/support/offers/:id/nominations', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  return c.json(
    await tenant(auth, async (tx) => {
      await needReady(tx);
      const rows = (await tx.query<any>(`select * from eduos_offer_nominations($1)`, [id])).rows;
      return rows.map((n) => ({ id: n.id, who: whoText('comprehensive', n.who_band, n.who_gender), county: n.county, reason: n.reason, status: n.status, createdAt: n.created_at, shared: asJson(n.shared) }));
    }),
  );
});

offerRoutes.post('/support/offers/:id/nominate', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ studentId: zUuid, reason: z.string().trim().min(3, 'Say why, in one or two sentences').max(600), consent: zConsent }));
  if (input.consent.on > localDate()) throw new HttpError(422, 'The day they agreed cannot be in the future', { 'consent.on': ['In the future'] });
  await tenant(auth, needReady);
  const offer = (await withSystem((tx) => openOffers(tx, `o.id = $1 and (o.listed or o.institution_id = $2)`, [id, auth.institutionId])))[0];
  if (!offer) throw new HttpError(409, 'This scholarship is closed');
  let nid: string;
  try {
    nid = await tenant(auth, async (tx) => {
      if (!(await tx.query(`select 1 from students where id = $1 and status = 'active'`, [input.studentId])).rows.length) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
      await checkText(tx, { reason: input.reason }, { studentId: input.studentId });
      const who = await whoIs(tx, input.studentId);
      const n = (
        await tx.query<{ id: string }>(
          `insert into support_nominations (institution_id, offer_id, student_id, who_band, who_gender, reason, consent_by, consent_relationship, consent_method, consent_on, consent_recorded_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
          [auth.institutionId, id, input.studentId, who.band, who.gender, input.reason, input.consent.by, input.consent.relationship, input.consent.method, input.consent.on, auth.user.id],
        )
      ).rows[0].id;
      await audit(tx, auth, 'nomination.sent', 'support_nomination', n, { offerId: id, studentId: input.studentId, consentBy: input.consent.by, consentMethod: input.consent.method, consentOn: input.consent.on });
      return n;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'This learner is already put forward for this scholarship', { studentId: ['Already put forward'] });
    throw e;
  }
  await tellSchool(offer.institutionId, SUPPORT_PERMS, {
    template: 'support_nomination', entity: 'support_nomination', entityId: nid, not: auth.user.id,
    body: `A school has put a learner forward for “${offer.title}”. No name is shown until you accept and the family agrees.`,
  });
  return c.json({ id: nid }, 201);
});

offerRoutes.post('/support/nominations/:id/answer', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const { yes } = await body(c, z.object({ yes: z.boolean() }));
  await tenant(auth, async (tx) => {
    await needReady(tx);
    const r = (await tx.query<{ r: string }>(`select eduos_answer_nomination($1, $2) as r`, [id, yes])).rows[0].r;
    if (r === 'full') throw new HttpError(409, 'Every place is taken. Add a place to the scholarship first.');
    if (r !== 'ok') throw new HttpError(404, 'Not found, or already answered');
    await audit(tx, auth, yes ? 'nomination.accepted' : 'nomination.declined', 'support_nomination', id);
  });
  const n = (await withSystem((tx) => tx.query<{ s: string; title: string }>(`select n.institution_id as s, o.title from support_nominations n join support_offers o on o.id = n.offer_id where n.id = $1`, [id]))).rows[0];
  await tellSchool(n.s, SUPPORT_PERMS, {
    template: 'support_nomination', entity: 'support_nomination', entityId: id, not: auth.user.id,
    body: yes ? `Good news: your learner was accepted for “${n.title}”. Ask the family if the name can be shared, then confirm it here.` : `Your learner was not chosen for “${n.title}” this time.`,
  });
  return c.json({ ok: true });
});

/** The learner's own school: the guardian agrees, and only now does the other school get a name. */
offerRoutes.post('/support/nominations/:id/share', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ by: zConsent.shape.by, method: zConsent.shape.method }));
  const offerId = await tenant(auth, async (tx) => {
    await needReady(tx);
    const n = (
      await tx.query<any>(
        `select n.status, n.offer_id, s.id as student_id, s.first_name || ' ' || s.last_name as learner, l.name as level, i.name as school, i.phone
         from support_nominations n join students s on s.id = n.student_id left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id join institutions i on i.id = n.institution_id
         where n.id = $1 for update of n`,
        [id],
      )
    ).rows[0];
    if (!n) throw new HttpError(404, 'Not found');
    if (n.status !== 'accepted') throw new HttpError(409, 'The other school has not accepted yet');
    await tx.query(`update support_nominations set status = 'agreed', share_agreed_by = $2, share_agreed_method = $3, share_agreed_at = now(), shared = $4 where id = $1`, [
      id, input.by, input.method, JSON.stringify({ learner: n.learner, level: n.level, school: n.school, schoolPhone: n.phone }),
    ]);
    await audit(tx, auth, 'nomination.name_shared', 'support_nomination', id, { studentId: n.student_id, agreedBy: input.by, method: input.method });
    return n.offer_id as string;
  });
  const o = (await withSystem((tx) => tx.query<{ s: string; title: string }>(`select institution_id as s, title from support_offers where id = $1`, [offerId]))).rows[0];
  await tellSchool(o.s, SUPPORT_PERMS, {
    template: 'support_nomination', entity: 'support_nomination', entityId: id, not: auth.user.id,
    body: `The family agreed. You can now see who was accepted for “${o.title}” and call the school.`,
  });
  return c.json({ ok: true });
});

/** The family said no, or the school changed its mind. Anything already shared is wiped. */
offerRoutes.post('/support/nominations/:id/withdraw', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needReady(tx);
    if (!(await tx.query(`update support_nominations set status = 'withdrawn', shared = null where id = $1 and status <> 'withdrawn' returning id`, [id])).rows.length) throw new HttpError(404, 'Not found');
    await audit(tx, auth, 'nomination.withdrawn', 'support_nomination', id);
  });
  return c.json({ ok: true });
});
