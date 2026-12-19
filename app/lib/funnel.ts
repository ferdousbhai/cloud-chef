import type * as FunnelBeacon from './funnel-beacon';
import type { FunnelEventName } from './funnel-events';

type BeaconModule = typeof FunnelBeacon;

let beacon: BeaconModule | null = null;

function withBeacon(run: (mod: BeaconModule) => void): void {
  if (
    !('window' in globalThis) ||
    !('navigator' in globalThis) ||
    navigator.webdriver ||
    !('sendBeacon' in navigator)
  ) {
    return;
  }
  if (beacon) {
    run(beacon);
    return;
  }
  void import('./funnel-beacon')
    .then((mod) => {
      beacon = mod;
      run(mod);
    })
    .catch(() => undefined);
}

/** Sends a non-blocking, cookie-free first-party funnel event via `navigator.sendBeacon`. */
export function trackFunnelEvent(event: FunnelEventName, target?: string | null, pathOverride?: string): void {
  withBeacon((mod) => mod.sendFunnelEvent(event, target, pathOverride));
}

/** Fires `scroll_showcase` once when the user scrolls down to the homepage gallery. */
export function observeShowcaseView(element: HTMLElement | null): (() => void) | undefined {
  if (!element) {
    return undefined;
  }
  let cleanup: (() => void) | undefined;
  let canceled = false;
  withBeacon((mod) => {
    if (!canceled) {
      cleanup = mod.observeElementOnce(element, 'scroll_showcase', 'home', { requireScroll: true });
    }
  });
  return () => {
    canceled = true;
    cleanup?.();
  };
}
