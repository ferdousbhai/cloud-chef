import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { openDialogs } from '@ui/Modal';
import { useAtom } from '~/lib/observable';
import { dismissToast, toastStore, type Toast } from '~/lib/toast';
import { classNames } from '~/utils/classNames';

const SHOWN_MS = 4_000;

const TONES = {
  message: 'bg-bolt-elements-background-depth-1 text-content-primary',
  success: 'bg-background-success text-content-success',
  error: 'bg-background-error text-content-error',
} satisfies Record<Toast['tone'], string>;

/** What `toast` says, in the corner of the page, and read aloud. It stays while pointed at or focused. */
export function Toaster() {
  const toasts = useAtom(toastStore);
  // Nothing outside an open dialog can be reached or read aloud, so it speaks from inside.
  const dialog = useAtom(openDialogs).at(-1);
  const [held, setHeld] = useState(false);
  const region = (
    <section
      aria-label="Messages"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-6 z-50 grid gap-2 text-sm sm:left-auto sm:w-90"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {toasts.map((shown) => (
        <ToastCard key={shown.id} shown={shown} held={held} />
      ))}
    </section>
  );
  return dialog ? createPortal(region, dialog) : region;
}

function ToastCard({ shown: { id, tone, text, action }, held }: { shown: Toast; held: boolean }) {
  useEffect(() => {
    if (held) {
      return;
    }
    const timer = setTimeout(() => dismissToast(id), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [held, id]);

  return (
    <div
      className={classNames(
        'pointer-events-auto flex items-center gap-3 rounded-lg border border-bolt-elements-borderColor py-2 pl-4 pr-2 shadow-panel transition-[opacity,translate] wrap-anywhere starting:translate-y-2 starting:opacity-0',
        TONES[tone],
      )}
    >
      <p className="min-w-0 flex-1 py-1 font-medium">{text}</p>
      {action ? (
        <button
          type="button"
          className="shrink-0 rounded-md border border-current px-2 py-1 text-xs font-medium"
          onClick={() => {
            dismissToast(id);
            action.onClick();
          }}
        >
          {action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="cc-icon-button flex size-7 shrink-0 items-center justify-center"
        aria-label="Dismiss"
        onClick={() => dismissToast(id)}
      >
        <span aria-hidden>×</span>
      </button>
    </div>
  );
}
