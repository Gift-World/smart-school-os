import type { DemoSeed } from '../../core/db/seed-context.js';
import { addDays } from '../../core/lib/time.js';
import { checkText, whoIs } from './shared.js';

/**
 * Demo support and jobs for Mwangaza: two learner needs, desks for the school, one bursary and two
 * jobs with applicants. Every sponsor and applicant is made up. Nothing here is random.
 */
export const seedOpportunities: DemoSeed = async (tx, ctx) => {
  if (ctx.type !== 'comprehensive' || !ctx.schoolName.startsWith('Mwangaza')) return;
  // Asked directly (not through opportunitiesReady), so a seed never leaves the "ready" answer behind.
  if (!(await tx.query<{ t: string | null }>(`select to_regclass('opportunity_reports')::text as t`)).rows[0]?.t) return;
  const at = ctx.institutionId;
  const day = (n: number) => addDays(ctx.today, n);
  const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0].id;

  // Seeds run outside the school's own data context, so "any learner of the school" is spelled out here.
  const learner = async (gender: string, stage: string, skip: string[]) =>
    (
      await tx.query<{ id: string; guardian: string; relationship: string }>(
        `select s.id, g.full_name as guardian, g.relationship from students s join classes c on c.id = s.class_id join levels l on l.id = c.level_id join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id
         where s.institution_id = $1 and s.gender = $2 and l.stage = $3 and s.status = 'active' and not (s.id = any($4::uuid[])) and not (s.id = any($5::uuid[])) order by s.admission_no limit 1`,
        [at, gender, stage, skip, ctx.parentChildren],
      )
    ).rows[0];
  const girl = await learner('female', 'upper_primary', []);
  const boy = await learner('male', 'junior', girl ? [girl.id] : []);

  const need = async (o: { scope: 'learner' | 'school'; kind: string; who?: typeof girl; title: string; story: string; unit?: string; needed: number; deadline: number; by: string; days: number; thank?: string }) => {
    let band: string | null = null;
    let gender: string | null = null;
    if (o.who) {
      await checkText(tx, { title: o.title, story: o.story }, { studentId: o.who.id });
      const w = await whoIs(tx, o.who.id);
      const levels = (await tx.query<{ name: string }>(`select l.name from levels l where l.institution_id = $1 and l.stage = (select l2.stage from students s join classes c on c.id = s.class_id join levels l2 on l2.id = c.level_id where s.id = $2) order by l.sort_order`, [at, o.who.id])).rows;
      band = `${levels[0].name} – ${levels[levels.length - 1].name}`;
      gender = w.gender;
    }
    return one(
      `insert into support_needs (institution_id, scope, kind, student_id, who_band, who_gender, title, story, unit, needed, deadline, status, consent_by, consent_relationship, consent_method, consent_on, consent_recorded_by, consent_recorded_at, thank_you, created_by, published_at, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open',$12,$13,$14,$15,$16, case when $12::text is null then null else now() end, $17, $18, now() - make_interval(days => $19::int), now() - make_interval(days => $19::int)) returning id`,
      [at, o.scope, o.kind, o.who?.id ?? null, band, gender, o.title, o.story, o.unit ?? 'KES', o.needed, day(o.deadline), o.who?.guardian ?? null, o.who?.relationship ?? null, o.who ? 'signed_form' : null, o.who ? day(-o.days - 1) : null, o.who ? o.by : null, o.thank ?? null, o.by, o.days],
    );
  };
  let pledgeNo = 0;
  const pledge = async (needId: string, name: string, phone: string, amount: number, o: { message?: string; hide?: boolean; received?: number; days: number }) => {
    const id = await one(
      `insert into support_pledges (institution_id, need_id, reference, name, phone, amount, message, hide_name, status, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() - make_interval(days => $10::int)) returning id`,
      [at, needId, `SP-DEMO${String(++pledgeNo).padStart(2, '2')}`, name, phone, amount, o.message ?? null, !!o.hide, o.received ? 'contacted' : 'new', o.days],
    );
    if (o.received) await tx.query(`insert into support_receipts (institution_id, need_id, pledge_id, amount, received_on, recorded_by) values ($1,$2,$3,$4,$5,$6)`, [at, needId, id, o.received, day(-Math.max(0, o.days - 1)), ctx.users.bursar]);
    return id;
  };

  if (girl) {
    const fees = await need({ scope: 'learner', kind: 'fees', who: girl, title: 'School fees to stay in class this year', story: 'She works hard, is always on time and loves science. Help with fees will let her learn without being sent home.', needed: 18000, deadline: 45, by: ctx.users.deputy, days: 6 });
    await pledge(fees, 'Demo Sponsor One', '+254700000101', 5000, { message: 'Happy to help. Please call me in the evening.', days: 1 });
  }
  if (boy) await need({ scope: 'learner', kind: 'shoes', who: boy, title: 'Shoes and a full school uniform', story: 'He walks to school every day and never misses a lesson. A uniform and strong shoes would help him a lot.', needed: 4500, deadline: 21, by: ctx.users.deputy, days: 3 });
  const desks = await need({ scope: 'school', kind: 'desks', title: 'Forty desks for our growing classes', story: 'Some classes now sit three to a desk. A local workshop makes strong desks. You can give one desk or many.', unit: 'desks', needed: 40, deadline: 60, by: ctx.users.principal, days: 12, thank: 'Thank you. The first desks are already in use and the classes are so happy.' });
  await pledge(desks, 'Demo Alumni Group', '+254700000102', 12, { received: 12, message: 'From the old students, with love for our school.', days: 10 });
  await pledge(desks, 'Demo Wellwisher', '+254700000103', 5, { hide: true, days: 2 });

  await one(
    `insert into support_offers (institution_id, title, sponsor_name, sponsor_kind, who_can_get, value, places, requirements, deadline, status, published_at, created_by)
     values ($1,'Bright Futures bursary (sample)','Mwangaza alumni (sample)','alumni','Learners going to Grade 10 who do well in class and need help with fees. Any school can put a learner forward.','Full fees for one year',3,$2,$3,'open', now() - interval '5 days', $4) returning id`,
    [at, ['Good attendance this year', 'A letter from the class teacher', 'The family agrees'], day(40), ctx.users.principal],
  );

  const job = (o: { title: string; teaching: boolean; subjects?: string[]; type: string; about: string; req: string[]; tsc?: boolean; pay?: string; deadline: number; starts: number; days: number }) =>
    one(
      `insert into job_openings (institution_id, title, is_teaching, subjects, employment_type, about, requirements, ask_tsc, pay, starts_on, deadline, places, status, published_at, created_by, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1,'open', now() - make_interval(days => $12::int), $13, now() - make_interval(days => $12::int)) returning id`,
      [at, o.title, o.teaching, o.subjects ?? [], o.type, o.about, o.req, !!o.tsc, o.pay ?? null, day(o.starts), day(o.deadline), o.days, ctx.users.principal],
    );
  const tscReq = ['TSC number', 'Bachelor of Education or Diploma in Education', 'Certificate of good conduct', '2 years of teaching'];
  const maths = await job({ title: 'Mathematics and Science teacher, junior school', teaching: true, subjects: ['Mathematics', 'Integrated Science'], type: 'bom', about: 'You will teach Grade 7 to 9 and help with the science club. We are a friendly team.', req: tscReq, tsc: true, pay: 'KSh 35,000 a month', deadline: 18, starts: 30, days: 7 });
  const cook = await job({ title: 'Assistant cook', teaching: false, type: 'contract', about: 'Help prepare lunch for the whole school, Monday to Friday.', req: ['Food handler’s certificate', 'Certificate of good conduct', '1 year in a busy kitchen'], deadline: 12, starts: 25, days: 4 });

  let n = 0;
  const applicant = (jobId: string, name: string, o: { meets: string[]; note?: string; stage?: string; tsc?: string; days: number; notes?: object[] }) =>
    tx.query(
      `insert into job_applications (institution_id, job_id, reference, name, phone, email, tsc_no, meets, note, stage, notes, created_at, stage_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() - make_interval(days => $12::int), now() - make_interval(days => $12::int))`,
      [at, jobId, `JB-DEMO${String(++n).padStart(2, '2')}`, name, `+2547000002${String(n).padStart(2, '0')}`, `applicant${n}@example.test`, o.tsc ?? null, o.meets, o.note ?? null, o.stage ?? 'new', JSON.stringify(o.notes ?? []), o.days],
    );
  await applicant(maths, 'Sample Applicant Amani', { meets: tscReq, tsc: '000001', note: 'I have taught Mathematics for three years and I enjoy running clubs.', stage: 'shortlist', days: 5, notes: [{ by: 'Peter Otieno Ochieng', at: new Date(Date.now() - 3 * 86_400_000).toISOString(), text: 'Strong answers on the phone. Invite for a lesson demo.' }] });
  await applicant(maths, 'Sample Applicant Baraka', { meets: tscReq.slice(0, 3), tsc: '000002', note: 'Newly qualified and ready to learn.', days: 2 });
  await applicant(maths, 'Sample Applicant Cherono', { meets: tscReq.slice(1, 3), days: 1 });
  await applicant(cook, 'Sample Applicant Dalmas', { meets: ['Food handler’s certificate', '1 year in a busy kitchen'], note: 'I worked in a hotel kitchen for two years.', days: 1 });
};
