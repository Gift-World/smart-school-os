import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requirePerm, requireTenant, requireModule, tenant, audit, can, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, forbidden, zDate, zUuid } from '../../core/lib/http.js';
import { localDate, addDays } from '../../core/lib/time.js';
import { learnerProgress } from './progress.js';
import { KIND_LABEL, levelForScore } from './cbe.js';
import {
  activeRubric, allRubrics, rubricById, ensureStrands, insertSuggestedStrands, resolvePeriod, listPeriods, pairScope, canRecord, canSeeClass,
  visibleLearner, classResultsScope, resultsScope, limitCard, termAggregates, levelSummary, buildReportCard, csvCell, seesAllClasses,
} from './service.js';

/**
 * CBE assessments, portfolios and report cards.
 * Staff endpoints need the `cbe` module plus assessments.* / reports.view; teachers are
 * confined to classes they are class teacher of or learning areas they teach.
 * Report cards are also readable by guardians (own children) and learners (self).
 */
export const assessmentRoutes = new Hono<Env>();

const STAFF = ['assessments.manage', 'assessments.record', 'reports.view'] as const;
const staff = (c: Context<Env>) => {
  const auth = requirePerm(c, ...STAFF);
  requireModule(auth, 'cbe');
  return auth;
};
const UUID = '{[0-9a-fA-F-]{36}}';
const idParam = (c: Context<Env>, name = 'id') => {
  const r = zUuid.safeParse(c.req.param(name));
  if (!r.success) throw new HttpError(404, 'Not found');
  return r.data;
};
const zKind = z.enum(['formative', 'summative', 'project', 'observation', 'written_test']);
const optText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

// ════════════════ Overview (cards for teachers, coverage for leaders)
assessmentRoutes.get('/assessments/overview', async (c) => {
  const auth = staff(c);
  const q = query(c, z.object({ periodId: zUuid.optional() }));
  const data = await tenant(auth, async (tx) => {
    const rubric = await activeRubric(tx, auth.institutionId);
    const period = await resolvePeriod(tx, q.periodId);
    const sc = await pairScope(tx, auth);
    const since = addDays(localDate(), -14);
    const areas = (
      await tx.query<any>(
        `with ac as (
           select a.id, a.class_id, a.subject_id, a.assessed_on,
             (select count(*) from assessment_results r join students x on x.id = r.student_id where r.assessment_id = a.id and x.class_id = a.class_id and x.status = 'active')::int as recorded
           from assessments a where a.period_id = $1),
         lc as (select class_id, count(*)::int as n from students where status = 'active' group by class_id)
         select cs.class_id as "classId", c.name as "className", cs.subject_id as "subjectId", s.name as "subjectName", t.full_name as "teacherName",
           (cs.teacher_id = $3 or c.class_teacher_id = $3) as "mine", coalesce(lc.n, 0) as learners,
           count(ac.id)::int as assessments, max(ac.assessed_on) as "lastAssessedOn", coalesce(sum(ac.recorded), 0)::int as recorded,
           count(ac.id) filter (where ac.recorded < coalesce(lc.n, 0))::int as pending,
           count(ac.id) filter (where ac.assessed_on >= $2)::int as recent
         from class_subjects cs join classes c on c.id = cs.class_id join subjects s on s.id = cs.subject_id
         left join staff t on t.id = cs.teacher_id left join lc on lc.class_id = cs.class_id
         left join ac on ac.class_id = cs.class_id and ac.subject_id = cs.subject_id
         where ${sc.where.replaceAll('$SID', '$3')}
         group by cs.class_id, c.name, cs.subject_id, s.name, t.full_name, cs.teacher_id, c.class_teacher_id, lc.n
         order by c.name, s.name`,
        [period.id, since, sc.staffId],
      )
    ).rows.map((r) => ({ ...r, mine: !!r.mine, expected: r.assessments * r.learners, recordedPct: r.assessments && r.learners ? Math.round((100 * r.recorded) / (r.assessments * r.learners)) : null }));
    const withAny = areas.filter((a) => a.assessments > 0).length;
    const withRecent = areas.filter((a) => a.recent > 0).length;
    const expected = areas.reduce((s, a) => s + a.expected, 0);
    const recorded = areas.reduce((s, a) => s + a.recorded, 0);
    return {
      period,
      periods: await listPeriods(tx),
      rubric,
      canManage: can(auth, 'assessments.manage'),
      canRecord: can(auth, 'assessments.record', 'assessments.manage'),
      seesAll: seesAllClasses(auth),
      areas,
      totals: {
        areas: areas.length,
        coveragePct: areas.length ? Math.round((100 * withAny) / areas.length) : null,
        recentCoveragePct: areas.length ? Math.round((100 * withRecent) / areas.length) : null,
        recordedPct: expected ? Math.round((100 * recorded) / expected) : null,
        assessments: areas.reduce((s, a) => s + a.assessments, 0),
        pending: areas.reduce((s, a) => s + a.pending, 0),
      },
    };
  });
  return c.json(data);
});

// ════════════════ Rubrics
assessmentRoutes.get('/assessments/rubrics', async (c) => {
  const auth = staff(c);
  return c.json(
    await tenant(auth, async (tx) => {
      await activeRubric(tx, auth.institutionId);
      return allRubrics(tx);
    }),
  );
});

assessmentRoutes.put('/assessments/rubrics/active', async (c) => {
  const auth = requirePerm(c, 'assessments.manage');
  requireModule(auth, 'cbe');
  const input = await body(c, z.object({ scale: z.enum(['cbe4', 'jss8']) }));
  return c.json(
    await tenant(auth, async (tx) => {
      await activeRubric(tx, auth.institutionId);
      await tx.query(`update rubrics set is_active = false where is_active`);
      await tx.query(`update rubrics set is_active = true where scale = $1`, [input.scale]);
      await audit(tx, auth, 'rubric.activated', 'rubric', null, { scale: input.scale });
      return activeRubric(tx, auth.institutionId);
    }),
  );
});

assessmentRoutes.patch(`/assessments/rubrics/:id${UUID}`, async (c) => {
  const auth = requirePerm(c, 'assessments.manage');
  requireModule(auth, 'cbe');
  const id = idParam(c);
  const input = await body(
    c,
    z.object({
      levels: z.array(z.object({ code: z.string(), label: z.string().trim().min(2).max(60).optional(), descriptor: z.string().trim().min(2).max(400).optional(), minPercent: z.number().min(0).max(100).optional() })).min(1).max(10),
    }),
  );
  return c.json(
    await tenant(auth, async (tx) => {
      const r = await rubricById(tx, id);
      const levels = r.levels.map((l) => {
        const u = input.levels.find((x) => x.code === l.code);
        return u ? { ...l, label: u.label ?? l.label, descriptor: u.descriptor ?? l.descriptor, minPercent: u.minPercent ?? l.minPercent } : l;
      });
      for (let i = 1; i < levels.length; i++)
        if (levels[i].minPercent >= levels[i - 1].minPercent) throw new HttpError(422, 'Score thresholds must decrease from the highest level to the lowest');
      if (levels[levels.length - 1].minPercent !== 0) throw new HttpError(422, 'The lowest level must start at 0% so every score maps to a level');
      await tx.query(`update rubrics set levels = $2::jsonb where id = $1`, [id, JSON.stringify(levels)]);
      await audit(tx, auth, 'rubric.updated', 'rubric', id);
      return rubricById(tx, id);
    }),
  );
});

// ════════════════ Strands & sub-strands
assessmentRoutes.get('/assessments/strands', async (c) => {
  const auth = staff(c);
  const q = query(c, z.object({ subjectId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      await ensureStrands(tx, auth.institutionId);
      const rows = (
        await tx.query<any>(
          `select id, subject_id as "subjectId", parent_id as "parentId", name, sort_order as "sortOrder" from strands ${q.subjectId ? 'where subject_id = $1' : ''} order by sort_order, name`,
          q.subjectId ? [q.subjectId] : [],
        )
      ).rows;
      return rows.filter((r) => !r.parentId).map((r) => ({ ...r, subStrands: rows.filter((s) => s.parentId === r.id) }));
    }),
  );
});

assessmentRoutes.post('/assessments/strands', async (c) => {
  const auth = requirePerm(c, 'assessments.manage');
  requireModule(auth, 'cbe');
  const input = await body(c, z.object({ subjectId: zUuid, parentId: zUuid.optional().nullable(), name: z.string().trim().min(2, 'Enter a name').max(120) }));
  const row = await tenant(auth, async (tx) => {
    if (!(await tx.query('select 1 from subjects where id = $1', [input.subjectId])).rows.length) throw new HttpError(422, 'Choose a learning area', { subjectId: ['Not found'] });
    if (input.parentId) {
      const p = (await tx.query<{ subject_id: string; parent_id: string | null }>('select subject_id, parent_id from strands where id = $1', [input.parentId])).rows[0];
      if (!p || p.subject_id !== input.subjectId || p.parent_id) throw new HttpError(422, 'Choose a strand of this learning area', { parentId: ['Invalid'] });
    }
    const order = (await tx.query<{ n: number }>(`select coalesce(max(sort_order), -1) + 1 as n from strands where subject_id = $1 and parent_id is not distinct from $2`, [input.subjectId, input.parentId ?? null])).rows[0].n;
    const r = (await tx.query<any>(`insert into strands (institution_id, subject_id, parent_id, name, sort_order) values ($1,$2,$3,$4,$5) returning id, subject_id as "subjectId", parent_id as "parentId", name, sort_order as "sortOrder"`, [auth.institutionId, input.subjectId, input.parentId ?? null, input.name, order])).rows[0];
    await audit(tx, auth, 'strand.created', 'strand', r.id, { name: input.name });
    return r;
  });
  return c.json(row, 201);
});

assessmentRoutes.post('/assessments/strands/suggested', async (c) => {
  const auth = requirePerm(c, 'assessments.manage');
  requireModule(auth, 'cbe');
  const input = await body(c, z.object({ subjectId: zUuid.optional() }));
  const n = await tenant(auth, (tx) => insertSuggestedStrands(tx, auth.institutionId, input.subjectId ? [input.subjectId] : undefined));
  return c.json({ added: n });
});

assessmentRoutes.patch(`/assessments/strands/:id${UUID}`, async (c) => {
  const auth = requirePerm(c, 'assessments.manage');
  requireModule(auth, 'cbe');
  const id = idParam(c);
  const input = await body(c, z.object({ name: z.string().trim().min(2).max(120).optional(), sortOrder: z.number().int().min(0).max(999).optional() }));
  const row = await tenant(auth, async (tx) => {
    const r = (await tx.query<any>(`update strands set name = coalesce($2, name), sort_order = coalesce($3, sort_order) where id = $1 returning id, subject_id as "subjectId", parent_id as "parentId", name, sort_order as "sortOrder"`, [id, input.name ?? null, input.sortOrder ?? null])).rows[0];
    if (!r) throw new HttpError(404, 'Strand not found');
    await audit(tx, auth, 'strand.updated', 'strand', id, input);
    return r;
  });
  return c.json(row);
});

assessmentRoutes.delete(`/assessments/strands/:id${UUID}`, async (c) => {
  const auth = requirePerm(c, 'assessments.manage');
  requireModule(auth, 'cbe');
  const id = idParam(c);
  await tenant(auth, async (tx) => {
    const r = await tx.query(`delete from strands where id = $1 returning id`, [id]);
    if (!r.rows.length) throw new HttpError(404, 'Strand not found');
    await audit(tx, auth, 'strand.deleted', 'strand', id);
  });
  return c.json({ ok: true });
});

// ════════════════ Class summary (learners × learning areas)
assessmentRoutes.get('/assessments/summary', async (c) => {
  const auth = staff(c);
  const q = query(c, z.object({ classId: zUuid, periodId: zUuid.optional() }));
  return c.json(await tenant(auth, (tx) => classSummary(tx, auth, q.classId, q.periodId)));
});

async function classSummary(tx: Parameters<Parameters<typeof tenant>[1]>[0], auth: TenantAuth, classId: string, periodId?: string) {
  const cls = (await tx.query<any>(`select c.id, c.name, l.name as "levelName" from classes c join levels l on l.id = c.level_id where c.id = $1`, [classId])).rows[0];
  if (!cls) throw new HttpError(404, 'Class not found');
  if (!(await canSeeClass(tx, auth, classId))) throw forbidden('You can only view classes you teach');
  const scope = await classResultsScope(tx, auth, classId);
  const period = await resolvePeriod(tx, periodId);
  const rubric = await activeRubric(tx, auth.institutionId);
  const subjects = (await tx.query<{ id: string; name: string }>(`select s.id, s.name from class_subjects cs join subjects s on s.id = cs.subject_id where cs.class_id = $1 order by s.name`, [classId])).rows.filter((x) => scope === 'all' || scope.includes(x.id));
  const learners = (await tx.query<any>(`select id, first_name as "firstName", last_name as "lastName", admission_no as "admissionNo", upi, gender from students where class_id = $1 and status = 'active' order by first_name, last_name`, [classId])).rows;
  const agg = await termAggregates(tx, period.id, learners.map((l) => l.id), rubric);
  const rows = learners.map((l) => {
    const a = agg.get(l.id);
    const areas: Record<string, ReturnType<typeof levelSummary> & { assessments: number }> = {};
    for (const s of subjects) {
      const g = a?.get(s.id);
      if (g) areas[s.id] = { ...levelSummary(rubric, g.sum / g.n), assessments: g.n };
    }
    const vals = Object.values(areas);
    const overall = vals.length ? levelSummary(rubric, vals.reduce((s, v) => s + v.avgPoints, 0) / vals.length) : null;
    const belowCount = vals.filter((v) => v.band === 'AE' || v.band === 'BE').length;
    return { ...l, areas, overall, belowCount, flagged: belowCount >= 2 };
  });
  const areaAverages = subjects.map((s) => {
    const vals = rows.map((r) => r.areas[s.id]).filter(Boolean);
    return { subjectId: s.id, ...(vals.length ? levelSummary(rubric, vals.reduce((x, v) => x + v.avgPoints, 0) / vals.length) : { avgPoints: null, level: null, levelLabel: null, band: null }), assessed: vals.length };
  });
  return { class: cls, period, rubric, subjects, learners: rows, areaAverages, limited: scope !== 'all' };
}

// ════════════════ KNEC SBA export (CSV)
assessmentRoutes.get('/assessments/export', async (c) => {
  const auth = staff(c);
  const q = query(c, z.object({ classId: zUuid, periodId: zUuid.optional() }));
  const { csv, filename } = await tenant(auth, async (tx) => {
    const s = await classSummary(tx, auth, q.classId, q.periodId);
    const header = ['Admission No', 'UPI / Assessment No', 'Learner Name', 'Gender', ...s.subjects.map((x) => x.name), 'Overall'];
    const lines = [header, ...s.learners.map((l) => [l.admissionNo, l.upi ?? '', `${l.firstName} ${l.lastName}`, l.gender === 'female' ? 'F' : l.gender === 'male' ? 'M' : '', ...s.subjects.map((x) => l.areas[x.id]?.level ?? ''), l.overall?.level ?? ''])];
    await audit(tx, auth, 'assessments.exported', 'class', q.classId, { periodId: s.period.id, format: 'knec_sba_csv' });
    const slug = (v: string) => v.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return { csv: '﻿' + lines.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n', filename: `SBA-${slug(s.class.name)}-${slug(s.period.name)}.csv` };
  });
  return c.body(csv, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' });
});

// ════════════════ Insights (consumed by the principal dashboard)
/**
 * Response:
 * {
 *   period: { id, name, startsOn, endsOn, isCurrent },
 *   generatedAt: ISO string,
 *   counts: { learnersBelowExpectation, staleAreas, pendingRecording },
 *   learnersBelowExpectation: [{ studentId, name, admissionNo, classId, className,
 *       areas: [{ subjectId, subjectName, avgPoints, level, band }] }],      // AE/BE average in 2+ areas
 *   staleAreas: [{ classId, className, subjectId, subjectName, teacherName, lastAssessedOn | null, daysSince | null }], // nothing in 14 days
 *   pendingRecording: [{ assessmentId, title, kind, assessedOn, classId, className, subjectId, subjectName, createdBy, recorded, learners }]
 * }
 * Managers / report viewers see the whole school; teachers see classes they teach.
 */
assessmentRoutes.get('/assessments/insights', async (c) => {
  const auth = staff(c);
  const q = query(c, z.object({ periodId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const period = await resolvePeriod(tx, q.periodId);
      const rubric = await activeRubric(tx, auth.institutionId);
      const sc = await pairScope(tx, auth);
      const where = sc.where.replaceAll('$SID', '$2');
      const today = localDate();
      const since = addDays(today, -14);

      const pairs = (
        await tx.query<any>(
          `select cs.class_id as "classId", c.name as "className", cs.subject_id as "subjectId", s.name as "subjectName", t.full_name as "teacherName",
             (select max(a.assessed_on) from assessments a where a.class_id = cs.class_id and a.subject_id = cs.subject_id and a.period_id = $1) as "lastAssessedOn"
           from class_subjects cs join classes c on c.id = cs.class_id join subjects s on s.id = cs.subject_id left join staff t on t.id = cs.teacher_id
           where ${where} and exists (select 1 from students x where x.class_id = cs.class_id and x.status = 'active')
           order by c.name, s.name`,
          [period.id, sc.staffId],
        )
      ).rows;
      const dayMs = 86400000;
      const staleAreas = pairs
        .filter((p) => !p.lastAssessedOn || p.lastAssessedOn < since)
        .map((p) => ({ ...p, daysSince: p.lastAssessedOn ? Math.round((Date.parse(today) - Date.parse(p.lastAssessedOn)) / dayMs) : null }));

      const pendingRecording = (
        await tx.query<any>(
          `select a.id as "assessmentId", a.title, a.kind, a.assessed_on as "assessedOn", a.class_id as "classId", c.name as "className", a.subject_id as "subjectId", s.name as "subjectName",
             u.full_name as "createdBy",
             (select count(*) from assessment_results r join students x on x.id = r.student_id where r.assessment_id = a.id and x.class_id = a.class_id and x.status = 'active')::int as recorded,
             (select count(*) from students x where x.class_id = a.class_id and x.status = 'active')::int as learners
           from assessments a join classes c on c.id = a.class_id join subjects s on s.id = a.subject_id
           join class_subjects cs on cs.class_id = a.class_id and cs.subject_id = a.subject_id
           left join users u on u.id = a.created_by
           where a.period_id = $1 and a.assessed_on <= $3 and ${where}
           order by a.assessed_on`,
          [period.id, sc.staffId, today],
        )
      ).rows.filter((r) => r.recorded < r.learners);

      const classIds = [...new Set(pairs.map((p) => p.classId))];
      const learners = classIds.length
        ? (await tx.query<any>(`select s.id, s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", s.class_id as "classId", c.name as "className" from students s join classes c on c.id = s.class_id where s.class_id = any($1::uuid[]) and s.status = 'active'`, [classIds])).rows
        : [];
      const agg = await termAggregates(tx, period.id, learners.map((l) => l.id), rubric);
      const subjectNames = new Map(pairs.map((p) => [p.subjectId, p.subjectName]));
      const allowed = new Set(pairs.map((p) => `${p.classId}:${p.subjectId}`));
      const learnersBelowExpectation = learners
        .map((l) => {
          const areas = [...(agg.get(l.id) ?? new Map()).entries()]
            .filter(([sid]) => allowed.has(`${l.classId}:${sid}`))
            .map(([sid, g]) => ({ subjectId: sid, subjectName: subjectNames.get(sid) ?? '', ...levelSummary(rubric, g.sum / g.n) }))
            .filter((a) => a.band === 'AE' || a.band === 'BE')
            .sort((a, b) => a.avgPoints - b.avgPoints)
            .map(({ levelLabel: _l, ...a }) => a);
          return { studentId: l.id, name: l.name, admissionNo: l.admissionNo, classId: l.classId, className: l.className, areas };
        })
        .filter((l) => l.areas.length >= 2)
        .sort((a, b) => b.areas.length - a.areas.length || a.areas[0].avgPoints - b.areas[0].avgPoints);

      return {
        period,
        generatedAt: new Date().toISOString(),
        counts: { learnersBelowExpectation: learnersBelowExpectation.length, staleAreas: staleAreas.length, pendingRecording: pendingRecording.length },
        learnersBelowExpectation,
        staleAreas,
        pendingRecording,
      };
    }),
  );
});

// ════════════════ Portfolio evidence
assessmentRoutes.get('/assessments/portfolio', async (c) => {
  const auth = requireTenant(c);
  requireModule(auth, 'cbe');
  const q = query(c, z.object({ studentId: zUuid, subjectId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await visibleLearner(tx, auth, q.studentId))) throw new HttpError(404, 'Learner not found');
      return (
        await tx.query(
          `select p.id, p.subject_id as "subjectId", s.name as "subjectName", p.title, p.note, p.link_url as "linkUrl", p.evidence_date as "evidenceDate",
             u.full_name as "addedBy", p.added_by = $3 as "mine", p.created_at as "createdAt"
           from portfolio_items p join subjects s on s.id = p.subject_id left join users u on u.id = p.added_by
           where p.student_id = $1 ${q.subjectId ? 'and p.subject_id = $2' : 'and $2::uuid is null'} order by p.evidence_date desc, p.created_at desc limit 200`,
          [q.studentId, q.subjectId ?? null, auth.user.id],
        )
      ).rows;
    }),
  );
});

assessmentRoutes.post('/assessments/portfolio', async (c) => {
  const auth = requirePerm(c, 'assessments.record', 'assessments.manage');
  requireModule(auth, 'cbe');
  const input = await body(
    c,
    z.object({
      studentId: zUuid,
      subjectId: zUuid,
      title: z.string().trim().min(2, 'Give the evidence a title').max(160),
      note: optText(1000),
      linkUrl: z.union([z.string().trim().url('Enter a full link starting with https://').regex(/^https?:\/\//, 'Enter a full link starting with https://'), z.literal('')]).optional().nullable().transform((v) => (v ? v : null)),
      evidenceDate: zDate.optional(),
    }),
  );
  const row = await tenant(auth, async (tx) => {
    const s = (await tx.query<{ class_id: string | null }>(`select class_id from students where id = $1 and status = 'active'`, [input.studentId])).rows[0];
    if (!s?.class_id) throw new HttpError(404, 'Learner not found');
    if (!(await canRecord(tx, auth, s.class_id, input.subjectId))) throw forbidden('You can only add evidence for learning areas you teach');
    const date = input.evidenceDate ?? localDate();
    const period = (await tx.query<{ id: string }>(`select id from academic_periods where $1::date between starts_on and ends_on order by is_current desc limit 1`, [date])).rows[0];
    const r = (
      await tx.query<any>(
        `insert into portfolio_items (institution_id, student_id, subject_id, period_id, title, note, link_url, evidence_date, added_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         returning id, subject_id as "subjectId", title, note, link_url as "linkUrl", evidence_date as "evidenceDate"`,
        [auth.institutionId, input.studentId, input.subjectId, period?.id ?? null, input.title, input.note, input.linkUrl, date, auth.user.id],
      )
    ).rows[0];
    await audit(tx, auth, 'portfolio.added', 'student', input.studentId, { itemId: r.id, subjectId: input.subjectId });
    return { ...r, addedBy: auth.user.fullName, mine: true };
  });
  return c.json(row, 201);
});

assessmentRoutes.delete(`/assessments/portfolio/:id${UUID}`, async (c) => {
  const auth = requirePerm(c, 'assessments.record', 'assessments.manage');
  requireModule(auth, 'cbe');
  const id = idParam(c);
  await tenant(auth, async (tx) => {
    const p = (await tx.query<{ added_by: string | null; student_id: string }>(`select added_by, student_id from portfolio_items where id = $1`, [id])).rows[0];
    if (!p) throw new HttpError(404, 'Evidence not found');
    if (p.added_by !== auth.user.id && !can(auth, 'assessments.manage')) throw forbidden('Only the teacher who added this evidence can remove it');
    await tx.query(`delete from portfolio_items where id = $1`, [id]);
    await audit(tx, auth, 'portfolio.removed', 'student', p.student_id, { itemId: id });
  });
  return c.json({ ok: true });
});

// ════════════════ Assessments
assessmentRoutes.get('/assessments', async (c) => {
  const auth = staff(c);
  const q = query(c, z.object({ classId: zUuid.optional(), subjectId: zUuid.optional(), periodId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const period = await resolvePeriod(tx, q.periodId);
      const sc = await pairScope(tx, auth);
      const params: unknown[] = [period.id, sc.staffId];
      let where = `a.period_id = $1 and ${sc.where.replaceAll('$SID', '$2')}`;
      if (q.classId) where += ` and a.class_id = $${params.push(q.classId)}`;
      if (q.subjectId) where += ` and a.subject_id = $${params.push(q.subjectId)}`;
      return (
        await tx.query(
          `select a.id, a.title, a.kind, a.assessed_on as "assessedOn", a.max_score as "maxScore", a.class_id as "classId", c.name as "className",
             a.subject_id as "subjectId", s.name as "subjectName", st.name as "strandName", ss.name as "subStrandName", u.full_name as "createdBy",
             (select count(*) from assessment_results r join students x on x.id = r.student_id where r.assessment_id = a.id and x.class_id = a.class_id and x.status = 'active')::int as recorded,
             (select count(*) from students x where x.class_id = a.class_id and x.status = 'active')::int as learners
           from assessments a join classes c on c.id = a.class_id join subjects s on s.id = a.subject_id
           left join class_subjects cs on cs.class_id = a.class_id and cs.subject_id = a.subject_id
           left join strands st on st.id = a.strand_id left join strands ss on ss.id = a.sub_strand_id left join users u on u.id = a.created_by
           where ${where} order by a.assessed_on desc, a.created_at desc limit 300`,
          params,
        )
      ).rows;
    }),
  );
});

const createSchema = z.object({
  classId: zUuid,
  subjectId: zUuid,
  periodId: zUuid.optional(),
  kind: zKind,
  title: z.string().trim().min(2, 'Give the assessment a title').max(160),
  description: optText(1000),
  assessedOn: zDate.optional(),
  maxScore: z.number().positive().max(1000).optional().nullable(),
  strandId: zUuid.optional().nullable(),
  subStrandId: zUuid.optional().nullable(),
});

async function checkStrands(tx: Parameters<Parameters<typeof tenant>[1]>[0], subjectId: string, strandId?: string | null, subStrandId?: string | null) {
  if (strandId) {
    const s = (await tx.query<{ subject_id: string; parent_id: string | null }>(`select subject_id, parent_id from strands where id = $1`, [strandId])).rows[0];
    if (!s || s.subject_id !== subjectId || s.parent_id) throw new HttpError(422, 'Choose a strand of this learning area', { strandId: ['Invalid'] });
  }
  if (subStrandId) {
    const s = (await tx.query<{ parent_id: string | null }>(`select parent_id from strands where id = $1`, [subStrandId])).rows[0];
    if (!s || !strandId || s.parent_id !== strandId) throw new HttpError(422, 'Choose a sub-strand of the selected strand', { subStrandId: ['Invalid'] });
  }
}

assessmentRoutes.post('/assessments', async (c) => {
  const auth = requirePerm(c, 'assessments.record', 'assessments.manage');
  requireModule(auth, 'cbe');
  const input = await body(c, createSchema);
  const row = await tenant(auth, async (tx) => {
    if (!(await tx.query(`select 1 from class_subjects where class_id = $1 and subject_id = $2`, [input.classId, input.subjectId])).rows.length)
      throw new HttpError(422, 'That learning area is not offered in this class', { subjectId: ['Not offered in this class'] });
    if (!(await canRecord(tx, auth, input.classId, input.subjectId))) throw forbidden('You can only create assessments for classes and learning areas you teach');
    await checkStrands(tx, input.subjectId, input.strandId, input.subStrandId);
    const period = await resolvePeriod(tx, input.periodId);
    const rubric = await activeRubric(tx, auth.institutionId);
    const maxScore = input.kind === 'written_test' ? (input.maxScore ?? null) : null;
    const r = (
      await tx.query<{ id: string }>(
        `insert into assessments (institution_id, class_id, subject_id, period_id, rubric_id, strand_id, sub_strand_id, kind, title, description, assessed_on, max_score, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
        [auth.institutionId, input.classId, input.subjectId, period.id, rubric.id, input.strandId ?? null, input.subStrandId ?? null, input.kind, input.title, input.description, input.assessedOn ?? localDate(), maxScore, auth.user.id],
      )
    ).rows[0];
    await audit(tx, auth, 'assessment.created', 'assessment', r.id, { classId: input.classId, subjectId: input.subjectId, kind: input.kind });
    return r;
  });
  return c.json(row, 201);
});

async function loadAssessment(tx: Parameters<Parameters<typeof tenant>[1]>[0], id: string) {
  const a = (
    await tx.query<any>(
      `select a.id, a.title, a.kind, a.description, a.assessed_on as "assessedOn", a.max_score as "maxScore", a.class_id as "classId", c.name as "className",
         a.subject_id as "subjectId", s.name as "subjectName", a.period_id as "periodId", p.name as "periodName", a.rubric_id as "rubricId",
         a.strand_id as "strandId", st.name as "strandName", a.sub_strand_id as "subStrandId", ss.name as "subStrandName",
         a.created_by as "createdById", u.full_name as "createdBy", a.created_at as "createdAt"
       from assessments a join classes c on c.id = a.class_id join subjects s on s.id = a.subject_id join academic_periods p on p.id = a.period_id
       left join strands st on st.id = a.strand_id left join strands ss on ss.id = a.sub_strand_id left join users u on u.id = a.created_by
       where a.id = $1`,
      [id],
    )
  ).rows[0];
  if (!a) throw new HttpError(404, 'Assessment not found');
  return a;
}

assessmentRoutes.get(`/assessments/:id${UUID}`, async (c) => {
  const auth = staff(c);
  const id = idParam(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const a = await loadAssessment(tx, id);
      const mayRecord = await canRecord(tx, auth, a.classId, a.subjectId);
      if (!mayRecord && !(await canSeeClass(tx, auth, a.classId))) throw forbidden('You can only view assessments for classes you teach');
      const rubric = await rubricById(tx, a.rubricId);
      const learners = (
        await tx.query(
          `select x.id as "studentId", x.first_name as "firstName", x.last_name as "lastName", x.admission_no as "admissionNo", x.gender,
             r.level_code as "levelCode", r.points, r.score, r.comment, r.recorded_at as "recordedAt",
             (select count(*) from portfolio_items p where p.student_id = x.id and p.subject_id = $2)::int as "portfolioItems"
           from students x left join assessment_results r on r.student_id = x.id and r.assessment_id = $1
           where x.class_id = $3 and x.status = 'active' order by x.first_name, x.last_name`,
          [id, a.subjectId, a.classId],
        )
      ).rows;
      const { createdById, ...rest } = a;
      return {
        ...rest,
        kindLabel: KIND_LABEL[a.kind],
        rubric,
        learners,
        recorded: learners.filter((l: any) => l.levelCode).length,
        canEdit: mayRecord,
        canDelete: mayRecord && (createdById === auth.user.id || can(auth, 'assessments.manage')),
      };
    }),
  );
});

assessmentRoutes.patch(`/assessments/:id${UUID}`, async (c) => {
  const auth = requirePerm(c, 'assessments.record', 'assessments.manage');
  requireModule(auth, 'cbe');
  const id = idParam(c);
  const input = await body(c, createSchema.pick({ title: true, kind: true, description: true, assessedOn: true, maxScore: true, strandId: true, subStrandId: true }).partial());
  await tenant(auth, async (tx) => {
    const a = await loadAssessment(tx, id);
    if (!(await canRecord(tx, auth, a.classId, a.subjectId))) throw forbidden();
    const strandId = input.strandId !== undefined ? input.strandId : a.strandId;
    const subStrandId = input.subStrandId !== undefined ? input.subStrandId : input.strandId !== undefined ? null : a.subStrandId;
    await checkStrands(tx, a.subjectId, strandId, subStrandId);
    const kind = input.kind ?? a.kind;
    const maxScore = kind === 'written_test' ? (input.maxScore !== undefined ? input.maxScore : a.maxScore) : null;
    await tx.query(
      `update assessments set title = $2, kind = $3, description = $4, assessed_on = $5, max_score = $6, strand_id = $7, sub_strand_id = $8 where id = $1`,
      [id, input.title ?? a.title, kind, input.description !== undefined ? input.description : a.description, input.assessedOn ?? a.assessedOn, maxScore, strandId ?? null, subStrandId ?? null],
    );
    await audit(tx, auth, 'assessment.updated', 'assessment', id, input);
  });
  return c.json({ ok: true });
});

assessmentRoutes.delete(`/assessments/:id${UUID}`, async (c) => {
  const auth = requirePerm(c, 'assessments.record', 'assessments.manage');
  requireModule(auth, 'cbe');
  const id = idParam(c);
  await tenant(auth, async (tx) => {
    const a = await loadAssessment(tx, id);
    if (!(await canRecord(tx, auth, a.classId, a.subjectId)) || (a.createdById !== auth.user.id && !can(auth, 'assessments.manage'))) throw forbidden('Only the teacher who created this assessment can delete it');
    await tx.query(`delete from assessments where id = $1`, [id]);
    await audit(tx, auth, 'assessment.deleted', 'assessment', id, { title: a.title });
  });
  return c.json({ ok: true });
});

/** Bulk upsert of results. Idempotent: re-sending the same payload changes nothing. */
assessmentRoutes.put(`/assessments/:id${UUID}/results`, async (c) => {
  const auth = requirePerm(c, 'assessments.record', 'assessments.manage');
  requireModule(auth, 'cbe');
  const id = idParam(c);
  const input = await body(
    c,
    z.object({
      results: z
        .array(z.object({ studentId: zUuid, levelCode: z.string().trim().max(8).optional().nullable(), score: z.number().min(0).max(1000).optional().nullable(), comment: optText(500) }))
        .min(1)
        .max(300),
    }),
  );
  const out = await tenant(auth, async (tx) => {
    const a = await loadAssessment(tx, id);
    if (!(await canRecord(tx, auth, a.classId, a.subjectId))) throw forbidden('You can only record results for classes and learning areas you teach');
    const rubric = await rubricById(tx, a.rubricId);
    const inClass = new Set((await tx.query<{ id: string }>(`select id from students where class_id = $1 and status = 'active'`, [a.classId])).rows.map((r) => r.id));
    const seen = new Set<string>();
    let saved = 0, cleared = 0;
    for (const [i, r] of input.results.entries()) {
      if (!inClass.has(r.studentId)) throw new HttpError(422, 'A learner in this list is not in the class', { [`results.${i}.studentId`]: ['Not in this class'] });
      if (seen.has(r.studentId)) throw new HttpError(422, 'Each learner can appear only once', { [`results.${i}.studentId`]: ['Duplicate'] });
      seen.add(r.studentId);
      let level = r.levelCode ? rubric.levels.find((l) => l.code === r.levelCode!.toUpperCase()) : undefined;
      if (r.levelCode && !level) throw new HttpError(422, `Unknown level "${r.levelCode}"`, { [`results.${i}.levelCode`]: ['Unknown level'] });
      const score = r.score ?? null;
      if (score != null) {
        if (!a.maxScore) throw new HttpError(422, 'This assessment is not scored; choose a level instead', { [`results.${i}.score`]: ['Not scored'] });
        if (score > a.maxScore) throw new HttpError(422, `Score cannot be more than ${a.maxScore}`, { [`results.${i}.score`]: [`Out of ${a.maxScore}`] });
        level = levelForScore(rubric, score, a.maxScore);
      }
      if (!level) {
        cleared += (await tx.query(`delete from assessment_results where assessment_id = $1 and student_id = $2 returning id`, [id, r.studentId])).rows.length;
        continue;
      }
      await tx.query(
        `insert into assessment_results (institution_id, assessment_id, student_id, level_code, points, score, comment, recorded_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8)
         on conflict (assessment_id, student_id) do update set level_code = excluded.level_code, points = excluded.points, score = excluded.score, comment = excluded.comment,
           recorded_by = case when (assessment_results.level_code, assessment_results.score, assessment_results.comment) is not distinct from (excluded.level_code, excluded.score, excluded.comment) then assessment_results.recorded_by else excluded.recorded_by end,
           recorded_at = case when (assessment_results.level_code, assessment_results.score, assessment_results.comment) is not distinct from (excluded.level_code, excluded.score, excluded.comment) then assessment_results.recorded_at else now() end`,
        [auth.institutionId, id, r.studentId, level.code, level.points, score, r.comment, auth.user.id],
      );
      saved++;
    }
    const recorded = (await tx.query<{ n: number }>(`select count(*)::int as n from assessment_results r join students x on x.id = r.student_id where r.assessment_id = $1 and x.class_id = $2 and x.status = 'active'`, [id, a.classId])).rows[0].n;
    await audit(tx, auth, 'assessment.results_recorded', 'assessment', id, { saved, cleared });
    return { saved, cleared, recorded, learners: inClass.size };
  });
  return c.json(out);
});

// ════════════════ One learner over time (staff in scope, their guardians, or the learner)
assessmentRoutes.get(`/assessments/progress/:studentId${UUID}`, async (c) => {
  const auth = requireTenant(c);
  if (!can(auth, ...STAFF, 'children.view', 'self.view')) throw forbidden();
  requireModule(auth, 'cbe');
  const studentId = idParam(c, 'studentId');
  return c.json(
    await tenant(auth, async (tx) => {
      const learner = await visibleLearner(tx, auth, studentId);
      if (!learner) throw new HttpError(404, 'Learner not found');
      return learnerProgress(tx, auth, learner, await resultsScope(tx, auth, learner));
    }),
  );
});

// ════════════════ Report cards
/**
 * Report cards for a whole class and term, for bulk printing. Paged (offset/limit) so the
 * browser can show progress while it builds a large class; `onlyComplete` skips learners
 * missing results in any learning area.
 */
assessmentRoutes.get('/report-cards/class', async (c) => {
  const auth = staff(c);
  const q = query(
    c,
    z.object({
      classId: zUuid,
      periodId: zUuid.optional(),
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(25).default(10),
      onlyComplete: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    }),
  );
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await canSeeClass(tx, auth, q.classId))) throw new HttpError(404, 'Class not found');
      const cls = (await tx.query<{ name: string }>(`select name from classes where id = $1`, [q.classId])).rows[0];
      if (!cls) throw new HttpError(404, 'Class not found');
      const ids = (await tx.query<{ id: string }>(`select id from students where class_id = $1 and status = 'active' order by first_name, last_name`, [q.classId])).rows.map((r) => r.id);
      const cards = [];
      for (const id of ids.slice(q.offset, q.offset + q.limit)) {
        const learner = await visibleLearner(tx, auth, id);
        if (!learner) continue;
        const card = await buildReportCard(tx, auth, learner, q.periodId);
        if (q.onlyComplete && !card.complete) continue;
        cards.push(limitCard(card, await resultsScope(tx, auth, learner)));
      }
      return { className: cls.name, total: ids.length, offset: q.offset, nextOffset: q.offset + q.limit < ids.length ? q.offset + q.limit : null, cards };
    }),
  );
});

assessmentRoutes.get(`/report-cards/:studentId${UUID}`, async (c) => {
  const auth = requireTenant(c);
  if (!can(auth, ...STAFF, 'children.view', 'self.view')) throw forbidden();
  requireModule(auth, 'cbe');
  const studentId = idParam(c, 'studentId');
  const q = query(c, z.object({ periodId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const learner = await visibleLearner(tx, auth, studentId);
      if (!learner) throw new HttpError(404, 'Report card not found');
      const card = await buildReportCard(tx, auth, learner, q.periodId);
      return { ...limitCard(card, await resultsScope(tx, auth, learner)), periods: await listPeriods(tx) };
    }),
  );
});

assessmentRoutes.patch(`/report-cards/:studentId${UUID}`, async (c) => {
  const auth = requirePerm(c, 'assessments.record', 'assessments.manage');
  requireModule(auth, 'cbe');
  const studentId = idParam(c, 'studentId');
  const input = await body(
    c,
    z.object({
      periodId: zUuid.optional(),
      classTeacherRemark: z.string().trim().max(1200).optional().nullable(),
      principalRemark: z.string().trim().max(1200).optional().nullable(),
      areaComments: z.record(zUuid, z.string().trim().max(500).nullable()).optional(),
    }),
  );
  await tenant(auth, async (tx) => {
    const learner = await visibleLearner(tx, auth, studentId);
    if (!learner) throw new HttpError(404, 'Report card not found');
    const card = await buildReportCard(tx, auth, learner, input.periodId);
    if (input.classTeacherRemark !== undefined && !card.canEdit.classTeacher) throw forbidden('Only the class teacher can edit this remark');
    if (input.principalRemark !== undefined && !card.canEdit.principal) throw forbidden('Only school leaders can edit the principal’s remark');
    for (const k of Object.keys(input.areaComments ?? {})) if (!card.canEdit.areas.includes(k)) throw forbidden('You can only comment on learning areas you teach');
    const existing = (await tx.query<any>(`select area_comments from report_remarks where student_id = $1 and period_id = $2`, [studentId, card.period.id])).rows[0];
    const comments: Record<string, string> = { ...(existing?.area_comments ?? {}) };
    for (const [k, v] of Object.entries(input.areaComments ?? {})) {
      if (v) comments[k] = v;
      else delete comments[k];
    }
    await tx.query(
      `insert into report_remarks (institution_id, student_id, period_id, class_teacher_remark, principal_remark, area_comments, class_teacher_by, principal_by)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)
       on conflict (student_id, period_id) do update set
         class_teacher_remark = case when $9 then excluded.class_teacher_remark else report_remarks.class_teacher_remark end,
         class_teacher_by = case when $9 then excluded.class_teacher_by else report_remarks.class_teacher_by end,
         principal_remark = case when $10 then excluded.principal_remark else report_remarks.principal_remark end,
         principal_by = case when $10 then excluded.principal_by else report_remarks.principal_by end,
         area_comments = excluded.area_comments, updated_at = now()`,
      [
        auth.institutionId, studentId, card.period.id,
        input.classTeacherRemark || null, input.principalRemark || null, JSON.stringify(comments),
        input.classTeacherRemark !== undefined ? auth.user.id : null, input.principalRemark !== undefined ? auth.user.id : null,
        input.classTeacherRemark !== undefined, input.principalRemark !== undefined,
      ],
    );
    await audit(tx, auth, 'report_card.remarks_updated', 'student', studentId, { periodId: card.period.id, fields: Object.keys(input).filter((k) => k !== 'periodId') });
  });
  return c.json({ ok: true });
});

// Exported so dashboards can reuse the class summary without HTTP.
export { classSummary };
