import { Hono } from 'hono';
import type { Env } from '../identity/context.js';

export const securityRoutes = new Hono<Env>();
