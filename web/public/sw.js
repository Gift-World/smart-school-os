/* Owlbrain service worker.
 *
 * - The page registers /sw.js?build=<hash of the current app bundle>, so every deploy installs a
 *   new worker with its own versioned caches; old caches are deleted on activate (the previous
 *   build's bundles are kept one more round for tabs that have not reloaded yet).
 * - Navigations: network first (always the latest index.html when online), cached app shell when
 *   offline, then /offline.html.
 * - /assets/*: content-hashed, immutable, cache first.
 * - /api/*: network first, never for writes. Successful GET JSON is kept only in a short-lived
 *   "session" cache so screens opened earlier (e.g. a class register) still open offline. That cache
 *   is wiped on sign-in, sign-out, account switching and any 401, and entries expire after 12 hours.
 *   Responses marked no-store (exports, downloads) are never cached.
 * - A new worker waits until the page asks it to take over (the "new version" prompt).
 */
const BUILD = new URL(self.location.href).searchParams.get('build') || 'dev';
const SHELL = `eduos-shell-${BUILD}`;
const ASSETS = `eduos-assets-${BUILD}`;
const API = 'eduos-api-session';
const API_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const STATIC = ['/offline.html', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL);
      await shell.addAll(STATIC);
      // Precache the app shell and the bundles it references, so the app opens offline.
      try {
        const res = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
        if (res.ok) {
          const html = await res.clone().text();
          await shell.put('/', res);
          const assets = [...new Set([...html.matchAll(/["'](\/assets\/[^"']+)["']/g)].map((m) => m[1]))];
          if (assets.length) await (await caches.open(ASSETS)).addAll(assets);
        }
      } catch {
        /* offline during install: runtime caching fills in later */
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Keep the previous build's bundles one more round, so a tab still running it can load a lazy
      // chunk until it reloads; everything older goes.
      const assetCaches = (await caches.keys()).filter((k) => k.startsWith('eduos-assets-') && k !== ASSETS);
      const keep = new Set([SHELL, ASSETS, API, ...assetCaches.slice(-1)]);
      for (const k of await caches.keys()) if (k.startsWith('eduos-') && !keep.has(k)) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;
  if (type === 'SKIP_WAITING') self.skipWaiting();
  if (type === 'CLEAR_API_CACHE') event.waitUntil(caches.delete(API));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // fonts and other origins: browser default

  if (url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET') {
      // Writes always go to the network. Any auth change ends the cached session data.
      if (url.pathname.startsWith('/api/auth/')) event.waitUntil(caches.delete(API));
      return;
    }
    event.respondWith(apiNetworkFirst(event, req));
    return;
  }

  if (req.method !== 'GET') return;

  if (req.mode === 'navigate') {
    event.respondWith(navigation(req));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(req, ASSETS));
    return;
  }

  if (STATIC.includes(url.pathname) || url.pathname.startsWith('/icons/')) event.respondWith(cacheFirst(req, SHELL));
});

async function navigation(req) {
  try {
    const res = await fetch(req);
    // Every route serves the same index.html (SPA), so the latest one becomes the offline shell.
    if (res.ok && (res.headers.get('content-type') || '').includes('text/html') && new URL(req.url).pathname !== '/offline.html') (await caches.open(SHELL)).put('/', res.clone());
    return res;
  } catch {
    const shell = await caches.open(SHELL);
    return (await shell.match('/')) || (await shell.match('/offline.html')) || Response.error();
  }
}

async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = (await cache.match(req)) || (await caches.match(req));
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

async function apiNetworkFirst(event, req) {
  const cache = await caches.open(API);
  try {
    const res = await fetch(req);
    if (res.status === 401) {
      event.waitUntil(caches.delete(API));
    } else if (res.ok && cacheable(res)) {
      const headers = new Headers(res.headers);
      headers.set('x-eduos-cached-at', String(Date.now()));
      const body = await res.clone().blob();
      event.waitUntil(cache.put(req, new Response(body, { status: res.status, statusText: res.statusText, headers })));
    }
    return res;
  } catch {
    const hit = await cache.match(req);
    if (hit && Date.now() - Number(hit.headers.get('x-eduos-cached-at') || 0) < API_MAX_AGE_MS) return hit;
    if (hit) event.waitUntil(cache.delete(req));
    // A network error (not a fake 503) so the app's own offline handling kicks in.
    return Response.error();
  }
}

function cacheable(res) {
  const cc = (res.headers.get('cache-control') || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private, no-cache')) return false;
  if (res.headers.get('content-disposition')) return false;
  return (res.headers.get('content-type') || '').includes('application/json');
}
