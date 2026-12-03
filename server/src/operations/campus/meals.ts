import type { Tx } from '../../core/db/client.js';
import { localDate } from '../../core/lib/time.js';

const isoWeekday = (d: string) => ((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;

/**
 * The kitchen's numbers for today. Learners count when their class register marks them present
 * (or late); for classes whose register is not in yet, the whole class counts so nobody goes
 * without. Staff count when they have clocked in.
 */
export async function mealsToday(tx: Tx, opts: { withConditions: boolean }) {
  const today = localDate();
  const weekday = isoWeekday(today);
  const expectedCte = `with taken as (select distinct class_id from attendance_records where date = $1 and class_id is not null),
    expected as (
      select s.id, s.class_id from students s where s.status = 'active' and (
        not exists (select 1 from taken t where t.class_id = s.class_id)
        or exists (select 1 from attendance_records a where a.student_id = s.id and a.date = $1 and a.status in ('present','late'))))`;
  const byClass = (
    await tx.query<any>(
      `${expectedCte}
       select c.id, c.name, exists (select 1 from taken t where t.class_id = c.id) as "registerTaken",
         (select count(*)::int from students s where s.class_id = c.id and s.status = 'active') as enrolled,
         (select count(*)::int from expected e where e.class_id = c.id) as expected
       from classes c join levels l on l.id = c.level_id order by l.sort_order, c.name`,
      [today],
    )
  ).rows.filter((c) => c.enrolled > 0);
  const learnersExpected = byClass.reduce((a, c) => a + c.expected, 0);
  const staff = (
    await tx.query<{ inn: number; total: number }>(
      `select (select count(*)::int from staff_attendance where date = $1 and clock_in_at is not null) as inn, (select count(*)::int from staff where status = 'active') as total`,
      [today],
    )
  ).rows[0];
  const diets = (
    await tx.query<{ diet: string; count: number }>(
      `${expectedCte} select h.diet, count(*)::int as count from learner_health h join expected e on e.id = h.student_id where h.diet <> 'none' group by h.diet order by 2 desc`,
      [today],
    )
  ).rows;
  const allergies = (
    await tx.query<any>(
      `${expectedCte}
       select s.id as "studentId", s.first_name || ' ' || s.last_name as name, c.name as "className", h.allergies, h.diet, h.diet_notes as "dietNotes", h.severe
         ${opts.withConditions ? ', h.conditions' : ''}
       from learner_health h join expected e on e.id = h.student_id join students s on s.id = h.student_id left join classes c on c.id = s.class_id
       where cardinality(h.allergies) > 0 order by h.severe desc, c.name, s.first_name`,
      [today],
    )
  ).rows;
  const allergyCounts = (
    await tx.query<{ allergy: string; count: number }>(
      `${expectedCte} select a as allergy, count(*)::int as count from learner_health h join expected e on e.id = h.student_id, unnest(h.allergies) a group by a order by 2 desc, 1`,
      [today],
    )
  ).rows;
  const menu = (await tx.query<any>(`select meal, dish from meal_menu where weekday = $1 order by array_position(array['breakfast','tea','lunch','supper'], meal)`, [weekday])).rows;
  const served = (await tx.query<any>(`select meal, served, note from meals_served where date = $1`, [today])).rows;
  const lowStock = (await tx.query<any>(`select id, name, unit, quantity::float as quantity, reorder_level::float as "reorderLevel" from kitchen_stock where quantity <= reorder_level order by name`)).rows;
  return {
    today,
    weekday,
    byClass,
    learnersExpected,
    registersMissing: byClass.filter((c) => !c.registerTaken).length,
    staffIn: staff.inn,
    staffTotal: staff.total,
    expected: learnersExpected + staff.inn,
    diets,
    allergies,
    allergyCounts,
    menu,
    served,
    lowStock,
  };
}
