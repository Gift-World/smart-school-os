import { Hono } from 'hono';
import type { Env } from '../../core/identity/context.js';

export const reportRoutes = new Hono<Env>();
