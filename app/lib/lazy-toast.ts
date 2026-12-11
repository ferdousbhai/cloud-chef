import type { toast as SonnerToast } from 'sonner';
import { createAtom, useAtom } from './observable';

/** Flipped true the first time a lazy toast fires so public pages never load `sonner` on initial paint. */
const toasterRequestedStore = createAtom(false);

export function useToasterRequested(): boolean {
  return useAtom(toasterRequestedStore);
}

let readyResolve: (() => void) | null = null;
let readyPromise: Promise<void> | null = null;

function waitForToaster(): Promise<void> {
  if (!readyPromise) {
    readyPromise = new Promise((resolve) => {
      readyResolve = resolve;
    });
  }
  return readyPromise;
}

/** Called by `Toaster` after `sonner` has mounted and subscribed to its store. */
export function markToasterMounted(): void {
  readyResolve?.();
  readyResolve = null;
  readyPromise = Promise.resolve();
}

type ToastOptions = {
  action?: { label: string; onClick: () => void };
};

function dispatchToast(run: (toast: typeof SonnerToast) => void): void {
  toasterRequestedStore.set(true);
  void Promise.all([import('sonner'), waitForToaster()]).then(([{ toast }]) => {
    run(toast);
  });
}

export const lazyToast = {
  message(message: string, options?: ToastOptions): void {
    dispatchToast((toast) => {
      toast(message, options);
    });
  },
  success(message: string, options?: ToastOptions): void {
    dispatchToast((toast) => {
      toast.success(message, options);
    });
  },
  error(message: string, options?: ToastOptions): void {
    dispatchToast((toast) => {
      toast.error(message, options);
    });
  },
};
