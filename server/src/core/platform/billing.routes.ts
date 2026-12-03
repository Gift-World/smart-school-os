import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, type Env, type TenantAuth } from '../identity/context.js';
import { body, HttpError } from '../lib/http.js';
import { withSystem, type Tx } from '../db/client.js';
import { MODULES } from '../authz/permissions.js';

export const billingRoutes = new Hono<Env>();

/** Friendly names for every plan module key (MODULES covers the gated ones). */
export const MODULE_LABELS: Record<string, string> = {
  core: 'Learner and staff records',
  attendance: 'Attendance, registers and gate kiosk',
  parent_portal: 'Parent portal',
  fees_basic: 'Basic fee tracking',
  analytics: 'Analytics and insights',
  ai: 'AI assistant',
  transport: 'Transport',
  inventory: 'Inventory and stores',
  automation: 'Automations',
  advanced_reports: 'Advanced reporting',
  multi_campus: 'Multi-campus management',
  custom_integrations: 'Custom integrations',
  ...MODULES,
};
export const moduleLabel = (k: string) => MODULE_LABELS[k] ?? k.replace(/_/g, ' ');

const DAY = 86_400_000;

interface PlanRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  modules: string[];
  limits: { max_learners?: number; max_staff?: number };
  sort_order: number;
}

async function currentSubscription(tx: Tx, institutionId: string) {
  return (
    await tx.query<any>(
      `select s.id, s.status, s.billing_model as "billingModel", s.trial_ends_at as "trialEndsAt", s.current_period_end as "currentPeriodEnd",
         p.id as "planId", p.code as "planCode", p.name as "planName", p.modules, p.limits, p.sort_order as "sortOrder"
       from subscriptions s join plans p on p.id = s.plan_id where s.institution_id = $1 and s.status <> 'cancelled' order by s.created_at desc limit 1`,
      [institutionId],
    )
  ).rows[0] as
    | { id: string; status: string; billingModel: string; trialEndsAt: string | null; currentPeriodEnd: string | null; planId: string; planCode: string; planName: string; modules: string[]; limits: PlanRow['limits']; sortOrder: number }
    | undefined;
}

async function usage(tx: Tx) {
  return (
    await tx.query<{ learners: number; staff: number }>(
      `select (select count(*) from students where status = 'active')::int as learners, (select count(*) from staff where status <> 'exited')::int as staff`,
    )
  ).rows[0];
}

function daysUntil(iso: string | null) {
  if (!iso) return null;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / DAY));
}

/** What changes when moving from one plan to another. */
function compare(from: { modules: string[]; sortOrder: number }, to: PlanRow, use: { learners: number; staff: number }) {
  const locked = from.modules.filter((m) => !to.modules.includes(m));
  const gained = to.modules.filter((m) => !from.modules.includes(m));
  const over: string[] = [];
  if (to.limits.max_learners != null && use.learners > to.limits.max_learners) over.push(`${use.learners} active learners is above the ${to.name} limit of ${to.limits.max_learners}`);
  if (to.limits.max_staff != null && use.staff > to.limits.max_staff) over.push(`${use.staff} staff is above the ${to.name} limit of ${to.limits.max_staff}`);
  return {
    direction: to.sort_order > from.sortOrder ? 'upgrade' : to.sort_order < from.sortOrder ? 'downgrade' : 'same',
    lockedModules: locked.map((k) => ({ key: k, name: moduleLabel(k) })),
    gainedModules: gained.map((k) => ({ key: k, name: moduleLabel(k) })),
    overLimits: over,
  };
}

billingRoutes.get('/billing', async (c) => {
  const auth = requirePerm(c, 'subscription.view', 'billing.manage');
  const data = await tenant(auth, async (tx) => {
    const sub = await currentSubscription(tx, auth.institutionId);
    const use = await usage(tx);
    const plans = (await tx.query<PlanRow>(`select id, code, name, description, modules, limits, sort_order from plans where is_active order by sort_order`)).rows;
    const prices = (await tx.query<any>(`select plan_id, billing_model as "billingModel", currency, amount from plan_prices order by billing_model`)).rows;
    const allModules = [...new Set(plans.flatMap((p) => p.modules))];
    const currency = auth.locale.currency;
    const priceFor = (planId: string) => prices.filter((p) => p.plan_id === planId && (p.currency === currency || !prices.some((q) => q.plan_id === planId && q.currency === currency))).map(({ plan_id: _p, ...r }) => r);
    const curPrices = sub ? priceFor(sub.planId) : [];
    const termly = curPrices.find((p) => p.billingModel === 'termly')?.amount ?? null;
    const perLearner = curPrices.find((p) => p.billingModel === 'per_learner_term')?.amount ?? null;
    const trialDaysLeft = sub?.status === 'trialing' ? daysUntil(sub.trialEndsAt) : null;
    const graceDaysLeft = sub && ['grace', 'past_due'].includes(sub.status) ? daysUntil(sub.currentPeriodEnd) : null;
    return {
      canManage: can(auth, 'billing.manage'),
      subscription: sub
        ? {
            planCode: sub.planCode,
            planName: sub.planName,
            status: sub.status,
            billingModel: sub.billingModel,
            trialEndsAt: sub.trialEndsAt,
            currentPeriodEnd: sub.currentPeriodEnd,
            trialDaysLeft,
            graceDaysLeft,
          }
        : null,
      usage: {
        learners: use.learners,
        maxLearners: sub?.limits?.max_learners ?? null,
        staff: use.staff,
        maxStaff: sub?.limits?.max_staff ?? null,
      },
      modules: allModules.map((k) => ({ key: k, name: moduleLabel(k), included: !!sub?.modules.includes(k) })),
      plans: plans.map((p) => ({
        code: p.code,
        name: p.name,
        description: p.description,
        modules: p.modules.map((k) => ({ key: k, name: moduleLabel(k) })),
        limits: { maxLearners: p.limits.max_learners ?? null, maxStaff: p.limits.max_staff ?? null },
        prices: priceFor(p.id),
        current: p.code === sub?.planCode,
        change: sub ? compare(sub, p, use) : null,
      })),
      estimate: {
        currency,
        termly,
        perLearner,
        perLearnerTotal: perLearner != null ? Math.round(perLearner * use.learners) : null,
      },
      payments: {
        mpesa: { status: 'not_live', message: 'M-Pesa collection for EduOS subscriptions is not live yet. Your school will not be charged from this page.' },
      },
    };
  });
  return c.json(data);
});

billingRoutes.post('/billing/plan', async (c) => {
  const auth: TenantAuth = requirePerm(c, 'billing.manage');
  const input = await body(c, z.object({ planCode: z.string().trim().min(1).max(40), acknowledgeLockedModules: z.boolean().default(false) }));
  // Subscriptions are read-only to tenants under RLS; the change runs in system context
  // only after the billing.manage check above, and only ever touches this institution.
  const result = await withSystem(async (tx) => {
    const sub = await currentSubscription(tx, auth.institutionId);
    if (!sub) throw new HttpError(409, 'This school has no subscription to change. Contact EduOS support.');
    const target = (await tx.query<PlanRow>(`select id, code, name, description, modules, limits, sort_order from plans where code = $1 and is_active`, [input.planCode])).rows[0];
    if (!target) throw new HttpError(422, 'Choose a plan', { planCode: ['Unknown plan'] });
    if (target.id === sub.planId) throw new HttpError(409, `You are already on the ${target.name} plan`);
    const use = (
      await tx.query<{ learners: number; staff: number }>(
        `select (select count(*) from students where institution_id = $1 and status = 'active')::int as learners,
           (select count(*) from staff where institution_id = $1 and status <> 'exited')::int as staff`,
        [auth.institutionId],
      )
    ).rows[0];
    const change = compare(sub, target, use);
    if (change.overLimits.length) throw new HttpError(422, `The ${target.name} plan is too small for your school: ${change.overLimits.join('; ')}.`, { planCode: change.overLimits });
    if (change.lockedModules.length && !input.acknowledgeLockedModules)
      throw new HttpError(409, `Moving to ${target.name} locks: ${change.lockedModules.map((m) => m.name).join(', ')}. Confirm to continue.`, { lockedModules: change.lockedModules });
    await tx.query(`update subscriptions set plan_id = $2 where id = $1 and institution_id = $3`, [sub.id, target.id, auth.institutionId]);
    await audit(tx, auth, 'subscription.plan_changed', 'subscription', sub.id, {
      from: sub.planCode,
      to: target.code,
      direction: change.direction,
      lockedModules: change.lockedModules.map((m) => m.key),
      gainedModules: change.gainedModules.map((m) => m.key),
    });
    return { planCode: target.code, planName: target.name, status: sub.status, ...change };
  });
  return c.json(result);
});
