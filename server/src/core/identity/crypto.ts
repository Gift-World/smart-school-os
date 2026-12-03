import { scrypt as _scrypt, randomBytes, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 16384;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, { N, r: 8, p: 1 });
  return `scrypt$${N}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [alg, n, saltB64, keyB64] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64url');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64url'), expected.length, { N: Number(n), r: 8, p: 1 });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** Rotating kiosk token: HMAC of the institution secret and a 30-second window. */
export const KIOSK_WINDOW_SECONDS = 30;
export function kioskToken(secret: string, at: number): string {
  const window = Math.floor(at / 1000 / KIOSK_WINDOW_SECONDS);
  return createHmac('sha256', secret).update(String(window)).digest('base64url').slice(0, 22);
}
export function verifyKioskToken(secret: string, token: string, at: number): boolean {
  const candidates = [kioskToken(secret, at), kioskToken(secret, at - KIOSK_WINDOW_SECONDS * 1000)];
  return candidates.some((c) => c.length === token.length && timingSafeEqual(Buffer.from(c), Buffer.from(token)));
}
