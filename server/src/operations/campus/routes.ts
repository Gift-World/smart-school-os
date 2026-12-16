import { Hono } from 'hono';
import { learnerAccess, type LearnerAccess } from '../people/access.js';
import { z } from 'zod';
import { requirePerm, requireTenant, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid, forbidden, isUniqueViolation } from '../../core/lib/http.js';
import { addDays, localDate, tz } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import { notifyGuardian } from './notify.js';
import { mealsToday } from './meals.js';

/**
 * Campus operations: transport, meals & kitchen, gate & visitors, sick bay and library.
 * Every handler runs in the caller's tenant transaction (RLS), checks a permission key,
 * and writes an audit row for each change.
 */
export const campusRoutes = new Hono<Env>();

const rows = async <T = any>(tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows;
const one = async <T = any>(tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0] as T | undefined;
const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const zOptText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : null));
const zIdLast4 = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z]{4}$/, 'Only the last 4 characters of the ID')
  .optional()
  .or(z.literal('').transform(() => undefined));
const hhmm = (d: Date | string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz() }).format(new Date(d));
const learnerName = `s.first_name || ' ' || s.last_name`;
const CAMPUS_PICKER = ['transport.manage', 'gate.operate', 'health.manage', 'library.manage', 'meals.manage'] as const;

// ═════════════════════════════ Lookups shared by every campus screen
campusRoutes.get('/campus/learners', async (c) => {
  const auth = requirePerm(c, ...CAMPUS_PICKER);
  const q = query(c, z.object({ q: z.string().trim().max(60).optional() }));
  const term = q.q ?? '';
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select s.id, ${learnerName} as name, s.admission_no as "admissionNo", c.name as "className"
       from students s left join classes c on c.id = s.class_id
       where s.status = 'active' and ($1 = '' or (${learnerName}) ilike '%' || $1 || '%' or s.admission_no ilike $1 || '%')
       order by s.first_name, s.last_name limit 20`,
      [term],
    ),
  );
  return c.json(data);
});

campusRoutes.get('/campus/staff', async (c) => {
  const auth = requirePerm(c, 'transport.manage', 'gate.operate', 'library.manage');
  const q = query(c, z.object({ q: z.string().trim().max(60).optional() }));
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select st.id, st.full_name as name, st.job_title as "jobTitle", st.phone,
         exists (select 1 from memberships m join roles r on r.id = m.role_id where m.user_id = st.user_id and r.key = 'driver' and m.status = 'active') as "isDriver"
       from staff st where st.status <> 'exited' and ($1 = '' or st.full_name ilike '%' || $1 || '%')
       order by 5 desc, st.full_name limit 40`,
      [q.q ?? ''],
    ),
  );
  return c.json(data);
});

// ═════════════════════════════ Transport
async function routeDriver(tx: Tx, routeId: string) {
  return one<{ id: string; name: string; vehicle_id: string | null; driver_staff_id: string | null; reg_no: string | null }>(
    tx,
    `select r.id, r.name, r.vehicle_id, v.driver_staff_id, v.reg_no from transport_routes r left join transport_vehicles v on v.id = r.vehicle_id where r.id = $1`,
    [routeId],
  );
}

/** Today's trip summary for each route (expected riders, boarded, dropped, absent). */
async function tripsOn(tx: Tx, date: string, routeIds?: string[]) {
  return rows(
    tx,
    `select t.id, t.route_id as "routeId", t.direction, t.status, t.started_at as "startedAt", t.finished_at as "finishedAt",
       d.full_name as "driverName",
       (select count(*)::int from transport_riders tr where tr.route_id = t.route_id and (case when t.direction = 'morning' then tr.morning else tr.evening end)) as expected,
       (select count(*)::int from transport_trip_marks m where m.trip_id = t.id and m.boarded_at is not null) as boarded,
       (select count(*)::int from transport_trip_marks m where m.trip_id = t.id and m.dropped_at is not null) as dropped,
       (select count(*)::int from transport_trip_marks m where m.trip_id = t.id and m.absent) as absent
     from transport_trips t left join staff d on d.id = t.driver_staff_id
     where t.date = $1 and ($2::uuid[] is null or t.route_id = any($2::uuid[]))`,
    [date, routeIds ?? null],
  );
}

campusRoutes.get('/transport', async (c) => {
  const auth = requirePerm(c, 'transport.view', 'transport.manage', 'transport.operate');
  const data = await tenant(auth, async (tx) => {
    const today = localDate();
    const vehicles = await rows(
      tx,
      `select v.id, v.reg_no as "regNo", v.name, v.capacity, v.active, v.driver_staff_id as "driverStaffId", s.full_name as "driverName", s.phone as "driverPhone"
       from transport_vehicles v left join staff s on s.id = v.driver_staff_id order by v.reg_no`,
    );
    const routes = await rows(
      tx,
      `select r.id, r.name, r.active, r.vehicle_id as "vehicleId", v.reg_no as "regNo", v.capacity, s.full_name as "driverName", v.driver_staff_id as "driverStaffId",
         (select count(*)::int from transport_riders tr where tr.route_id = r.id) as riders,
         (select count(*)::int from transport_riders tr where tr.route_id = r.id and tr.morning) as "morningRiders",
         (select count(*)::int from transport_riders tr where tr.route_id = r.id and tr.evening) as "eveningRiders",
         (select count(*)::int from transport_riders tr where tr.route_id = r.id and tr.stop_id is null) as "withoutStop"
       from transport_routes r left join transport_vehicles v on v.id = r.vehicle_id left join staff s on s.id = v.driver_staff_id order by r.name`,
    );
    const stops = await rows(
      tx,
      `select id, route_id as "routeId", name, sort_order as "sortOrder", to_char(morning_at, 'HH24:MI') as "morningAt", to_char(evening_at, 'HH24:MI') as "eveningAt"
       from transport_stops order by route_id, sort_order`,
    );
    for (const r of routes) r.stops = stops.filter((s) => s.routeId === r.id);
    const trips = await tripsOn(tx, today);
    const capacityWarnings = routes
      .filter((r) => r.capacity && Math.max(r.morningRiders, r.eveningRiders) > r.capacity)
      .map((r) => ({ routeId: r.id, name: r.name, regNo: r.regNo, capacity: r.capacity, riders: Math.max(r.morningRiders, r.eveningRiders) }));
    const withoutStop = await rows(
      tx,
      `select s.id as "studentId", ${learnerName} as name, c.name as "className", r.name as "routeName", r.id as "routeId"
       from transport_riders tr join students s on s.id = tr.student_id left join classes c on c.id = s.class_id join transport_routes r on r.id = tr.route_id
       where tr.stop_id is null order by r.name, s.first_name`,
    );
    return {
      today,
      vehicles,
      routes,
      trips,
      capacityWarnings,
      withoutStop,
      myStaffId: await myStaffId(tx, auth),
      canManage: can(auth, 'transport.manage'),
      canOperate: can(auth, 'transport.operate'),
    };
  });
  return c.json(data);
});

const zVehicle = z.object({
  regNo: z.string().trim().min(3, 'Enter the registration number').max(20).transform((s) => s.toUpperCase()),
  name: zOptText(60),
  capacity: z.coerce.number().int().min(1, 'At least 1 seat').max(120),
  driverStaffId: zUuid.nullable().optional(),
  active: z.boolean().optional(),
});

campusRoutes.post('/transport/vehicles', async (c) => {
  const auth = requirePerm(c, 'transport.manage');
  const input = await body(c, zVehicle);
  try {
    const row = await tenant(auth, async (tx) => {
      const v = await one(
        tx,
        `insert into transport_vehicles (institution_id, reg_no, name, capacity, driver_staff_id) values ($1,$2,$3,$4,$5) returning id`,
        [auth.institutionId, input.regNo, input.name, input.capacity, input.driverStaffId ?? null],
      );
      await audit(tx, auth, 'transport.vehicle_added', 'transport_vehicle', v.id, { regNo: input.regNo });
      return v;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That vehicle is already registered', { regNo: ['Already registered'] });
    throw e;
  }
});

campusRoutes.patch('/transport/vehicles/:id', async (c) => {
  const auth = requirePerm(c, 'transport.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, zVehicle.partial());
  await tenant(auth, async (tx) => {
    const r = await tx.query(
      `update transport_vehicles set reg_no = coalesce($2, reg_no), name = case when $3::boolean then $4 else name end, capacity = coalesce($5, capacity),
         driver_staff_id = case when $6::boolean then $7::uuid else driver_staff_id end, active = coalesce($8, active) where id = $1`,
      [id, input.regNo ?? null, input.name !== undefined, input.name ?? null, input.capacity ?? null, input.driverStaffId !== undefined, input.driverStaffId ?? null, input.active ?? null],
    );
    if (!r.affectedRows) throw new HttpError(404, 'Vehicle not found');
    await audit(tx, auth, 'transport.vehicle_updated', 'transport_vehicle', id, input);
  });
  return c.json({ ok: true });
});

const zStop = z.object({ id: zUuid.optional(), name: z.string().trim().min(1, 'Name the stop').max(60), morningAt: zTime.nullable().optional(), eveningAt: zTime.nullable().optional() });
const zRoute = z.object({
  name: z.string().trim().min(2, 'Name the route').max(60),
  vehicleId: zUuid.nullable().optional(),
  active: z.boolean().optional(),
  stops: z.array(zStop).max(40).default([]),
});

async function saveStops(tx: Tx, auth: TenantAuth, routeId: string, stops: z.infer<typeof zStop>[]) {
  const existing = new Set((await rows<{ id: string }>(tx, 'select id from transport_stops where route_id = $1', [routeId])).map((r) => r.id));
  const keep = new Set(stops.filter((s) => s.id && existing.has(s.id)).map((s) => s.id!));
  const removed = [...existing].filter((id) => !keep.has(id));
  if (removed.length) await tx.query('delete from transport_stops where id = any($1::uuid[])', [removed]);
  for (const [i, s] of stops.entries()) {
    if (s.id && keep.has(s.id))
      await tx.query('update transport_stops set name=$2, sort_order=$3, morning_at=$4, evening_at=$5 where id=$1', [s.id, s.name, i + 1, s.morningAt ?? null, s.eveningAt ?? null]);
    else
      await tx.query('insert into transport_stops (institution_id, route_id, name, sort_order, morning_at, evening_at) values ($1,$2,$3,$4,$5,$6)', [
        auth.institutionId, routeId, s.name, i + 1, s.morningAt ?? null, s.eveningAt ?? null,
      ]);
  }
}

campusRoutes.post('/transport/routes', async (c) => {
  const auth = requirePerm(c, 'transport.manage');
  const input = await body(c, zRoute);
  try {
    const row = await tenant(auth, async (tx) => {
      const r = await one(tx, `insert into transport_routes (institution_id, name, vehicle_id) values ($1,$2,$3) returning id`, [auth.institutionId, input.name, input.vehicleId ?? null]);
      await saveStops(tx, auth, r.id, input.stops);
      await audit(tx, auth, 'transport.route_added', 'transport_route', r.id, { name: input.name, stops: input.stops.length });
      return r;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A route with that name already exists', { name: ['Already used'] });
    throw e;
  }
});

campusRoutes.put('/transport/routes/:id', async (c) => {
  const auth = requirePerm(c, 'transport.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, zRoute);
  await tenant(auth, async (tx) => {
    const r = await tx.query(`update transport_routes set name = $2, vehicle_id = $3, active = coalesce($4, active) where id = $1`, [id, input.name, input.vehicleId ?? null, input.active ?? null]);
    if (!r.affectedRows) throw new HttpError(404, 'Route not found');
    await saveStops(tx, auth, id, input.stops);
    await audit(tx, auth, 'transport.route_updated', 'transport_route', id, { name: input.name, stops: input.stops.length });
  });
  return c.json({ ok: true });
});

campusRoutes.get('/transport/routes/:id/riders', async (c) => {
  const auth = requirePerm(c, 'transport.view', 'transport.manage', 'transport.operate');
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select s.id as "studentId", ${learnerName} as name, s.admission_no as "admissionNo", c.name as "className", tr.stop_id as "stopId", st.name as "stopName",
         tr.morning, tr.evening
       from transport_riders tr join students s on s.id = tr.student_id left join classes c on c.id = s.class_id left join transport_stops st on st.id = tr.stop_id
       where tr.route_id = $1 order by st.sort_order nulls first, s.first_name`,
      [id],
    ),
  );
  return c.json(data);
});

campusRoutes.put('/transport/riders', async (c) => {
  const auth = requirePerm(c, 'transport.manage');
  const input = await body(c, z.object({ studentId: zUuid, routeId: zUuid, stopId: zUuid.nullable().optional(), morning: z.boolean().default(true), evening: z.boolean().default(true) }));
  await tenant(auth, async (tx) => {
    if (input.stopId) {
      const ok = await one(tx, 'select 1 from transport_stops where id = $1 and route_id = $2', [input.stopId, input.routeId]);
      if (!ok) throw new HttpError(422, 'That stop is not on this route', { stopId: ['Pick a stop on this route'] });
    }
    if (!(await one(tx, `select 1 from students where id = $1`, [input.studentId]))) throw new HttpError(404, 'Learner not found');
    await tx.query(
      `insert into transport_riders (institution_id, student_id, route_id, stop_id, morning, evening) values ($1,$2,$3,$4,$5,$6)
       on conflict (student_id) do update set route_id = excluded.route_id, stop_id = excluded.stop_id, morning = excluded.morning, evening = excluded.evening`,
      [auth.institutionId, input.studentId, input.routeId, input.stopId ?? null, input.morning, input.evening],
    );
    await audit(tx, auth, 'transport.rider_assigned', 'student', input.studentId, input);
  });
  return c.json({ ok: true });
});

campusRoutes.delete('/transport/riders/:studentId', async (c) => {
  const auth = requirePerm(c, 'transport.manage');
  const id = zUuid.parse(c.req.param('studentId'));
  await tenant(auth, async (tx) => {
    await tx.query('delete from transport_riders where student_id = $1', [id]);
    await audit(tx, auth, 'transport.rider_removed', 'student', id);
  });
  return c.json({ ok: true });
});

/** Routes the signed-in driver runs, with today's trips. Managers without a vehicle get every route. */
async function myRoutes(tx: Tx, auth: TenantAuth) {
  const staffId = await myStaffId(tx, auth);
  const all = can(auth, 'transport.manage');
  const routes = await rows(
    tx,
    `select r.id, r.name, v.reg_no as "regNo", v.capacity,
       (select count(*)::int from transport_riders tr where tr.route_id = r.id and tr.morning) as "morningRiders",
       (select count(*)::int from transport_riders tr where tr.route_id = r.id and tr.evening) as "eveningRiders",
       (select to_char(min(morning_at), 'HH24:MI') from transport_stops st where st.route_id = r.id) as "morningStart",
       (select to_char(min(evening_at), 'HH24:MI') from transport_stops st where st.route_id = r.id) as "eveningStart"
     from transport_routes r left join transport_vehicles v on v.id = r.vehicle_id
     where r.active and (v.driver_staff_id = $1 or ($2 and $1::uuid is null)) order by r.name`,
    [staffId, all && !staffId],
  );
  const trips = routes.length ? await tripsOn(tx, localDate(), routes.map((r) => r.id)) : [];
  for (const r of routes) {
    r.morning = trips.find((t) => t.routeId === r.id && t.direction === 'morning') ?? null;
    r.evening = trips.find((t) => t.routeId === r.id && t.direction === 'evening') ?? null;
  }
  return routes;
}

campusRoutes.get('/transport/my', async (c) => {
  const auth = requirePerm(c, 'transport.operate', 'transport.manage');
  return c.json(await tenant(auth, async (tx) => ({ today: localDate(), routes: await myRoutes(tx, auth) })));
});

async function loadTrip(tx: Tx, id: string) {
  const t = await one(
    tx,
    `select t.id, t.route_id as "routeId", r.name as "routeName", t.date::text as date, t.direction, t.status, t.started_at as "startedAt", t.finished_at as "finishedAt",
       t.driver_staff_id as "driverStaffId", d.full_name as "driverName", v.reg_no as "regNo"
     from transport_trips t join transport_routes r on r.id = t.route_id left join staff d on d.id = t.driver_staff_id left join transport_vehicles v on v.id = t.vehicle_id
     where t.id = $1`,
    [id],
  );
  if (!t) throw new HttpError(404, 'Trip not found');
  return t;
}

/** Drivers may only act on their own trips; transport managers on any. */
async function assertTripAccess(tx: Tx, auth: TenantAuth, trip: { driverStaffId: string | null }) {
  if (can(auth, 'transport.manage')) return;
  if (!can(auth, 'transport.operate')) throw forbidden();
  const me = await myStaffId(tx, auth);
  if (!me || trip.driverStaffId !== me) throw forbidden('This is another driver’s trip');
}

campusRoutes.post('/transport/trips', async (c) => {
  const auth = requirePerm(c, 'transport.operate', 'transport.manage');
  const input = await body(c, z.object({ routeId: zUuid, direction: z.enum(['morning', 'evening']) }));
  const trip = await tenant(auth, async (tx) => {
    const route = await routeDriver(tx, input.routeId);
    if (!route) throw new HttpError(404, 'Route not found');
    await assertTripAccess(tx, auth, { driverStaffId: route.driver_staff_id });
    const today = localDate();
    const existing = await one<{ id: string }>(tx, 'select id from transport_trips where route_id = $1 and date = $2 and direction = $3', [input.routeId, today, input.direction]);
    if (existing) return loadTrip(tx, existing.id);
    const t = await one<{ id: string }>(
      tx,
      `insert into transport_trips (institution_id, route_id, date, direction, vehicle_id, driver_staff_id) values ($1,$2,$3,$4,$5,$6) returning id`,
      [auth.institutionId, input.routeId, today, input.direction, route.vehicle_id, route.driver_staff_id ?? (await myStaffId(tx, auth))],
    );
    await audit(tx, auth, 'transport.trip_started', 'transport_trip', t!.id, { route: route.name, direction: input.direction });
    return loadTrip(tx, t!.id);
  });
  return c.json(trip, 201);
});

campusRoutes.get('/transport/trips/:id', async (c) => {
  const auth = requirePerm(c, 'transport.view', 'transport.manage', 'transport.operate');
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const trip = await loadTrip(tx, id);
    const riders = await rows(
      tx,
      `select s.id as "studentId", ${learnerName} as name, c.name as "className", st.id as "stopId", st.name as "stopName", st.sort_order as "stopOrder",
         to_char(case when $2 = 'morning' then st.morning_at else st.evening_at end, 'HH24:MI') as "stopTime",
         m.boarded_at as "boardedAt", m.dropped_at as "droppedAt", coalesce(m.absent, false) as absent
       from transport_riders tr join students s on s.id = tr.student_id left join classes c on c.id = s.class_id
       left join transport_stops st on st.id = tr.stop_id
       left join transport_trip_marks m on m.trip_id = $1 and m.student_id = s.id
       where tr.route_id = $3 and (case when $2 = 'morning' then tr.morning else tr.evening end)
       order by case when $2 = 'morning' then st.sort_order else -st.sort_order end nulls last, s.first_name`,
      [id, trip.direction, trip.routeId],
    );
    const me = await myStaffId(tx, auth);
    return { trip, riders, canMark: can(auth, 'transport.manage') || (can(auth, 'transport.operate') && !!me && me === trip.driverStaffId) };
  });
  return c.json(data);
});

campusRoutes.post('/transport/trips/:id/marks', async (c) => {
  const auth = requirePerm(c, 'transport.operate', 'transport.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ studentId: zUuid, status: z.enum(['boarded', 'dropped', 'absent', 'clear']), notify: z.boolean().default(true) }));
  const result = await tenant(auth, async (tx) => {
    const trip = await loadTrip(tx, id);
    await assertTripAccess(tx, auth, trip);
    if (trip.status === 'completed') throw new HttpError(409, 'This trip is finished. Ask the transport manager to correct it.');
    const rider = await one(
      tx,
      `select ${learnerName} as name, s.first_name, st.name as stop from transport_riders tr join students s on s.id = tr.student_id left join transport_stops st on st.id = tr.stop_id
       where tr.student_id = $1 and tr.route_id = $2`,
      [input.studentId, trip.routeId],
    );
    if (!rider) throw new HttpError(422, 'This learner is not on this route');
    if (input.status === 'clear') {
      await tx.query('delete from transport_trip_marks where trip_id = $1 and student_id = $2', [id, input.studentId]);
    } else {
      const sets = {
        boarded: 'boarded_at = coalesce(transport_trip_marks.boarded_at, now()), absent = false',
        dropped: 'dropped_at = coalesce(transport_trip_marks.dropped_at, now()), boarded_at = coalesce(transport_trip_marks.boarded_at, now()), absent = false',
        absent: 'absent = true, boarded_at = null, dropped_at = null',
      }[input.status];
      await tx.query(
        `insert into transport_trip_marks (institution_id, trip_id, student_id, boarded_at, dropped_at, absent, updated_by)
         values ($1,$2,$3, case when $4 in ('boarded','dropped') then now() end, case when $4 = 'dropped' then now() end, $4 = 'absent', $5)
         on conflict (trip_id, student_id) do update set ${sets}, updated_by = excluded.updated_by, updated_at = now()`,
        [auth.institutionId, id, input.studentId, input.status, auth.user.id],
      );
    }
    let sms: { queued: boolean; reason?: string } = { queued: false, reason: 'not_requested' };
    if (input.notify && (input.status === 'boarded' || input.status === 'dropped')) {
      const at = hhmm(new Date());
      const bus = trip.regNo ? ` (${trip.regNo})` : '';
      const text =
        input.status === 'boarded'
          ? `{school}: {learner} boarded the school bus${bus} at ${at}.`
          : trip.direction === 'evening'
            ? `{school}: {learner} was dropped off${rider.stop ? ` at ${rider.stop}` : ''} at ${at}.`
            : `{school}: {learner} arrived at school on the bus${bus} at ${at}.`;
      sms = await notifyGuardian(tx, auth, {
        studentId: input.studentId,
        template: input.status === 'boarded' ? 'transport_boarded' : 'transport_dropped',
        entity: input.status === 'boarded' ? 'transport_boarded' : 'transport_dropped',
        entityId: `${id}:${input.studentId}`,
        text,
      });
    }
    await audit(tx, auth, `transport.rider_${input.status}`, 'transport_trip', id, { studentId: input.studentId });
    const mark = await one(tx, `select boarded_at as "boardedAt", dropped_at as "droppedAt", absent from transport_trip_marks where trip_id = $1 and student_id = $2`, [id, input.studentId]);
    return { studentId: input.studentId, boardedAt: mark?.boardedAt ?? null, droppedAt: mark?.droppedAt ?? null, absent: mark?.absent ?? false, sms };
  });
  return c.json(result);
});

campusRoutes.post('/transport/trips/:id/finish', async (c) => {
  const auth = requirePerm(c, 'transport.operate', 'transport.manage');
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const trip = await loadTrip(tx, id);
    await assertTripAccess(tx, auth, trip);
    const pending = await one<{ n: number }>(
      tx,
      `select count(*)::int as n from transport_riders tr left join transport_trip_marks m on m.trip_id = $1 and m.student_id = tr.student_id
       where tr.route_id = $2 and (case when $3 = 'morning' then tr.morning else tr.evening end) and (m.id is null or (not m.absent and m.dropped_at is null))`,
      [id, trip.routeId, trip.direction],
    );
    await tx.query(`update transport_trips set status = 'completed', finished_at = coalesce(finished_at, now()) where id = $1`, [id]);
    await audit(tx, auth, 'transport.trip_finished', 'transport_trip', id, { notDroppedOrMarked: pending?.n ?? 0 });
    return { ok: true, unaccounted: pending?.n ?? 0 };
  });
  return c.json(data);
});

// ═════════════════════════════ Meals & kitchen
const MEALS = ['breakfast', 'tea', 'lunch', 'supper'] as const;

campusRoutes.get('/meals/today', async (c) => {
  const auth = requirePerm(c, 'meals.view', 'meals.manage');
  const data = await tenant(auth, (tx) => mealsToday(tx, { withConditions: can(auth, 'health.manage') }));
  return c.json({ ...data, canManage: can(auth, 'meals.manage') });
});

campusRoutes.get('/meals/menu', async (c) => {
  const auth = requirePerm(c, 'meals.view', 'meals.manage');
  const data = await tenant(auth, (tx) => rows(tx, `select weekday, meal, dish from meal_menu order by weekday, array_position(array['breakfast','tea','lunch','supper'], meal)`));
  return c.json(data);
});

campusRoutes.put('/meals/menu', async (c) => {
  const auth = requirePerm(c, 'meals.manage');
  const input = await body(c, z.object({ items: z.array(z.object({ weekday: z.number().int().min(1).max(7), meal: z.enum(MEALS), dish: z.string().trim().max(120) })).max(28) }));
  await tenant(auth, async (tx) => {
    await tx.query('delete from meal_menu where institution_id = $1', [auth.institutionId]);
    for (const i of input.items.filter((x) => x.dish))
      await tx.query(`insert into meal_menu (institution_id, weekday, meal, dish) values ($1,$2,$3,$4) on conflict (institution_id, weekday, meal) do update set dish = excluded.dish`, [
        auth.institutionId, i.weekday, i.meal, i.dish,
      ]);
    await audit(tx, auth, 'meals.menu_updated', 'institution', auth.institutionId, { items: input.items.length });
  });
  return c.json({ ok: true });
});

campusRoutes.post('/meals/served', async (c) => {
  const auth = requirePerm(c, 'meals.manage');
  const input = await body(c, z.object({ meal: z.enum(MEALS), served: z.coerce.number().int().min(0).max(20000), note: zOptText(200), date: zDate.optional() }));
  const date = input.date ?? localDate();
  if (date > localDate()) throw new HttpError(422, 'You can only log meals already served');
  await tenant(auth, async (tx) => {
    await tx.query(
      `insert into meals_served (institution_id, date, meal, served, note, recorded_by) values ($1,$2,$3,$4,$5,$6)
       on conflict (institution_id, date, meal) do update set served = excluded.served, note = excluded.note, recorded_by = excluded.recorded_by, recorded_at = now()`,
      [auth.institutionId, date, input.meal, input.served, input.note, auth.user.id],
    );
    await audit(tx, auth, 'meals.served_logged', 'institution', auth.institutionId, { date, meal: input.meal, served: input.served });
  });
  return c.json({ ok: true });
});

campusRoutes.get('/meals/served', async (c) => {
  const auth = requirePerm(c, 'meals.view', 'meals.manage');
  const data = await tenant(auth, (tx) =>
    rows(tx, `select date::text as date, meal, served, note, recorded_at as "recordedAt" from meals_served where date >= $1 order by date desc, meal`, [addDays(localDate(), -14)]),
  );
  return c.json(data);
});

campusRoutes.get('/meals/stock', async (c) => {
  const auth = requirePerm(c, 'meals.view', 'meals.manage');
  const data = await tenant(auth, (tx) =>
    rows(tx, `select id, name, unit, quantity::float as quantity, reorder_level::float as "reorderLevel", quantity <= reorder_level as low, updated_at as "updatedAt" from kitchen_stock order by quantity <= reorder_level desc, name`),
  );
  return c.json(data);
});

campusRoutes.post('/meals/stock', async (c) => {
  const auth = requirePerm(c, 'meals.manage');
  const input = await body(c, z.object({ name: z.string().trim().min(2, 'Name the item').max(60), unit: z.string().trim().min(1).max(20).default('kg'), quantity: z.coerce.number().min(0).max(1e6), reorderLevel: z.coerce.number().min(0).max(1e6).default(0) }));
  try {
    const row = await tenant(auth, async (tx) => {
      const r = await one(tx, `insert into kitchen_stock (institution_id, name, unit, quantity, reorder_level, updated_by) values ($1,$2,$3,$4,$5,$6) returning id`, [
        auth.institutionId, input.name, input.unit, input.quantity, input.reorderLevel, auth.user.id,
      ]);
      await audit(tx, auth, 'meals.stock_added', 'kitchen_stock', r.id, input);
      return r;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That item is already in stock', { name: ['Already listed'] });
    throw e;
  }
});

campusRoutes.patch('/meals/stock/:id', async (c) => {
  const auth = requirePerm(c, 'meals.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ quantity: z.coerce.number().min(0).max(1e6).optional(), adjust: z.coerce.number().min(-1e6).max(1e6).optional(), reorderLevel: z.coerce.number().min(0).max(1e6).optional() }));
  const row = await tenant(auth, async (tx) => {
    const r = await one(
      tx,
      `update kitchen_stock set quantity = greatest(0, coalesce($2, quantity) + coalesce($3, 0)), reorder_level = coalesce($4, reorder_level), updated_by = $5, updated_at = now()
       where id = $1 returning quantity::float as quantity, quantity <= reorder_level as low`,
      [id, input.quantity ?? null, input.adjust ?? null, input.reorderLevel ?? null, auth.user.id],
    );
    if (!r) throw new HttpError(404, 'Item not found');
    await audit(tx, auth, 'meals.stock_updated', 'kitchen_stock', id, input);
    return r;
  });
  return c.json(row);
});

// ═════════════════════════════ Learner health notes (nurse + kitchen)
campusRoutes.get('/health/notes', async (c) => {
  const auth = requirePerm(c, 'health.manage', 'meals.view', 'meals.manage');
  const full = can(auth, 'health.manage');
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select s.id as "studentId", ${learnerName} as name, c.name as "className", h.allergies, h.diet, h.diet_notes as "dietNotes", h.severe,
         ${full ? 'h.conditions' : 'null'} as conditions, h.updated_at as "updatedAt"
       from learner_health h join students s on s.id = h.student_id left join classes c on c.id = s.class_id
       where s.status = 'active' order by h.severe desc, c.name, s.first_name`,
    ),
  );
  return c.json(data);
});

campusRoutes.put('/health/notes/:studentId', async (c) => {
  const auth = requirePerm(c, 'health.manage', 'meals.manage');
  const id = zUuid.parse(c.req.param('studentId'));
  const input = await body(
    c,
    z.object({
      conditions: zOptText(500),
      allergies: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
      diet: z.enum(['none', 'vegetarian', 'vegan', 'halal', 'no_pork', 'gluten_free', 'lactose_free', 'other']).default('none'),
      dietNotes: zOptText(200),
      severe: z.boolean().default(false),
    }),
  );
  const nurse = can(auth, 'health.manage');
  await tenant(auth, async (tx) => {
    if (!(await one(tx, 'select 1 from students where id = $1', [id]))) throw new HttpError(404, 'Learner not found');
    const allergies = [...new Set(input.allergies.map((a) => a.toLowerCase()))];
    await tx.query(
      `insert into learner_health (institution_id, student_id, conditions, allergies, diet, diet_notes, severe, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (student_id) do update set conditions = case when $9 then excluded.conditions else learner_health.conditions end,
         allergies = excluded.allergies, diet = excluded.diet, diet_notes = excluded.diet_notes, severe = excluded.severe, updated_by = excluded.updated_by, updated_at = now()`,
      [auth.institutionId, id, nurse ? input.conditions : null, allergies, input.diet, input.dietNotes, input.severe, auth.user.id, nurse],
    );
    await audit(tx, auth, 'health.notes_updated', 'student', id, { allergies: allergies.length, diet: input.diet });
  });
  return c.json({ ok: true });
});

// ═════════════════════════════ Sick bay
const FREQUENT_VISITS = 3;
const FREQUENT_DAYS = 14;

campusRoutes.get('/health/today', async (c) => {
  const auth = requirePerm(c, 'health.manage');
  const data = await tenant(auth, async (tx) => {
    const today = localDate();
    const visits = await rows(
      tx,
      `select v.id, v.student_id as "studentId", ${learnerName} as name, c.name as "className", v.visited_at as "visitedAt", v.complaint, v.temperature::float as temperature,
         v.action, v.outcome, (v.visited_at at time zone $2)::date::text as date,
         (select count(*)::int from sickbay_visits x where x.student_id = v.student_id and x.visited_at >= now() - interval '${FREQUENT_DAYS} days') as "recentVisits"
       from sickbay_visits v join students s on s.id = v.student_id left join classes c on c.id = s.class_id
       where v.visited_at >= ($1::date - 6)::timestamp at time zone $2 order by v.visited_at desc`,
      [today, tz()],
    );
    const frequent = await rows(
      tx,
      `select s.id as "studentId", ${learnerName} as name, c.name as "className", count(*)::int as visits, max(v.visited_at) as "lastVisit"
       from sickbay_visits v join students s on s.id = v.student_id left join classes c on c.id = s.class_id
       where v.visited_at >= now() - interval '${FREQUENT_DAYS} days' group by 1,2,3 having count(*) >= ${FREQUENT_VISITS} order by 4 desc`,
    );
    const todays = visits.filter((v) => v.date === today);
    return {
      today,
      visits,
      todayCount: todays.length,
      sentHomeToday: todays.filter((v) => v.outcome === 'sent_home').length,
      restingNow: todays.filter((v) => v.outcome === 'resting').length,
      weekCount: visits.length,
      frequent,
      frequentRule: { visits: FREQUENT_VISITS, days: FREQUENT_DAYS },
    };
  });
  return c.json(data);
});

const OUTCOME_TEXT: Record<string, string> = { sent_home: 'is being sent home', referred: 'has been referred to a clinic' };

async function sickBaySms(tx: Tx, auth: TenantAuth, visit: { id: string; studentId: string; complaint: string; temperature: number | null; outcome: string; visitedAt: string | Date }) {
  const what = OUTCOME_TEXT[visit.outcome];
  if (!what) return { queued: false, reason: 'not_needed' };
  const temp = visit.temperature ? ` (temperature ${visit.temperature}C)` : '';
  return notifyGuardian(tx, auth, {
    studentId: visit.studentId,
    template: 'sickbay_sent_home',
    entity: 'sickbay_visit',
    entityId: visit.id,
    text: `{school} sick bay: {learner} was seen at ${hhmm(visit.visitedAt)} for ${visit.complaint.slice(0, 60)}${temp} and ${what}. Please arrange collection or call the school.`,
  });
}

const zVisit = z.object({
  studentId: zUuid,
  complaint: z.string().trim().min(2, 'What is wrong?').max(200),
  temperature: z.coerce.number().min(30).max(45).nullable().optional(),
  action: zOptText(300),
  outcome: z.enum(['back_to_class', 'resting', 'sent_home', 'referred']).default('back_to_class'),
  notify: z.boolean().default(true),
});

campusRoutes.post('/health/visits', async (c) => {
  const auth = requirePerm(c, 'health.manage');
  const input = await body(c, zVisit);
  const data = await tenant(auth, async (tx) => {
    if (!(await one(tx, 'select 1 from students where id = $1', [input.studentId]))) throw new HttpError(404, 'Learner not found');
    const v = await one(
      tx,
      `insert into sickbay_visits (institution_id, student_id, complaint, temperature, action, outcome, recorded_by) values ($1,$2,$3,$4,$5,$6,$7)
       returning id, visited_at as "visitedAt"`,
      [auth.institutionId, input.studentId, input.complaint, input.temperature ?? null, input.action, input.outcome, auth.user.id],
    );
    const sms = input.notify ? await sickBaySms(tx, auth, { id: v.id, studentId: input.studentId, complaint: input.complaint, temperature: input.temperature ?? null, outcome: input.outcome, visitedAt: v.visitedAt }) : { queued: false, reason: 'not_requested' };
    await audit(tx, auth, 'health.visit_recorded', 'student', input.studentId, { visitId: v.id, outcome: input.outcome });
    const recent = await one<{ n: number }>(tx, `select count(*)::int as n from sickbay_visits where student_id = $1 and visited_at >= now() - interval '${FREQUENT_DAYS} days'`, [input.studentId]);
    return { id: v.id, sms, frequent: (recent?.n ?? 0) >= FREQUENT_VISITS, recentVisits: recent?.n ?? 0 };
  });
  return c.json(data, 201);
});

campusRoutes.patch('/health/visits/:id', async (c) => {
  const auth = requirePerm(c, 'health.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ outcome: z.enum(['back_to_class', 'resting', 'sent_home', 'referred']).optional(), action: zOptText(300), notify: z.boolean().default(true) }));
  const data = await tenant(auth, async (tx) => {
    const v = await one(
      tx,
      `update sickbay_visits set outcome = coalesce($2, outcome), action = coalesce($3, action) where id = $1
       returning id, student_id as "studentId", complaint, temperature::float as temperature, outcome, visited_at as "visitedAt"`,
      [id, input.outcome ?? null, input.action],
    );
    if (!v) throw new HttpError(404, 'Visit not found');
    const sms = input.notify ? await sickBaySms(tx, auth, v) : { queued: false, reason: 'not_requested' };
    await audit(tx, auth, 'health.visit_updated', 'student', v.studentId, { visitId: id, outcome: v.outcome });
    return { ok: true, sms };
  });
  return c.json(data);
});

// ═════════════════════════════ Gate & visitors
campusRoutes.get('/gate/today', async (c) => {
  const auth = requirePerm(c, 'gate.operate');
  const data = await tenant(auth, async (tx) => {
    const today = localDate();
    const dayStart = `($1::date)::timestamp at time zone $2`;
    const visitors = await rows(
      tx,
      `select v.id, v.full_name as name, v.phone, v.id_last4 as "idLast4", v.purpose, coalesce(st.full_name, v.host_name) as host, v.vehicle_reg as "vehicleReg",
         v.signed_in_at as "signedInAt", v.signed_out_at as "signedOutAt"
       from gate_visitors v left join staff st on st.id = v.host_staff_id
       where v.signed_in_at >= ${dayStart} or v.signed_out_at is null order by v.signed_out_at is null desc, v.signed_in_at desc`,
      [today, tz()],
    );
    const pickups = await rows(
      tx,
      `select p.id, p.student_id as "studentId", ${learnerName} as learner, c.name as "className", p.collector_name as "collectorName", p.reason,
         p.authorised, p.released, p.override_note as "overrideNote", p.recorded_at as "recordedAt"
       from gate_pickups p join students s on s.id = p.student_id left join classes c on c.id = s.class_id
       where p.recorded_at >= ${dayStart} order by p.recorded_at desc`,
      [today, tz()],
    );
    return { today, onSite: visitors.filter((v) => !v.signedOutAt), visitors, pickups, refused: pickups.filter((p) => !p.released).length };
  });
  return c.json(data);
});

campusRoutes.post('/gate/visitors', async (c) => {
  const auth = requirePerm(c, 'gate.operate');
  const input = await body(
    c,
    z.object({
      fullName: z.string().trim().min(2, 'Enter the visitor’s name').max(80),
      phone: zOptText(20),
      idLast4: zIdLast4,
      purpose: z.string().trim().min(2, 'Why are they visiting?').max(120),
      hostStaffId: zUuid.nullable().optional(),
      hostName: zOptText(80),
      vehicleReg: zOptText(20),
    }),
  );
  const row = await tenant(auth, async (tx) => {
    const v = await one(
      tx,
      `insert into gate_visitors (institution_id, full_name, phone, id_last4, purpose, host_staff_id, host_name, vehicle_reg, signed_in_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id, signed_in_at as "signedInAt"`,
      [auth.institutionId, input.fullName, input.phone, input.idLast4 ?? null, input.purpose, input.hostStaffId ?? null, input.hostName, input.vehicleReg?.toUpperCase() ?? null, auth.user.id],
    );
    await audit(tx, auth, 'gate.visitor_in', 'gate_visitor', v.id, { name: input.fullName, purpose: input.purpose });
    return v;
  });
  return c.json(row, 201);
});

campusRoutes.post('/gate/visitors/:id/out', async (c) => {
  const auth = requirePerm(c, 'gate.operate');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const r = await tx.query(`update gate_visitors set signed_out_at = coalesce(signed_out_at, now()) where id = $1`, [id]);
    if (!r.affectedRows) throw new HttpError(404, 'Visitor not found');
    await audit(tx, auth, 'gate.visitor_out', 'gate_visitor', id);
  });
  return c.json({ ok: true });
});

/** Who may collect this learner: guardians marked "can pick up". Phones are partly hidden. */
campusRoutes.get('/gate/pickup/:studentId', async (c) => {
  const auth = requirePerm(c, 'gate.operate');
  const id = zUuid.parse(c.req.param('studentId'));
  const data = await tenant(auth, async (tx) => {
    const s = await one(tx, `select s.id, ${learnerName} as name, s.admission_no as "admissionNo", c.name as "className" from students s left join classes c on c.id = s.class_id where s.id = $1`, [id]);
    if (!s) throw new HttpError(404, 'Learner not found');
    const guardians = await rows(
      tx,
      `select g.id, g.full_name as name, g.relationship, '••• ' || right(g.phone, 3) as phone, sg.can_pickup as "canPickup", sg.is_primary as "isPrimary"
       from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 order by sg.can_pickup desc, sg.is_primary desc, g.full_name`,
      [id],
    );
    return { learner: s, guardians };
  });
  return c.json(data);
});

campusRoutes.post('/gate/pickups', async (c) => {
  const auth = requirePerm(c, 'gate.operate');
  const input = await body(
    c,
    z.object({
      studentId: zUuid,
      guardianId: zUuid.nullable().optional(),
      collectorName: zOptText(80),
      collectorPhone: zOptText(20),
      idLast4: zIdLast4,
      reason: zOptText(200),
      overrideNote: zOptText(300),
      notify: z.boolean().default(true),
    }),
  );
  if (!input.guardianId && !input.collectorName) throw new HttpError(422, 'Who is collecting the learner?', { collectorName: ['Enter the name of the person collecting'] });
  const data = await tenant(auth, async (tx) => {
    const s = await one(tx, `select id, first_name from students where id = $1`, [input.studentId]);
    if (!s) throw new HttpError(404, 'Learner not found');
    const g = input.guardianId
      ? await one<{ full_name: string; can_pickup: boolean }>(
          tx,
          `select g.full_name, sg.can_pickup from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and sg.guardian_id = $2`,
          [input.studentId, input.guardianId],
        )
      : undefined;
    if (input.guardianId && !g) throw new HttpError(422, 'That person is not linked to this learner', { guardianId: ['Not a guardian of this learner'] });
    const authorised = !!g?.can_pickup;
    if (!authorised && input.overrideNote && input.overrideNote.length < 10)
      throw new HttpError(422, 'Explain who approved the release', { overrideNote: ['Say who approved it, e.g. “Principal phoned the mother at 11:05”'] });
    const released = authorised || !!input.overrideNote;
    const collector = g?.full_name ?? input.collectorName!;
    const p = await one(
      tx,
      `insert into gate_pickups (institution_id, student_id, guardian_id, collector_name, collector_phone, id_last4, reason, authorised, released, override_note, recorded_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id, recorded_at as "recordedAt"`,
      [auth.institutionId, input.studentId, g ? input.guardianId : null, collector, input.collectorPhone, input.idLast4 ?? null, input.reason, authorised, released, authorised ? null : input.overrideNote, auth.user.id],
    );
    const at = hhmm(p.recordedAt);
    const sms = input.notify
      ? await notifyGuardian(tx, auth, {
          studentId: input.studentId,
          template: released ? 'gate_early_pickup' : 'gate_pickup_refused',
          entity: 'gate_pickup',
          entityId: p.id,
          text: released
            ? `{school}: {learner} left school early at ${at} with ${collector}${input.reason ? `. Reason: ${input.reason.slice(0, 60)}` : ''}.`
            : `{school}: ${collector} asked to collect {learner} at ${at} but is not on your pick-up list, so {learner} stays at school. Call the school if you sent them.`,
        })
      : { queued: false, reason: 'not_requested' };
    await audit(tx, auth, released ? 'gate.pickup_released' : 'gate.pickup_refused', 'student', input.studentId, { pickupId: p.id, collector, authorised, override: !authorised && released });
    return {
      id: p.id,
      authorised,
      released,
      warning: authorised ? null : released ? `${collector} is NOT on the authorised pick-up list. Released on override: ${input.overrideNote}` : `${collector} is NOT authorised to collect this learner. Do not release.`,
      sms,
    };
  });
  return c.json(data, 201);
});

// ═════════════════════════════ Library
const DEFAULT_LOAN_DAYS = 14;

campusRoutes.get('/library', async (c) => {
  const auth = requirePerm(c, 'library.manage');
  const data = await tenant(auth, async (tx) => {
    const today = localDate();
    const totals = await one(
      tx,
      `select (select count(*)::int from library_books) as titles, (select coalesce(sum(copies),0)::int from library_books) as copies,
         (select count(*)::int from library_loans where returned_on is null) as "onLoan",
         (select count(*)::int from library_loans where returned_on is null and due_on < $1) as overdue,
         (select count(*)::int from library_loans where borrowed_on = $1) as "issuedToday",
         (select count(*)::int from library_loans where returned_on = $1) as "returnedToday"`,
      [today],
    );
    return { today, ...totals, loanDays: DEFAULT_LOAN_DAYS };
  });
  return c.json(data);
});

campusRoutes.get('/library/books', async (c) => {
  const auth = requirePerm(c, 'library.manage');
  const q = query(c, z.object({ q: z.string().trim().max(80).optional() }));
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select b.id, b.title, b.author, b.isbn, b.category, b.copies,
         b.copies - (select count(*)::int from library_loans l where l.book_id = b.id and l.returned_on is null) as available
       from library_books b
       where ($1 = '' or b.title ilike '%' || $1 || '%' or b.author ilike '%' || $1 || '%' or b.isbn = $1)
       order by b.title limit 200`,
      [q.q ?? ''],
    ),
  );
  return c.json(data);
});

const zBook = z.object({
  title: z.string().trim().min(1, 'Enter the title').max(160),
  author: zOptText(100),
  isbn: z
    .string()
    .trim()
    .max(20)
    .optional()
    .transform((v) => (v ? v.replace(/[^0-9Xx]/g, '').toUpperCase() : null))
    .refine((v) => !v || v.length === 10 || v.length === 13, 'ISBN has 10 or 13 digits'),
  category: zOptText(40),
  copies: z.coerce.number().int().min(0).max(1000).default(1),
});

campusRoutes.post('/library/books', async (c) => {
  const auth = requirePerm(c, 'library.manage');
  const input = await body(c, zBook);
  const row = await tenant(auth, async (tx) => {
    const b = await one(tx, `insert into library_books (institution_id, title, author, isbn, category, copies) values ($1,$2,$3,$4,$5,$6) returning id`, [
      auth.institutionId, input.title, input.author, input.isbn, input.category, input.copies,
    ]);
    await audit(tx, auth, 'library.book_added', 'library_book', b.id, { title: input.title, copies: input.copies });
    return b;
  });
  return c.json(row, 201);
});

campusRoutes.patch('/library/books/:id', async (c) => {
  const auth = requirePerm(c, 'library.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, zBook.partial());
  await tenant(auth, async (tx) => {
    const r = await tx.query(
      `update library_books set title = coalesce($2, title), author = case when $3 then $4 else author end, isbn = case when $5 then $6 else isbn end,
         category = case when $7 then $8 else category end, copies = coalesce($9, copies) where id = $1`,
      [id, input.title ?? null, input.author !== undefined, input.author ?? null, input.isbn !== undefined, input.isbn ?? null, input.category !== undefined, input.category ?? null, input.copies ?? null],
    );
    if (!r.affectedRows) throw new HttpError(404, 'Book not found');
    await audit(tx, auth, 'library.book_updated', 'library_book', id, input);
  });
  return c.json({ ok: true });
});

campusRoutes.get('/library/loans', async (c) => {
  const auth = requirePerm(c, 'library.manage');
  const q = query(c, z.object({ status: z.enum(['open', 'overdue', 'returned', 'all']).default('open'), q: z.string().trim().max(60).optional() }));
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select l.id, b.id as "bookId", b.title, b.author, l.borrowed_on::text as "borrowedOn", l.due_on::text as "dueOn", l.returned_on::text as "returnedOn",
         coalesce(${learnerName}, st.full_name) as borrower, case when s.id is not null then 'learner' else 'staff' end as "borrowerType",
         c.name as "className", l.student_id as "studentId", l.staff_id as "staffId",
         case when l.returned_on is null and l.due_on < $1 then ($1::date - l.due_on) else 0 end as "daysOverdue"
       from library_loans l join library_books b on b.id = l.book_id left join students s on s.id = l.student_id left join classes c on c.id = s.class_id
       left join staff st on st.id = l.staff_id
       where (case $2 when 'open' then l.returned_on is null when 'overdue' then l.returned_on is null and l.due_on < $1 when 'returned' then l.returned_on is not null else true end)
         and ($3 = '' or b.title ilike '%' || $3 || '%' or coalesce(${learnerName}, st.full_name) ilike '%' || $3 || '%')
       order by case when l.returned_on is null then l.due_on end, l.returned_on desc nulls first limit 300`,
      [localDate(), q.status, q.q ?? ''],
    ),
  );
  return c.json(data);
});

campusRoutes.post('/library/loans', async (c) => {
  const auth = requirePerm(c, 'library.manage');
  const input = await body(c, z.object({ bookId: zUuid, studentId: zUuid.optional(), staffId: zUuid.optional(), dueOn: zDate.optional() }));
  if (!input.studentId === !input.staffId) throw new HttpError(422, 'Choose who is borrowing the book', { borrower: ['Pick one learner or one staff member'] });
  const today = localDate();
  const due = input.dueOn ?? addDays(today, DEFAULT_LOAN_DAYS);
  if (due < today) throw new HttpError(422, 'The due date is in the past', { dueOn: ['Pick today or later'] });
  const row = await tenant(auth, async (tx) => {
    const b = await one<{ title: string; available: number }>(
      tx,
      `select title, copies - (select count(*)::int from library_loans l where l.book_id = b.id and l.returned_on is null) as available from library_books b where b.id = $1`,
      [input.bookId],
    );
    if (!b) throw new HttpError(404, 'Book not found');
    if (b.available <= 0) throw new HttpError(409, `All copies of “${b.title}” are on loan`);
    const who = input.studentId ? await one(tx, 'select 1 from students where id = $1', [input.studentId]) : await one(tx, 'select 1 from staff where id = $1', [input.staffId]);
    if (!who) throw new HttpError(404, 'Borrower not found');
    const l = await one(tx, `insert into library_loans (institution_id, book_id, student_id, staff_id, borrowed_on, due_on, recorded_by) values ($1,$2,$3,$4,$5,$6,$7) returning id, due_on::text as "dueOn"`, [
      auth.institutionId, input.bookId, input.studentId ?? null, input.staffId ?? null, today, due, auth.user.id,
    ]);
    await audit(tx, auth, 'library.loan_issued', 'library_loan', l.id, { bookId: input.bookId, studentId: input.studentId, staffId: input.staffId });
    return l;
  });
  return c.json(row, 201);
});

campusRoutes.post('/library/loans/:id/return', async (c) => {
  const auth = requirePerm(c, 'library.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const r = await tx.query(`update library_loans set returned_on = coalesce(returned_on, $2) where id = $1`, [id, localDate()]);
    if (!r.affectedRows) throw new HttpError(404, 'Loan not found');
    await audit(tx, auth, 'library.loan_returned', 'library_loan', id);
  });
  return c.json({ ok: true });
});

// ═════════════════════════════ Dashboard duty cards
campusRoutes.get('/campus/duty', async (c) => {
  const auth = requireTenant(c);
  // Leaders hold every permission; their command center has its own panels.
  if (auth.activeRole?.dashboard === 'principal') return c.json({});
  const out: Record<string, unknown> = {};
  await tenant(auth, async (tx) => {
    const today = localDate();
    if (can(auth, 'transport.operate')) out.transport = { today, routes: await myRoutes(tx, auth) };
    if (can(auth, 'meals.manage')) {
      const m = await mealsToday(tx, { withConditions: false });
      out.meals = { expected: m.expected, learners: m.learnersExpected, staff: m.staffIn, lunchMenu: m.menu.find((x: any) => x.meal === 'lunch')?.dish ?? null, diets: m.diets, allergyCounts: m.allergyCounts, allergies: m.allergies.slice(0, 8), lowStock: m.lowStock.length };
    }
    if (can(auth, 'gate.operate')) {
      const dayStart = `($1::date)::timestamp at time zone $2`;
      out.gate = {
        onSite: await rows(tx, `select id, full_name as name, purpose, signed_in_at as "signedInAt" from gate_visitors where signed_out_at is null order by signed_in_at desc limit 6`),
        onSiteCount: (await one<{ n: number }>(tx, `select count(*)::int as n from gate_visitors where signed_out_at is null`))!.n,
        pickupsToday: (await one<{ n: number }>(tx, `select count(*)::int as n from gate_pickups where released and recorded_at >= ${dayStart}`, [today, tz()]))!.n,
        refusedToday: (await one<{ n: number }>(tx, `select count(*)::int as n from gate_pickups where not released and recorded_at >= ${dayStart}`, [today, tz()]))!.n,
      };
    }
    if (can(auth, 'health.manage')) {
      const visits = await rows(
        tx,
        `select v.id, ${learnerName} as name, c.name as "className", v.complaint, v.outcome, v.visited_at as "visitedAt"
         from sickbay_visits v join students s on s.id = v.student_id left join classes c on c.id = s.class_id
         where v.visited_at >= ($1::date)::timestamp at time zone $2 order by v.visited_at desc`,
        [today, tz()],
      );
      out.health = { count: visits.length, sentHome: visits.filter((v) => v.outcome === 'sent_home').length, resting: visits.filter((v) => v.outcome === 'resting').length, visits: visits.slice(0, 5) };
    }
    if (can(auth, 'library.manage')) {
      const overdue = await rows(
        tx,
        `select l.id, b.title, coalesce(${learnerName}, st.full_name) as borrower, c.name as "className", l.due_on::text as "dueOn", ($1::date - l.due_on) as "daysOverdue"
         from library_loans l join library_books b on b.id = l.book_id left join students s on s.id = l.student_id left join classes c on c.id = s.class_id left join staff st on st.id = l.staff_id
         where l.returned_on is null and l.due_on < $1 order by l.due_on`,
        [today],
      );
      const onLoan = (await one<{ n: number }>(tx, `select count(*)::int as n from library_loans where returned_on is null`))!.n;
      out.library = { overdueCount: overdue.length, overdue: overdue.slice(0, 5), onLoan };
    }
  });
  return c.json(out);
});

// ═════════════════════════════ Profiles: a learner's and a staff member's campus facts
/** What the caller may see of this learner's campus facts: by job for staff (see people/access.ts), everything for their family or the learner. */
async function campusAccess(tx: Tx, auth: TenantAuth, studentId: string): Promise<Pick<LearnerAccess, 'health' | 'healthAlerts' | 'transport' | 'library' | 'family'> | null> {
  const all = { health: true, healthAlerts: true, transport: true, library: true, family: true };
  if (can(auth, 'children.view') && (await one(tx, `select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [studentId, auth.user.id]))) return all;
  if (can(auth, 'self.view') && (await one(tx, `select 1 from students where id = $1 and user_id = $2`, [studentId, auth.user.id]))) return all;
  if (!can(auth, 'students.view', 'students.manage', 'students.view.assigned')) return null;
  const s = await one<{ class_id: string | null }>(tx, `select class_id from students where id = $1`, [studentId]);
  return s ? learnerAccess(tx, auth, { classId: s.class_id }) : null;
}

campusRoutes.get('/campus/learners/:id', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    // Same answer for "not found" and "not yours", so ids can't be probed.
    const may = await campusAccess(tx, auth, id);
    if (!may) throw new HttpError(404, 'Learner not found');
    const today = localDate();
    const learner = await one(tx, `select s.id, ${learnerName} as name, s.first_name as "firstName", c.name as "className" from students s left join classes c on c.id = s.class_id where s.id = $1`, [id]);
    if (!learner) throw new HttpError(404, 'Learner not found');
    const t = await one(
      tx,
      `select r.id as "routeId", r.name as route, st.name as stop, to_char(st.morning_at, 'HH24:MI') as "morningAt", to_char(st.evening_at, 'HH24:MI') as "eveningAt",
         tr.morning, tr.evening, v.reg_no as "regNo", d.full_name as "driverName", d.phone as "driverPhone"
       from transport_riders tr join transport_routes r on r.id = tr.route_id left join transport_stops st on st.id = tr.stop_id
       left join transport_vehicles v on v.id = r.vehicle_id left join staff d on d.id = v.driver_staff_id where tr.student_id = $1`,
      [id],
    );
    if (t) {
      t.today = await rows(
        tx,
        `select t.direction, t.status, m.boarded_at as "boardedAt", m.dropped_at as "droppedAt", coalesce(m.absent, false) as absent
         from transport_trips t left join transport_trip_marks m on m.trip_id = t.id and m.student_id = $1
         where t.route_id = $2 and t.date = $3 order by t.direction desc`,
        [id, t.routeId, today],
      );
    }
    const health = await one(tx, `select conditions, allergies, diet, diet_notes as "dietNotes", severe, updated_at as "updatedAt" from learner_health where student_id = $1`, [id]);
    const visits = await rows(
      tx,
      `select id, visited_at as "visitedAt", complaint, temperature::float as temperature, action, outcome from sickbay_visits
       where student_id = $1 and visited_at >= now() - interval '30 days' order by visited_at desc limit 10`,
      [id],
    );
    const loans = await rows(
      tx,
      `select l.id, b.title, b.author, l.borrowed_on::text as "borrowedOn", l.due_on::text as "dueOn", l.due_on < $2 as overdue
       from library_loans l join library_books b on b.id = l.book_id where l.student_id = $1 and l.returned_on is null order by l.due_on`,
      [id, today],
    );
    const pickups = await rows(
      tx,
      `select collector_name as "collectorName", released, authorised, reason, recorded_at as "recordedAt" from gate_pickups
       where student_id = $1 and recorded_at >= now() - interval '7 days' order by recorded_at desc`,
      [id],
    );
    const hasHealth = health && (health.conditions || health.allergies?.length || health.diet !== 'none' || health.dietNotes);
    return {
      today,
      learner,
      may,
      transport: may.transport ? (t ?? null) : null,
      health: hasHealth && may.healthAlerts ? health : null,
      visits: may.health ? visits : [],
      loans: may.library ? loans : [],
      pickups: may.transport || may.family ? pickups : [],
    };
  });
  return c.json(data);
});

campusRoutes.get('/campus/staff/:id', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const staff = await one<{ id: string; name: string; user_id: string | null }>(tx, `select id, full_name as name, user_id from staff where id = $1`, [id]);
    const mine = staff && staff.user_id === auth.user.id;
    if (!staff || !(mine || can(auth, 'staff.view', 'staff.manage'))) throw new HttpError(404, 'Staff member not found');
    const today = localDate();
    const vehicles = await rows(tx, `select id, reg_no as "regNo", name, capacity from transport_vehicles where driver_staff_id = $1 and active order by reg_no`, [id]);
    const routes = vehicles.length
      ? await rows(
          tx,
          `select r.id, r.name, v.reg_no as "regNo", (select count(*)::int from transport_riders tr where tr.route_id = r.id) as riders,
             (select count(*)::int from transport_stops st where st.route_id = r.id) as stops
           from transport_routes r join transport_vehicles v on v.id = r.vehicle_id where v.driver_staff_id = $1 order by r.name`,
          [id],
        )
      : [];
    const tripsToday = routes.length ? await tripsOn(tx, today, routes.map((r) => r.id)) : [];
    const loans = await rows(
      tx,
      `select l.id, b.title, l.due_on::text as "dueOn", l.due_on < $2 as overdue from library_loans l join library_books b on b.id = l.book_id
       where l.staff_id = $1 and l.returned_on is null order by l.due_on`,
      [id, today],
    );
    const activity: Record<string, number> = {};
    if (staff.user_id) {
      const a = await one<any>(
        tx,
        `select (select count(*)::int from library_loans where recorded_by = $1 and created_at >= now() - interval '30 days') as "loansIssued",
           (select count(*)::int from sickbay_visits where recorded_by = $1 and visited_at >= now() - interval '30 days') as "sickBayVisits",
           (select count(*)::int from gate_visitors where signed_in_by = $1 and signed_in_at >= now() - interval '30 days') as "visitorsLogged",
           (select count(*)::int from gate_pickups where recorded_by = $1 and recorded_at >= now() - interval '30 days') as "pickupsChecked",
           (select count(*)::int from meals_served where recorded_by = $1 and recorded_at >= now() - interval '30 days') as "mealsLogged",
           (select count(*)::int from transport_trips t where t.driver_staff_id = $2 and t.date >= $3::date - 30) as "tripsDriven"`,
        [staff.user_id, id, today],
      );
      for (const [k, v] of Object.entries(a)) if (Number(v) > 0) activity[k] = Number(v);
    }
    return { staff: { id: staff.id, name: staff.name }, vehicles, routes, tripsToday, loans, activity };
  });
  return c.json(data);
});
