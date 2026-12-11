import { useSyncExternalStore } from 'react';

type Listener = () => void;

export type Atom<T> = {
  get: () => T;
  set: (next: T) => void;
  subscribe: (listener: Listener) => () => void;
};

/** A minimal reactive value backed by React's `useSyncExternalStore`. */
export function createAtom<T>(initial: T, onFirstSubscribe?: () => void): Atom<T> {
  let value = initial;
  const listeners = new Set<Listener>();
  let mounted = false;

  return {
    get: () => value,
    set: (next: T) => {
      if (Object.is(value, next)) {
        return;
      }
      value = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener: Listener) => {
      listeners.add(listener);
      if (!mounted) {
        mounted = true;
        onFirstSubscribe?.();
      }
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useAtom<T>(store: Atom<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
