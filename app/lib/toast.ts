import { createAtom } from './observable';

type ToastAction = { label: string; onClick: () => void };
export type Toast = {
  id: number;
  tone: 'message' | 'success' | 'error';
  text: string;
  action?: ToastAction;
};

/** As many as fit in a corner; an older one gives way. */
const MAX_TOASTS = 3;

export const toastStore = createAtom<Toast[]>([]);
let lastId = 0;

function say(tone: Toast['tone']) {
  return (text: string, options?: { action?: ToastAction }): void => {
    lastId += 1;
    toastStore.set([...toastStore.get(), { id: lastId, tone, text, action: options?.action }].slice(-MAX_TOASTS));
  };
}

/** Says something in the corner of the page for a few seconds (`Toaster`). */
export const toast = { message: say('message'), success: say('success'), error: say('error') };

export function dismissToast(id: number): void {
  toastStore.set(toastStore.get().filter((shown) => shown.id !== id));
}
