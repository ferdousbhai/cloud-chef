import { useCallback, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createAtom } from '~/lib/observable';

/** The dialogs open now, the one on top last. */
export const openDialogs = createAtom<HTMLDialogElement[]>([]);

/** A dialog over the page while it is rendered. Without `onClose` only what is in it ends it. */
export function Modal({
  children,
  onClose,
  title,
  description,
}: {
  children: ReactNode;
  onClose?: () => void;
  title: string;
  description?: string;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const pressedOutside = useRef(false);
  const show = useCallback((dialog: HTMLDialogElement) => {
    dialog.showModal();
    openDialogs.set([...openDialogs.get(), dialog]);
    setShown(true);
    return () => {
      openDialogs.set(openDialogs.get().filter((open) => open !== dialog));
      // Closed before it is removed, so focus goes back to what opened it.
      dialog.close();
    };
  }, []);

  return createPortal(
    <dialog
      ref={show}
      closedby={onClose ? 'closerequest' : 'none'}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      className="fixed inset-4 m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-auto overscroll-contain rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 text-content-primary shadow-xl backdrop:bg-black/50 focus:outline-hidden"
      onCancel={(event) => {
        // A file picker in the dialog says `cancel` too.
        if (event.target === event.currentTarget) {
          event.preventDefault();
          onClose?.();
        }
      }}
      onPointerDown={(event) => {
        pressedOutside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // The dialog's content covers it, so it is itself clicked only outside; text selected past its edge isn't.
        if (pressedOutside.current && event.target === event.currentTarget) {
          onClose?.();
        }
      }}
    >
      <div className="p-5">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 id={`${id}-title`} className="font-semibold">
            {title}
          </h2>
          {onClose && (
            <button
              type="button"
              className="cc-icon-button flex size-8 items-center justify-center text-content-secondary hover:text-content-primary"
              aria-label="Close dialog"
              onClick={onClose}
            >
              <span aria-hidden>×</span>
            </button>
          )}
        </div>
        {description && (
          <p id={`${id}-description`} className="mb-3 text-sm text-content-secondary">
            {description}
          </p>
        )}
        {/* An input can take focus as it appears only once the dialog is open. */}
        {shown && children}
      </div>
    </dialog>,
    document.body,
  );
}
