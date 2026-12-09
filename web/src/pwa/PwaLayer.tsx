import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { CloudArrowUp, DeviceMobile, ArrowsClockwise } from '@phosphor-icons/react';
import { WifiOff, X } from '../components/icons';
import { flushQueue, onQueueChange, readQueue } from './registerQueue';

/**
 * Floating PWA chrome, mounted in its own root next to the app:
 *  - "New version of Owlbrain" prompt when a fresh service worker is waiting (never stale code)
 *  - offline pill and "3 registers waiting to sync" with Sync now
 *  - a subtle, dismissible "Install Owlbrain" card
 * Bottom-left on desktop, full width above the bottom edge on phones; never covers a save bar
 * for long, and every piece can be dismissed.
 */

const DISMISS_KEY = 'eduos.install.dismissedAt';
const DISMISS_DAYS = 30;

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function recentlyDismissed() {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) ?? 0);
    return Date.now() - at < DISMISS_DAYS * 86_400_000;
  } catch {
    return false;
  }
}
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);

export function PwaLayer({ updateReady }: { updateReady: boolean }) {
  const [online, setOnline] = useState(navigator.onLine);
  const [queued, setQueued] = useState(() => readQueue().length);
  const [syncing, setSyncing] = useState(false);
  const [install, setInstall] = useState<InstallEvent | null>(null);
  const [iosHint, setIosHint] = useState(false);
  const [hideInstall, setHideInstall] = useState(recentlyDismissed);
  const [update, setUpdate] = useState(updateReady);
  const [flash, setFlash] = useState<string | null>(null);
  // This layer lives outside the router, so follow the path cheaply.
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const t = window.setInterval(() => setPath(location.pathname), 800);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => setUpdate(updateReady), [updateReady]);

  useEffect(() => {
    const sync = async () => {
      if (!readQueue().length) return;
      setSyncing(true);
      const r = await flushQueue();
      setSyncing(false);
      if (r.sent) setFlash(`${r.sent} register${r.sent === 1 ? '' : 's'} synced`);
    };
    const up = () => { setOnline(true); void sync(); };
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    const off = onQueueChange(setQueued);
    void sync();
    const t = window.setInterval(() => navigator.onLine && void sync(), 30_000);
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstall(e as InstallEvent);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    const installed = () => setInstall(null);
    window.addEventListener('appinstalled', installed);
    // iOS has no install prompt: show a one-line hint instead (once per 30 days).
    if (isIos() && !standalone()) setIosHint(true);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', installed);
      window.clearInterval(t);
      off();
    };
  }, []);

  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 3500);
    return () => window.clearTimeout(t);
  }, [flash]);

  const dismissInstall = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* ignore */ }
    setHideInstall(true);
  };
  const doInstall = async () => {
    if (!install) return;
    await install.prompt();
    const { outcome } = await install.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
    if (outcome !== 'accepted') dismissInstall();
    setInstall(null);
  };
  const syncNow = async () => {
    setSyncing(true);
    const r = await flushQueue();
    setSyncing(false);
    setFlash(r.sent ? `${r.sent} register${r.sent === 1 ? '' : 's'} synced` : navigator.onLine ? (r.failed ? 'A register needs attention: open it to fix' : 'Nothing to sync') : 'Still offline. We’ll keep trying.');
  };
  // Navigations are network first, so a reload always picks up the new deploy.
  const reload = () => location.reload();
  // Only inside the signed-in app, never on the public pages or the kiosk.
  const inApp = path.startsWith('/app');
  // The register page has its own sticky save bar and shows its sync state inline.
  const onRegister = path.startsWith('/app/attendance/register/');
  const showInstall = inApp && !onRegister && !hideInstall && !standalone() && (install || iosHint);
  const showSync = !onRegister && (queued > 0 || !online || !!flash);
  if (!update && !showInstall && !showSync) return null;

  return (
    <div className={clsx('pointer-events-none fixed inset-x-0 z-40 flex flex-col items-stretch gap-2 p-3 print:hidden sm:inset-x-auto sm:left-4 sm:w-[360px] sm:p-0', onRegister ? 'bottom-[76px] sm:bottom-[88px]' : 'bottom-0 sm:bottom-4')} aria-live="polite">
      {update && (
        <div className="pointer-events-auto flex min-w-0 items-center gap-3 rounded-2xl bg-navy px-4 py-3 text-white shadow-pop animate-rise">
          <ArrowsClockwise className="h-5 w-5 shrink-0 text-sky" />
          <p className="min-w-0 flex-1 text-sm"><span className="font-semibold">A new version of Owlbrain is ready.</span> <span className="text-white/70">Reload to use it.</span></p>
          <button onClick={reload} className="shrink-0 rounded-xl bg-white px-3 py-1.5 text-sm font-semibold text-navy transition hover:bg-sky-soft">Reload</button>
          <button onClick={() => setUpdate(false)} aria-label="Later" className="shrink-0 rounded-lg p-1 text-white/60 hover:text-white"><X className="h-4 w-4" /></button>
        </div>
      )}
      {showSync && (
        <div className="pointer-events-auto flex min-w-0 items-center gap-3 rounded-2xl border border-surface-line bg-white px-4 py-2.5 text-sm shadow-pop animate-rise">
          {!online ? <WifiOff className="h-5 w-5 shrink-0 text-warn" /> : <CloudArrowUp className="h-5 w-5 shrink-0 text-brand" />}
          <p className="min-w-0 flex-1">
            {flash && queued === 0 ? <span className="font-medium text-ok">{flash}</span> : (
              <>
                {!online && <span className="font-semibold">You’re offline. </span>}
                {queued > 0 ? <span>{queued} register{queued === 1 ? '' : 's'} waiting to sync</span> : <span className="text-ink-soft">Registers you save will sync later.</span>}
              </>
            )}
          </p>
          {queued > 0 && online && (
            <button onClick={syncNow} disabled={syncing} className="shrink-0 rounded-xl bg-brand px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand/90 disabled:opacity-60">
              {syncing ? 'Syncing…' : 'Sync now'}
            </button>
          )}
        </div>
      )}
      {showInstall && (
        <div className="pointer-events-auto flex min-w-0 items-center gap-3 rounded-2xl border border-surface-line bg-white px-4 py-3 shadow-pop animate-rise">
          <img src="/icons/icon-192.png" alt="" className="h-10 w-10 shrink-0 rounded-xl" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">Install Owlbrain</p>
            <p className="caption-5 text-ink-soft">{install ? 'Opens like an app and takes registers offline.' : <>Tap <span className="font-semibold">Share</span>, then <span className="font-semibold">Add to Home Screen</span>.</>}</p>
          </div>
          {install && <button onClick={doInstall} className="shrink-0 rounded-xl bg-brand px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-brand/90"><DeviceMobile className="mr-1 inline h-4 w-4" />Install</button>}
          <button onClick={dismissInstall} aria-label="Not now" className="shrink-0 rounded-lg p-1 text-ink-faint hover:text-ink"><X className="h-4 w-4" /></button>
        </div>
      )}
    </div>
  );
}
