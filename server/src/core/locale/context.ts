import { AsyncLocalStorage } from 'node:async_hooks';
import { DEFAULT_COUNTRY, getCountry } from './countries.js';

/**
 * Per-request locale: the active institution's country, timezone, currency and
 * locale. Set once by the auth middleware so date maths ("today", "is the
 * register late?") and validation (phone numbers) follow the school, not the server.
 */
export interface RequestLocale {
  country: string;
  timezone: string;
  currency: string;
  locale: string;
}

const store = new AsyncLocalStorage<RequestLocale>();

export function platformDefaultLocale(): RequestLocale {
  const c = getCountry(process.env.DEFAULT_COUNTRY || DEFAULT_COUNTRY);
  return { country: c.code, timezone: process.env.DEFAULT_TIMEZONE || c.timezone, currency: c.currency, locale: c.locale };
}

export function currentLocale(): RequestLocale {
  return store.getStore() ?? platformDefaultLocale();
}

export function runWithLocale<T>(loc: RequestLocale, fn: () => T): T {
  return store.run(loc, fn);
}
