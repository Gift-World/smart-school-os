import { Hono } from 'hono';
import type { Env } from '../../core/identity/context.js';
import { supportRoutes } from './support.js';
import { offerRoutes } from './offers.js';
import { jobRoutes } from './jobs.js';
import { publicOpportunityRoutes } from './public.js';

/**
 * Support & jobs (migration 0037): needs a school asks for help with, scholarships, job openings,
 * and the public pages /support and /jobs. Owlbrain never holds or moves the money.
 */
export const opportunityRoutes = new Hono<Env>();
for (const r of [publicOpportunityRoutes, supportRoutes, offerRoutes, jobRoutes]) opportunityRoutes.route('/', r);
