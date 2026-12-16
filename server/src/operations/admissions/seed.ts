import type { DemoSeed, DemoContext } from '../../core/db/seed-context.js';
import { addDays } from '../../core/lib/time.js';
import { defaultOfferLetter, DECISIONS, type Status } from './service.js';

/**
 * Admissions demo: each sample school has applications open for next year, with 15–30
 * applicants spread across the pipeline (a few interviews this week, some offers out).
 * Uses its own PRNG so other module seeds keep their exact data.
 */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s: string) => [...s].reduce((a, ch) => (Math.imul(a, 31) + ch.charCodeAt(0)) | 0, 7);

const GIRLS = ['Amani', 'Wanjiru', 'Akinyi', 'Chebet', 'Nafula', 'Zawadi', 'Njeri', 'Atieno', 'Wambui', 'Jepkosgei', 'Mwende', 'Nekesa', 'Halima', 'Faith', 'Neema', 'Imani', 'Makena', 'Achieng', 'Kerubo', 'Naliaka', 'Wairimu', 'Shani'];
const BOYS = ['Baraka', 'Kipchoge', 'Otieno', 'Mutua', 'Kamau', 'Juma', 'Barasa', 'Kiprono', 'Omondi', 'Mwangi', 'Wekesa', 'Ochieng', 'Kiptoo', 'Njoroge', 'Hassan', 'Brian', 'Ian', 'Kevin', 'Musa', 'Onyango', 'Mugo', 'Simiyu'];
const SURNAMES = ['Kamau', 'Otieno', 'Wanjiku', 'Mutua', 'Kiprotich', 'Achieng', 'Njoroge', 'Wafula', 'Chepkoech', 'Omondi', 'Mwangi', 'Odhiambo', 'Kariuki', 'Nyambura', 'Rotich', 'Barasa', 'Kilonzo', 'Musyoka', 'Ndungu', 'Owino', 'Korir', 'Gitau', 'Atieno', 'Macharia'];
const ADULT_F = ['Grace', 'Mary', 'Jane', 'Lucy', 'Esther', 'Caroline', 'Agnes', 'Rose', 'Beatrice', 'Purity', 'Catherine', 'Mercy'];
const ADULT_M = ['John', 'Peter', 'Joseph', 'David', 'Samuel', 'Daniel', 'Paul', 'James', 'Francis', 'George', 'Stephen', 'Moses'];
const PREV: Record<string, string[]> = {
  pre: ['Little Lambs Kindergarten', 'Sunshine Daycare', 'Bright Beginnings ECDE', 'Tumaini Playgroup'],
  primary: ['Kilimani Primary School', 'Uhuru Gardens Primary', 'St. Mary’s Academy', 'Moi Avenue Primary', 'Riara Springs Primary', 'Nyeri Hill Primary'],
  junior: ['Kenyatta Road Junior School', 'Valley View Comprehensive', 'Highway Junior School', 'Olympic Junior School'],
  secondary: ['Kenya High School', 'Maseno School', 'Alliance Girls', 'Moi Forces Academy', 'Kakamega School', 'Lenana School'],
  tertiary: ['Thika High School', 'Ruiru Secondary', 'Kiambu High', 'Murang’a High', 'Karatina Girls', 'Mangu High School'],
};

/** Grades a school of this type takes new applicants into. */
function entryLevels(ctx: DemoContext): string[] {
  const names = Object.keys(ctx.levels);
  const want: Record<DemoContext['type'], string[]> = {
    primary: ['PP1', 'Grade 1', 'Grade 4'],
    comprehensive: ['PP1', 'Grade 1', 'Grade 7'],
    junior: ['Grade 7'],
    senior: ['Grade 10'],
    secondary: ['Form 1'],
    tvet: names.filter((n) => n.startsWith('Level')),
    college: names.slice(0, 2),
    university: ['Year 1'],
  };
  const hit = want[ctx.type].filter((n) => ctx.levels[n]);
  return hit.length ? hit : names.slice(0, 1);
}

export const seedAdmissions: DemoSeed = async (tx, ctx) => {
  const R = rng(hash(ctx.schoolName) ^ 0x5eed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(R() * xs.length)];
  const year = Number(ctx.today.slice(0, 4)) + 1;
  const tertiary = ctx.type === 'tvet' || ctx.type === 'college' || ctx.type === 'university';
  const inst = (await tx.query<any>(`select id, name, phone, email, slug, primary_color, timezone, institution_type from institutions where id = $1`, [ctx.institutionId])).rows[0];
  const levelNames = entryLevels(ctx);

  // Programmes (tertiary): from class names like "Diploma in ICT · Level 6" or "BSc Computer Science · Year 1".
  const programmes = tertiary ? [...new Set(ctx.classes.map((c) => c.name).filter((n) => n.includes(' · ')).map((n) => n.split(' · ')[0]))] : [];
  const programmeLevel = new Map<string, string>();
  for (const c of ctx.classes) {
    if (!c.name.includes(' · ')) continue;
    const prog = c.name.split(' · ')[0];
    const lvl = Object.keys(ctx.levels).find((n) => ctx.levels[n].id && c.name.endsWith(n.split(' (')[0])) ?? null;
    if (lvl && levelNames.includes(lvl) && !programmeLevel.has(prog)) programmeLevel.set(prog, lvl);
  }

  const docs = ctx.type === 'university'
    ? ['KCSE result slip', 'National ID or birth certificate', 'Passport photo']
    : tertiary
      ? ['KCSE or KCPE result slip', 'National ID or birth certificate', 'Passport photo']
      : ctx.type === 'secondary' || ctx.type === 'senior'
        ? ['Birth certificate', 'KJSEA / KCPE result slip', 'Leaving certificate', 'Passport photo']
        : ['Birth certificate', 'Latest report card', 'Immunisation card'];
  const feeNote = tertiary
    ? 'An application fee of KES 1,000 is paid at the Finance Office. HELB and county bursary applicants are welcome.'
    : 'There is no application fee. Assessment day is free of charge.';
  await tx.query(
    `insert into admission_settings (institution_id, is_open, intake_year, level_ids, programmes, required_documents, fee_note, closes_on, intro, updated_by)
     values ($1, true, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      ctx.institutionId, year, levelNames.map((n) => ctx.levels[n].id), programmes, docs, feeNote, addDays(ctx.today, 45),
      tertiary
        ? `Applications are open for the ${year} intake. Choose your programme and level; we will invite shortlisted applicants for an interview.`
        : `We are welcoming new families for ${year}. Tell us about your child and we will invite you for a short, friendly visit and assessment.`,
      ctx.users.principal,
    ],
  );

  // Pipeline mix: a realistic spread, newest at the top of the funnel.
  const count = 15 + Math.floor(R() * 16); // 15–30
  const plan: Status[] = [];
  const mix: [Status, number][] = [['submitted', 0.22], ['reviewing', 0.16], ['interview_scheduled', 0.16], ['offered', 0.16], ['accepted', 0.1], ['waitlisted', 0.08], ['rejected', 0.08], ['withdrawn', 0.04]];
  for (const [s, share] of mix) for (let i = 0; i < Math.max(1, Math.round(share * count)); i++) plan.push(s);
  while (plan.length > count) plan.splice(plan.findIndex((s) => s === 'submitted'), 1);
  while (plan.length < count) plan.unshift('submitted');

  const principalName = (await tx.query<{ full_name: string }>(`select full_name from users where id = $1`, [ctx.users.principal])).rows[0]?.full_name ?? 'The Principal';
  const headTitle = ctx.type === 'university' ? 'Academic Registrar' : ctx.type === 'primary' ? 'Headteacher' : 'Principal';
  let seq = 0;
  let interviewSlot = 0;
  for (const status of plan) {
    seq++;
    const female = R() < 0.5;
    const firstName = pick(female ? GIRLS : BOYS);
    const lastName = pick(SURNAMES);
    let levelName = pick(levelNames);
    let programme: string | null = null;
    if (programmes.length) {
      programme = pick(programmes);
      levelName = programmeLevel.get(programme) ?? levelName;
    }
    const grade = /PP/.test(levelName) ? 0 : Number(/\d+/.exec(levelName)?.[0] ?? 1);
    const age = ctx.type === 'university' ? 18 : tertiary ? 18 + Math.floor(R() * 3) : grade === 0 ? 4 : grade + 5;
    const dob = `${year - age}-${String(1 + Math.floor(R() * 12)).padStart(2, '0')}-${String(1 + Math.floor(R() * 27)).padStart(2, '0')}`;
    const guardianFemale = R() < 0.6;
    const guardianName = `${pick(guardianFemale ? ADULT_F : ADULT_M)} ${pick(SURNAMES)} ${lastName}`;
    const relationship = tertiary && R() < 0.25 ? 'sponsor' : guardianFemale ? 'mother' : 'father';
    const phone = `+2547${String(10_000_000 + Math.floor(R() * 89_999_999)).slice(0, 8)}`;
    const email = R() < 0.55 ? `${guardianName.split(' ')[0].toLowerCase()}.${lastName.toLowerCase()}${seq}@example.com` : null;
    const prevKey = tertiary ? 'tertiary' : grade === 0 ? 'pre' : grade <= 6 ? 'primary' : grade <= 9 ? 'junior' : 'secondary';
    const previousSchool = pick(PREV[prevKey]);
    const previousLevel = tertiary ? 'Form 4 (KCSE)' : grade === 0 ? 'Playgroup' : grade === 1 ? 'PP2' : grade === 10 ? 'Grade 9' : levelName.startsWith('Form') ? 'Grade 9' : `Grade ${grade - 1}`;
    const daysAgo = status === 'submitted' ? Math.floor(R() * 10) : 8 + Math.floor(R() * 50);
    const createdAt = `${addDays(ctx.today, -daysAgo)}T${String(7 + Math.floor(R() * 12)).padStart(2, '0')}:${String(Math.floor(R() * 60)).padStart(2, '0')}:00+03:00`;
    const consents = { core_records: true, sms_notifications: R() < 0.9, parent_portal: R() < 0.7, photos: R() < 0.6 };
    const documents = R() < 0.5 ? [{ name: docs[0], url: `https://drive.example.com/${ctx.institutionId.slice(0, 8)}/${seq}/birth-certificate.pdf` }] : [];
    const reference = `APP-${year}-${String(seq).padStart(5, '0')}`;

    let interviewAt: string | null = null, location: string | null = null, panel: string | null = null;
    if (['interview_scheduled', 'offered', 'accepted', 'waitlisted', 'rejected'].includes(status)) {
      // Scheduled ones fall this week (some today); past interviews for decided ones.
      const day = status === 'interview_scheduled' ? addDays(ctx.today, interviewSlot % 5) : addDays(ctx.today, -(3 + Math.floor(R() * 10)));
      const hour = 9 + (interviewSlot % 4);
      interviewSlot++;
      interviewAt = `${day}T${String(hour).padStart(2, '0')}:${interviewSlot % 2 ? '30' : '00'}:00+03:00`;
      location = tertiary ? 'Admissions Office, Block A' : pick(['Principal’s office', 'Staffroom meeting room', 'Library']);
      panel = tertiary ? 'Registrar and Head of Department' : `${principalName.split(' ')[0]} and the ${levelName} class teacher`;
    }
    const decided = DECISIONS.includes(status) || status === 'accepted';
    const decidedAt = decided ? `${addDays(createdAt.slice(0, 10), 5 + Math.floor(R() * 14))}T10:00:00+03:00` : null;
    const stageAt = decidedAt ?? (status === 'submitted' ? createdAt : `${addDays(createdAt.slice(0, 10), 2 + Math.floor(R() * 5))}T11:00:00+03:00`);
    const app = { id: '', reference, intake_year: year, level_name: levelName, programme, first_name: firstName, last_name: lastName, gender: female ? 'female' : 'male', guardian_name: guardianName, guardian_phone: phone, guardian_email: email, consents, interview_at: interviewAt, interview_location: location, offer_text: null };
    const offerText = status === 'offered' || status === 'accepted' ? defaultOfferLetter(app, inst, { signatory: principalName, title: headTitle, feeNote, docs, replyBy: new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${addDays(ctx.today, 14)}T00:00:00Z`)) }) : null;

    const row = (
      await tx.query<{ id: string }>(
        `insert into admission_applications (institution_id, reference, intake_year, level_id, level_name, programme, first_name, last_name, gender, date_of_birth,
           previous_school, previous_level, guardian_name, guardian_phone, guardian_email, guardian_relationship, documents, consents, applicant_note, source, status,
           status_changed_at, decided_at, interview_at, interview_location, interview_panel, offer_text, offered_at, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29) returning id`,
        [
          ctx.institutionId, reference, year, ctx.levels[levelName].id, levelName, programme, firstName, lastName, female ? 'female' : 'male', dob,
          previousSchool, previousLevel, guardianName, phone, email, relationship, JSON.stringify(documents), JSON.stringify(consents),
          R() < 0.3 ? pick(['Her elder brother is already at the school.', 'We are relocating from Mombasa in January.', 'He loves football and music.', 'She needs a seat near the front (glasses).', 'Interested in boarding if available.']) : null,
          R() < 0.2 ? 'walk_in' : 'online', status, stageAt, decidedAt, interviewAt, location, panel, offerText, offerText ? decidedAt : null, createdAt,
        ],
      )
    ).rows[0];

    // Timeline: submitted → (reviewing) → (interview) → decision.
    const ev = (kind: string, body: string, to: string | null, at: string, from: string | null = null) =>
      tx.query(`insert into admission_events (institution_id, application_id, kind, body, from_status, to_status, author_user_id, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8)`, [
        ctx.institutionId, row.id, kind, body, from, to, kind === 'status' && !from ? null : ctx.users.principal, at,
      ]);
    await ev('status', 'Application submitted online', 'submitted', createdAt);
    if (status !== 'submitted') {
      const reviewAt = `${addDays(createdAt.slice(0, 10), 1)}T09:00:00+03:00`;
      await ev('status', 'Moved to reviewing', 'reviewing', reviewAt, 'submitted');
      if (R() < 0.5) await ev('note', pick(['Called the parent: documents will be brought on interview day.', 'Strong report from previous school.', 'Sibling already enrolled; priority placement.', 'Asked about transport from Kahawa West.']), null, reviewAt);
      if (interviewAt) await ev('interview', `Interview set${location ? ` · ${location}` : ''}`, 'interview_scheduled', `${addDays(reviewAt.slice(0, 10), 1)}T10:00:00+03:00`, 'reviewing');
      if (status !== 'reviewing' && status !== 'interview_scheduled' && decidedAt) {
        const label = { offered: 'Offer of a place made', accepted: 'Offer of a place made', waitlisted: 'Moved to waitlisted', rejected: 'Moved to not offered', withdrawn: 'Parent withdrew the application' }[status as string] ?? 'Updated';
        await ev(status === 'offered' || status === 'accepted' ? 'offer' : 'status', label, status === 'accepted' ? 'offered' : status, decidedAt, interviewAt ? 'interview_scheduled' : 'reviewing');
        if (status === 'accepted') await ev('status', 'Parent accepted the offer by phone', 'accepted', `${addDays(decidedAt.slice(0, 10), 2)}T12:00:00+03:00`, 'offered');
      } else if (status === 'withdrawn') {
        await ev('status', 'Parent withdrew the application', 'withdrawn', stageAt, 'reviewing');
      }
    }
  }
  await tx.query(`insert into admission_counters (institution_id, year, last) values ($1,$2,$3)`, [ctx.institutionId, year, seq]);
  await seedFaster(tx, ctx, year, levelNames, tertiary);
};

/** Places, reply dates, a waiting list and a returning round. Uses no random numbers, so other demo data stays the same. */
async function seedFaster(tx: Parameters<DemoSeed>[0], ctx: DemoContext, year: number, levelNames: string[], tertiary: boolean) {
  const long = (d: string) => new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
  // Most offers have two weeks; one ends soon and one has just ended.
  const offers = (await tx.query<{ id: string }>(`select id from admission_applications where institution_id = $1 and status = 'offered' order by reference`, [ctx.institutionId])).rows;
  for (const [i, o] of offers.entries()) {
    const by = addDays(ctx.today, i === 0 ? 2 : i === 1 ? -1 : 14);
    await tx.query(`update admission_applications set offer_reply_by = $2, offer_text = replace(offer_text, $3, $4) where id = $1`, [o.id, by, long(addDays(ctx.today, 14)), long(by)]);
  }
  // The last entry grade is nearly full with two children waiting; the others have room.
  const last = levelNames.length > 1 ? ctx.levels[levelNames[levelNames.length - 1]].id : null;
  if (last) {
    const moved = (
      await tx.query<{ id: string }>(
        `update admission_applications set status = 'waitlisted', status_changed_at = created_at + interval '1 hour', decided_at = created_at + interval '1 hour' where id in (
           select id from admission_applications where institution_id = $1 and level_id = $2 and status = 'submitted'
             and (select count(*) from admission_applications where institution_id = $1 and status = 'submitted') >= 4 order by created_at, reference limit 2) returning id`,
        [ctx.institutionId, last],
      )
    ).rows;
    for (const m of moved)
      await tx.query(`insert into admission_events (institution_id, application_id, kind, body, from_status, to_status, created_at) select institution_id, id, 'status', level_name || ' was full, so the child joined the waiting list', 'submitted', 'waitlisted', created_at + interval '1 hour' from admission_applications where id = $1`, [m.id]);
  }
  for (const n of levelNames) {
    const id = ctx.levels[n].id;
    const r = (
      await tx.query<{ taken: number; waiting: number }>(
        `select count(*) filter (where status in ('accepted','enrolled') or (status = 'offered' and offer_reply_by >= $3::date))::int as taken, count(*) filter (where status = 'waitlisted')::int as waiting
         from admission_applications where institution_id = $1 and level_id = $2 and intake_year = $4`,
        [ctx.institutionId, id, ctx.today, year],
      )
    ).rows[0];
    await tx.query(`insert into admission_places (institution_id, intake_year, level_id, places, updated_by) values ($1,$2,$3,$4,$5)`, [ctx.institutionId, year, id, id === last && r.waiting ? r.taken + 1 : r.taken + r.waiting + 24, ctx.users.principal]);
  }
  if (tertiary) return;
  if (ctx.type === 'comprehensive')
    await tx.query(`update admission_settings set deposit_amount = 5000, deposit_note = 'You can also pay at the school office.' where institution_id = $1`, [ctx.institutionId]);

  const round = (
    await tx.query<{ id: string }>(
      `insert into returning_rounds (institution_id, for_year, level_ids, reply_by, opened_by, created_at)
       select $1, $2, array_agg(distinct c.level_id), $3, $4, now() - interval '3 days' from classes c where c.institution_id = $1 returning id`,
      [ctx.institutionId, year, addDays(ctx.today, 21), ctx.users.principal],
    )
  ).rows[0];
  // Two in three families have answered, mostly yes. The demo parent has not, so the card shows.
  const own = new Set(ctx.parentChildren);
  const answers = ctx.students.map((s, i) => ({ id: s.id, answer: i % 3 === 2 ? null : i % 11 === 4 ? 'no' : i % 13 === 6 ? 'unsure' : 'yes' })).filter((x) => x.answer && !own.has(x.id));
  await tx.query(
    `insert into returning_answers (round_id, student_id, institution_id, answer, updated_at) select $1, x.id, $2, x.answer, now() - interval '1 day' from unnest($3::uuid[], $4::text[]) as x(id, answer)`,
    [round.id, ctx.institutionId, answers.map((x) => x.id), answers.map((x) => x.answer)],
  );
}
