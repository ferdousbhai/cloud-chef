// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeElementOnce } from './funnel-beacon';

describe('observeElementOnce', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true, writable: true });
  });

  it('waits for real vertical scrolling before firing scroll_showcase when requireScroll is set', () => {
    const beacons: Array<{ url: string; body: BodyInit | null | undefined }> = [];
    vi.stubGlobal('navigator', {
      ...window.navigator,
      sendBeacon: vi.fn((url: string, body?: BodyInit | null) => {
        beacons.push({ url, body });
        return true;
      }),
    });

    const callbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    const disconnect = vi.fn();
    class MockIntersectionObserver {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        callbacks.push(cb);
      }
      observe() {}
      disconnect = disconnect;
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    const element = document.createElement('section');
    const cleanup = observeElementOnce(element, 'scroll_showcase', 'home', { requireScroll: true });

    // Element already visible above the fold at scrollY = 0 must NOT fire.
    callbacks[0]?.([{ isIntersecting: true }]);
    expect(beacons).toHaveLength(0);
    expect(disconnect).not.toHaveBeenCalled();

    // Small accidental scroll (< 80px) still must NOT fire.
    Object.defineProperty(window, 'scrollY', { value: 40, configurable: true, writable: true });
    window.dispatchEvent(new Event('scroll'));
    expect(beacons).toHaveLength(0);

    // Real scroll (>= 80px) while intersecting fires once and cleans up.
    Object.defineProperty(window, 'scrollY', { value: 120, configurable: true, writable: true });
    window.dispatchEvent(new Event('scroll'));
    expect(beacons).toHaveLength(1);
    expect(disconnect).toHaveBeenCalledTimes(1);

    // Further scrolling does not duplicate the event.
    Object.defineProperty(window, 'scrollY', { value: 300, configurable: true, writable: true });
    window.dispatchEvent(new Event('scroll'));
    expect(beacons).toHaveLength(1);

    cleanup?.();
  });
});
