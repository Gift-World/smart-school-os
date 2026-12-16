import { Hono } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../core/db/client.js';
import { audit, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, query, zUuid } from '../../core/lib/http.js';
import { addDays, localDate } from '../../core/lib/time.js';
import { clearOldDrafts } from './documents.js';
import { fmtWhen, schoolOf } from './service.js';

/**
 * Places per level and intake year, and the waiting list. A place is taken by an offer that is
 * still open, an accepted or enrolled child, or an offer whose deposit has been paid. An offer past
 * its reply-by date gives its place back without anyone doing anything.
 */

/** False until migration 0035 is applied; the older admissions screens keep working. */
let ready = false;
export async function fasterReady(tx: Tx): Promise<boolean> {
  if (!ready) ready = (await tx.query<{ ok: boolean }>(`select to_regclass('transfer_packs') is not null as ok`)).rows[0].ok;
  return ready;
}
export async function needFaster(tx: Tx) {
  if (!(await fasterReady(tx))) throw new HttpError(503, 'This needs database update 0035.');
}

/**
 * Money held for application `a` that is not on a learner's account yet: a deposit recorded here,
 * or a paybill payment of at least the deposit made with the application number as the account.
 */
export const DEPOSIT_PAYMENT_SQL = `(exists (select 1 from admission_deposits d where d.payment_id = p.id and d.application_id = a.id)
  or (p.account_ref is not null and upper(regexp_replace(p.account_ref, '[^A-Za-z0-9]', '', 'g')) = replace(a.reference, '-', '')
      and p.amount >= coalesce((select s.deposit_amount from admission_settings s where s.institution_id = a.institution_id), 1)))`;
export const HELD_SQL = `exists (select 1 from payments p where p.institution_id = a.institution_id and p.status = 'unmatched' and ${DEPOSIT_PAYMENT_SQL})`;

/** Does application `a` take up a place today? `day` is a query parameter such as $2. */
export const takesPlace = (day: string) => `(a.status in ('accepted','enrolled')
  or (a.status = 'offered' and (a.offer_reply_by is null or a.offer_reply_by >= ${day}::date or ${HELD_SQL})))`;
export const expiredOffer = (day: string) => `(a.status = 'offered' and a.offer_reply_by < ${day}::date and not ${HELD_SQL})`;

export interface LevelPlaces {
  levelId: string;
  name: string;
  places: number | null;
  taken: number;
  waiting: number;
  /** null = no limit. Below zero when the school chose to go over. */
  left: number | null;
}

export async function levelPlaces(tx: Tx, year: number, levelIds?: string[]): Promise<LevelPlaces[]> {
  const rows = (
    await tx.query<any>(
      `select l.id as "levelId", l.name, pl.places,
         count(a.id) filter (where ${takesPlace('$2')})::int as taken, count(a.id) filter (where a.status = 'waitlisted')::int as waiting
       from levels l left join admission_places pl on pl.level_id = l.id and pl.intake_year = $1
       left join admission_applications a on a.level_id = l.id and a.intake_year = $1
       where $3::uuid[] is null or l.id = any($3::uuid[])
       group by l.id, l.name, l.sort_order, pl.places order by l.sort_order, l.name`,
      [year, localDate(), levelIds ?? null],
    )
  ).rows;
  return rows.map((r) => ({ ...r, left: r.places == null ? null : r.places - r.taken }));
}

/** What families see: places left after the waiting list has had its turn. */
export const openToNew = (l: LevelPlaces) => (l.left == null ? null : Math.max(0, l.left - l.waiting));

/**
 * Call before anything that makes `a` take a place, with the application row already locked.
 * Locks the level's places row, so two people cannot both give away the last one. Going over the
 * number is allowed only when the person confirmed it, and it is written to the audit log.
 */
export async function ensurePlace(tx: Tx, auth: TenantAuth, a: { id: string; level_id: string | null; level_name: string; intake_year: number }, over: boolean) {
  if (!a.level_id || !(await fasterReady(tx))) return;
  await tx.query(`insert into admission_places (institution_id, intake_year, level_id) values ($1,$2,$3) on conflict do nothing`, [auth.institutionId, a.intake_year, a.level_id]);
  const limit = (await tx.query<{ places: number | null }>(`select places from admission_places where intake_year = $1 and level_id = $2 for update`, [a.intake_year, a.level_id])).rows[0]?.places;
  if (limit == null) return;
  const mine = (await tx.query<{ ok: boolean }>(`select ${takesPlace('$2')} as ok from admission_applications a where a.id = $1`, [a.id, localDate()])).rows[0]?.ok;
  if (mine) return;
  const l = (await levelPlaces(tx, a.intake_year, [a.level_id]))[0];
  if ((l.left ?? 1) > 0) return;
  if (!over)
    throw new HttpError(409, `${a.level_name} is full: ${l.taken} of ${limit} places are taken. Add them to the waiting list, or confirm that you want to go over.`, { overPlaces: ['full'] });
  await audit(tx, auth, 'admission.over_places', 'admission_application', a.id, { level: a.level_name, places: limit, taken: l.taken });
}

export const placeRoutes = new Hono<Env>();

const yearNow = () => Number(localDate().slice(0, 4));
async function intakeYear(tx: Tx, asked?: number) {
  return asked ?? (await tx.query<{ y: number }>(`select intake_year as y from admission_settings`)).rows[0]?.y ?? yearNow() + 1;
}

/**
 * A rough guide from the "returning" round: seats in next year's level minus the learners moving
 * up into it (everyone in the level below who has not said no).
 */
async function returningHints(tx: Tx, year: number) {
  const round = (await tx.query<{ id: string }>(`select id from returning_rounds where for_year = $1`, [year])).rows[0];
  if (!round) return new Map<string, { seats: number; movingUp: number; from: string; free: number }>();
  const rows = (
    await tx.query<any>(
      `select l.id, l.name,
         (select coalesce(sum(c.capacity), 0)::int from classes c where c.level_id = l.id) as seats,
         (select count(*)::int from students s join classes c on c.id = s.class_id where c.level_id = l.id and s.status = 'active'
            and not exists (select 1 from returning_answers x where x.round_id = $1 and x.student_id = s.id and x.answer = 'no')) as staying,
         exists (select 1 from returning_rounds r where r.id = $1 and l.id = any(r.level_ids)) as asked
       from levels l order by l.sort_order, l.name`,
      [round.id],
    )
  ).rows;
  const out = new Map<string, { seats: number; movingUp: number; from: string; free: number }>();
  for (let i = 1; i < rows.length; i++) {
    const below = rows[i - 1];
    if (below.asked && rows[i].seats > 0) out.set(rows[i].id, { seats: rows[i].seats, movingUp: below.staying, from: below.name, free: Math.max(0, rows[i].seats - below.staying) });
  }
  return out;
}

placeRoutes.get('/admissions/places', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const q = query(c, z.object({ intakeYear: z.coerce.number().int().min(2000).max(2100).optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await fasterReady(tx))) return { available: false, levels: [] };
      const year = await intakeYear(tx, q.intakeYear);
      const open = (await tx.query<{ ids: string[] }>(`select level_ids as ids from admission_settings`)).rows[0]?.ids ?? [];
      const hints = await returningHints(tx, year);
      const levels = (await levelPlaces(tx, year)).map((l) => ({ ...l, open: open.includes(l.levelId), hint: hints.get(l.levelId) ?? null }));
      return { available: true, intakeYear: year, levels };
    }),
  );
});

placeRoutes.put('/admissions/places', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const input = await body(
    c,
    z.object({
      intakeYear: z.number().int().min(2000).max(2100),
      places: z.array(z.object({ levelId: zUuid, places: z.number({ invalid_type_error: 'Enter a number' }).int('Use whole numbers').min(0, 'Use 0 or more').max(5000, 'That looks too high').nullable() })).min(1).max(60),
    }),
  );
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const ids = input.places.map((p) => p.levelId);
    if ((await tx.query<{ n: number }>(`select count(*)::int as n from levels where id = any($1::uuid[])`, [ids])).rows[0].n !== new Set(ids).size) throw new HttpError(422, 'One of the grades no longer exists');
    for (const p of [...input.places].sort((a, b) => a.levelId.localeCompare(b.levelId)))
      await tx.query(
        `insert into admission_places (institution_id, intake_year, level_id, places, updated_by) values ($1,$2,$3,$4,$5)
         on conflict (institution_id, intake_year, level_id) do update set places = excluded.places, updated_by = excluded.updated_by, updated_at = now()`,
        [auth.institutionId, input.intakeYear, p.levelId, p.places, auth.user.id],
      );
    await audit(tx, auth, 'admissions.places_set', 'admission_settings', auth.institutionId, { intakeYear: input.intakeYear, places: input.places });
  });
  return c.json({ ok: true });
});

/** "What to do next": one short list for the top of the Admissions page. */
placeRoutes.get('/admissions/desk', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const q = query(c, z.object({ intakeYear: z.coerce.number().int().min(2000).max(2100).optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const school = await schoolOf(tx, auth.institutionId);
      const year = await intakeYear(tx, q.intakeYear);
      const today = localDate();
      const fresh = (await tx.query<{ n: number }>(`select count(*)::int as n from admission_applications where status = 'submitted' and intake_year = $1`, [year])).rows[0].n;
      const interviews = (
        await tx.query<any>(
          `select id, first_name || ' ' || last_name as name, interview_at as at, interview_location as place from admission_applications
           where status = 'interview_scheduled' and intake_year = $1 and (interview_at at time zone $2)::date = $3::date order by interview_at`,
          [year, school.timezone, today],
        )
      ).rows.map((r) => ({ ...r, when: fmtWhen(r.at, school.timezone) }));
      const base = { intakeYear: year, newToReview: fresh, interviewsToday: interviews };
      if (!(await fasterReady(tx))) return { available: false, ...base, offersEnding: [], offersExpired: [], freePlaces: [] };
      await clearOldDrafts(tx);
      const offers = (
        await tx.query<any>(
          `select a.id, a.first_name || ' ' || a.last_name as name, a.level_name as "levelName", a.offer_reply_by::text as "replyBy", ${expiredOffer('$2')} as expired
           from admission_applications a where a.status = 'offered' and a.intake_year = $1 and a.offer_reply_by <= $3::date and not ${HELD_SQL} order by a.offer_reply_by, a.created_at limit 50`,
          [year, today, addDays(today, 3)],
        )
      ).rows;
      const free = [];
      for (const l of await levelPlaces(tx, year)) {
        if (l.left == null || l.left <= 0 || !l.waiting) continue;
        const next = (
          await tx.query<any>(
            `select id, first_name as "firstName", first_name || ' ' || last_name as name, status_changed_at as since, guardian_name as "guardianName" from admission_applications
             where status = 'waitlisted' and intake_year = $1 and level_id = $2 order by status_changed_at, created_at, reference limit 1`,
            [year, l.levelId],
          )
        ).rows[0];
        if (next) free.push({ levelId: l.levelId, levelName: l.name, left: l.left, waiting: l.waiting, next });
      }
      const strip = ({ expired: _e, ...o }: any) => o;
      return { available: true, ...base, offersEnding: offers.filter((o) => !o.expired).map(strip), offersExpired: offers.filter((o) => o.expired).map(strip), freePlaces: free };
    }),
  );
});
