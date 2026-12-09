import { createRoot } from 'react-dom/client';
import { PwaLayer } from './PwaLayer';

/**
 * Registers the service worker (production builds only) and mounts the PWA layer in its own
 * root, so the app tree is untouched.
 *
 * Never stale after a deploy:
 *  - the worker URL carries the hash of the running bundle (/sw.js?build=<hash>), so each deploy
 *    installs a new worker with fresh, versioned caches (old ones are deleted);
 *  - page navigations are network first, so opening or reloading Owlbrain online always gets the
 *    latest index.html and bundles;
 *  - a tab left open across a deploy notices the new index.html (on focus and hourly) and offers
 *    "A new version is ready · Reload".
 */
const BUNDLE = /\/assets\/index-([\w-]{6,})\.js/;

export function startPwa() {
  const host = document.createElement('div');
  host.id = 'eduos-pwa';
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (updateReady: boolean) => root.render(<PwaLayer updateReady={updateReady} />);
  render(false);

  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const build = (new URL(import.meta.url).pathname.match(/-([\w-]{6,})\.js$/)?.[1] ?? 'dev').slice(0, 32);

  const checkForDeploy = async () => {
    if (!navigator.onLine) return;
    try {
      const html = await (await fetch('/', { cache: 'no-store', credentials: 'same-origin' })).text();
      const latest = html.match(BUNDLE)?.[1];
      if (latest && latest.slice(0, 32) !== build) render(true);
    } catch {
      /* offline or blocked: try again later */
    }
  };

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register(`/sw.js?build=${encodeURIComponent(build)}`, { scope: '/', updateViaCache: 'none' });
      // This page already runs the newest code, so a worker for it may take over at once.
      const activate = (w: ServiceWorker | null) => w?.postMessage({ type: 'SKIP_WAITING' });
      activate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => w.state === 'installed' && activate(w));
      });
    } catch (e) {
      console.warn('[pwa] service worker not registered', e);
    }
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void checkForDeploy());
    setInterval(() => void checkForDeploy(), 60 * 60 * 1000);
  });
}

/** Ask the service worker to drop cached API data (call on sign-out or account switch). */
export function clearApiCache() {
  navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_API_CACHE' });
}
