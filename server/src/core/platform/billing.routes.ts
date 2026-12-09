import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireTenant, tenant, audit, can, type Env, type TenantAuth } from '../identity/context.js';
import { body, HttpError, zUuid } from '../lib/http.js';
import {
  billingMpesaMode, computeBillingState, ensureTermInvoice, handleSubscriptionCallback, openInvoices, settleDueSubscriptionSimulation,
  startSubscriptionStk, subscriptionRow, syncBillingState, GRACE_DAYS,
} from './subscription-pay.js';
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
      billingState: computeBillingState(sub, await openInvoices(tx, auth.institutionId)),
      graceDays: GRACE_DAYS,
      invoices: await invoiceList(tx),
      payments: {
        mpesa: {
          status: billingMpesaMode() === 'daraja' ? 'live' : 'simulator',
          message: billingMpesaMode() === 'daraja' ? 'Pay your Owlbrain invoice by M-Pesa. You get a receipt straight away.' : 'Demo mode: M-Pesa requests are simulated and nobody is charged.',
        },
      },
    };
  });
  return c.json(data);
});

async function invoiceList(tx: Tx) {
  return (
    await tx.query(
      `select i.id, i.invoice_no as "invoiceNo", i.plan_code as "planCode", i.billing_model as "billingModel", i.period_label as "periodLabel",
         i.period_start as "periodStart", i.period_end as "periodEnd", i.learners, i.currency, i.amount::float8 as amount, i.status,
         i.due_on as "dueOn", i.paid_at as "paidAt", i.created_at as "createdAt",
         (select json_build_object('id', p.id, 'receiptNo', p.receipt_no, 'reference', p.reference, 'paidAt', p.paid_at) from subscription_payments p
           where p.invoice_id = i.id and p.status = 'confirmed' order by p.paid_at desc limit 1) as receipt
       from subscription_invoices i order by i.period_start desc, i.created_at desc limit 24`,
    )
  ).rows;
}

/** Lightweight state for the app-wide banner (any member of the school). Never blocks anything. */
billingRoutes.get('/billing/status', async (c) => {
  const auth = requireTenant(c);
  const st = await syncBillingState(auth.institutionId);
  return c.json({ ...st, canManage: can(auth, 'billing.manage'), exportAlwaysAvailable: true });
});

/** Creates (once) the invoice for the current term from the plan's prices. */
billingRoutes.post('/billing/invoices/current', async (c) => {
  const auth = requirePerm(c, 'billing.manage');
  // Subscription money is platform data: written in system context after the permission check, scoped to this school.
  const r = await withSystem(async (tx) => {
    const res = await ensureTermInvoice(tx, auth.institutionId, auth.locale.currency);
    if (res.created) await audit(tx, auth, 'subscription.invoice_created', 'subscription_invoice', res.id);
    return res;
  });
  const invoice = await tenant(auth, async (tx) => (await invoiceList(tx)).find((i: any) => i.id === r.id));
  return c.json({ ...r, invoice }, r.created ? 201 : 200);
});

billingRoutes.get('/billing/invoices/:id', async (c) => {
  const auth = requirePerm(c, 'subscription.view', 'billing.manage');
  const id = zUuid.parse(c.req.param('id'));
  return c.json(
    await tenant(auth, async (tx) => {
      const inv = (await invoiceList(tx)).find((i: any) => i.id === id);
      if (!inv) throw new HttpError(404, 'Invoice not found');
      const school = (await tx.query(`select name, region, phone, email from institutions where id = $1`, [auth.institutionId])).rows[0];
      const payments = (
        await tx.query(
          `select id, status, amount::float8 as amount, phone, reference, receipt_no as "receiptNo", failure_reason as "failureReason", paid_at as "paidAt", created_at as "createdAt"
           from subscription_payments where invoice_id = $1 order by created_at desc`,
          [id],
        )
      ).rows;
      return { ...inv, school, payments };
    }),
  );
});

billingRoutes.post('/billing/invoices/:id/pay', async (c) => {
  const auth = requirePerm(c, 'billing.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ phone: z.string().trim().min(9, 'Enter the M-Pesa phone number').max(16) }));
  return c.json(await startSubscriptionStk({ institutionId: auth.institutionId, invoiceId: id, phone: input.phone, userId: auth.user.id }), 201);
});

billingRoutes.get('/billing/payments/:id', async (c) => {
  const auth = requirePerm(c, 'subscription.view', 'billing.manage');
  const id = zUuid.parse(c.req.param('id'));
  await settleDueSubscriptionSimulation(id);
  return c.json(
    await tenant(auth, async (tx) => {
      const p = (
        await tx.query(
          `select p.id, p.status, p.amount::float8 as amount, p.reference, p.receipt_no as "receiptNo", p.failure_reason as "failureReason", p.paid_at as "paidAt", p.invoice_id as "invoiceId"
           from subscription_payments p where p.id = $1`,
          [id],
        )
      ).rows[0];
      if (!p) throw new HttpError(404, 'Payment not found');
      const sub = await subscriptionRow(tx, auth.institutionId);
      return { ...p, subscriptionStatus: sub?.status ?? null };
    }),
  );
});

/** Public: Daraja callback for Owlbrain subscription payments. */
billingRoutes.post('/billing/mpesa/callback/:token', async (c) => {
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
  return c.json(await handleSubscriptionCallback(c.req.param('token'), payload));
});

billingRoutes.post('/billing/plan', async (c) => {
  const auth: TenantAuth = requirePerm(c, 'billing.manage');
  const input = await body(c, z.object({ planCode: z.string().trim().min(1).max(40), acknowledgeLockedModules: z.boolean().default(false) }));
  // Subscriptions are read-only to tenants under RLS; the change runs in system context
  // only after the billing.manage check above, and only ever touches this institution.
  const result = await withSystem(async (tx) => {
    const sub = await currentSubscription(tx, auth.institutionId);
    if (!sub) throw new HttpError(409, 'This school has no subscription to change. Contact Owlbrain support.');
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
