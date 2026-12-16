/**
 * "Something was saved." Every successful change announces itself here, so every open screen that
 * shows live numbers (Home, dashboards, fees, the bell) refreshes together, in this tab and others.
 * Other people's phones pick the change up on their next minute refresh or when the app is opened.
 */
type Fn = () => void;
const listeners = new Set<Fn>();
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('eduos.changed') : null;
if (channel) channel.onmessage = () => listeners.forEach((f) => f());

/** Calls that change nothing anyone else is looking at. */
const QUIET = /^\/(auth|assistant|chat|me\/notifications)\b/;

export function schoolChanged(path: string) {
  if (QUIET.test(path)) return;
  listeners.forEach((f) => f());
  channel?.postMessage(1);
}

export function onSchoolChange(fn: Fn) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
