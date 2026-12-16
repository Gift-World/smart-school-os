import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable } from 'node:stream';
import { WebsiteError } from './errors.js';

/**
 * Opens a link somebody typed, without letting it reach anything private (SSRF protection).
 * Every request, including every redirect, goes through `safeGetter`: the link is checked, the name
 * is looked up once, every address it gives must be public, and the connection is made to exactly
 * that address, so a name that changes its answer a moment later gains nothing.
 */
export const USER_AGENT = 'OwlbrainBot/1.0';

export interface GetOptions { accept: string; maxBytes: number; timeoutMs: number }
export interface RawResponse { status: number; headers: Record<string, string>; body: Buffer; truncated: boolean }
export type Getter = (url: URL, o: GetOptions) => Promise<RawResponse>;
export interface Address { address: string; family: number }
export type Resolver = (host: string) => Promise<Address[]>;
export type Connector = (url: URL, ip: Address, o: GetOptions) => Promise<RawResponse>;

const blocked4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked4.addSubnet(net, bits, 'ipv4');
// IPv6 the other way round: only global unicast is allowed, minus the ranges that wrap or tunnel another address.
// Loopback, link-local, unique-local, IPv4-mapped (::ffff:), NAT64 (64:ff9b::) all fall outside 2000::/3.
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const blocked6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) blocked6.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return !blocked4.check(ip, 'ipv4');
  if (kind === 6 && !ip.includes('%')) return global6.check(ip, 'ipv6') && !blocked6.check(ip, 'ipv6');
  return false;
}

const bare = (host: string) => host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/** Throws unless the link is plain http(s) on the usual port, with no user name or password in it. */
export function checkUrl(url: URL) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new WebsiteError('bad_url');
  if (url.username || url.password || url.href.length > 2000) throw new WebsiteError('bad_url');
  if (url.port && url.port !== '80' && url.port !== '443') throw new WebsiteError('not_public');
  const host = bare(url.hostname);
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new WebsiteError('not_public');
    return;
  }
  if (host === 'localhost' || /\.(localhost|local|internal|intranet|lan|home|corp|arpa)$/.test(host)) throw new WebsiteError('not_public');
  if (!host.includes('.')) throw new WebsiteError('bad_url');
}

/** "www.school.ac.ke" → https://www.school.ac.ke. `guessed` = the person did not type http or https. */
export function parseWebsite(raw: string): { url: URL; guessed: boolean } {
  const text = raw.trim();
  if (!text || /\s/.test(text) || text.length > 300) throw new WebsiteError('bad_url');
  const guessed = !/^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(guessed ? `https://${text}` : text);
  } catch {
    throw new WebsiteError('bad_url');
  }
  url.hash = '';
  checkUrl(url);
  return { url, guessed };
}

const systemResolver: Resolver = (host) => lookup(host, { all: true, verbatim: true });

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new WebsiteError('slow')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });

export function safeGetter(resolve: Resolver = systemResolver, connect: Connector = pinnedRequest): Getter {
  return async (url, o) => {
    checkUrl(url);
    const host = bare(url.hostname);
    let found: Address[];
    if (isIP(host)) found = [{ address: host, family: isIP(host) }];
    else {
      try {
        found = await withTimeout(resolve(host), Math.min(4000, o.timeoutMs));
      } catch (e) {
        throw e instanceof WebsiteError ? e : new WebsiteError('not_found');
      }
    }
    if (!found.length) throw new WebsiteError('not_found');
    // One private address among public ones is enough to refuse.
    if (!found.every((a) => isPublicAddress(a.address))) throw new WebsiteError('not_public');
    return connect(url, found.find((a) => a.family === 4) ?? found[0], o);
  };
}

const CERT = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL|EPROTO/;

/** One GET to exactly `ip`. Never follows redirects, sends no cookies, stops at maxBytes and timeoutMs. */
const pinnedRequest: Connector = (url, ip, o) =>
  new Promise<RawResponse>((resolve, reject) => {
    let settled = false;
    const fail = (e: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      const code = String(e?.code ?? '');
      reject(e instanceof WebsiteError ? e : new WebsiteError(CERT.test(code) ? 'certificate' : 'down'));
    };
    const timer = setTimeout(() => fail(new WebsiteError('slow')), o.timeoutMs);
    const req = (url.protocol === 'https:' ? https : http).request(
      {
        host: bare(url.hostname),
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'GET',
        agent: false,
        headers: { host: url.host, 'user-agent': USER_AGENT, accept: o.accept, 'accept-encoding': 'gzip, deflate, br', 'accept-language': 'en' },
        lookup: ((_h: string, opts: any, cb: any) => (opts?.all ? cb(null, [ip]) : cb(null, ip.address, ip.family))) as any,
      },
      (res) => {
        const remote = res.socket.remoteAddress?.replace(/^::ffff:(?=\d+\.)/i, '') ?? '';
        if (!isPublicAddress(remote)) return fail(new WebsiteError('not_public'));
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) headers[k] = Array.isArray(v) ? v[0] : v ?? '';
        const done = (body: Buffer, truncated: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          req.destroy();
          resolve({ status: res.statusCode ?? 0, headers, body, truncated });
        };
        const enc = (headers['content-encoding'] ?? '').toLowerCase();
        const unzip = enc === 'gzip' || enc === 'x-gzip' ? createGunzip() : enc === 'br' ? createBrotliDecompress() : enc === 'deflate' ? createInflate() : null;
        // The limit counts unpacked bytes, so a small file that unpacks to gigabytes stops early too.
        const stream: Readable = unzip ? res.pipe(unzip) : res;
        const parts: Buffer[] = [];
        let size = 0;
        stream.on('data', (b: Buffer) => {
          if (settled) return;
          size += b.length;
          if (size > o.maxBytes) {
            parts.push(b.subarray(0, b.length - (size - o.maxBytes)));
            return done(Buffer.concat(parts), true);
          }
          parts.push(b);
        });
        stream.on('end', () => done(Buffer.concat(parts), false));
        stream.on('error', fail);
        res.on('error', fail);
      },
    );
    req.on('error', fail);
    req.end();
  });
