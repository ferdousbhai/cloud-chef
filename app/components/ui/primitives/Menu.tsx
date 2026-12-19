import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { buttonClassNames, type ButtonVisualProps } from './Button';

/** A button that opens a menu of `MenuItem`s under it. */
export function Menu({
  children,
  buttonProps,
  align = 'end',
}: {
  children: ReactNode;
  /** The button's look; its title also names it and the menu it opens. */
  buttonProps: Pick<ButtonVisualProps, 'children' | 'className' | 'icon' | 'inline' | 'size' | 'variant'> & {
    title: string;
  };
  /** Which edge of the button the menu lines up with: its end by default, its start for one at the left. */
  align?: 'start' | 'end';
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { title, icon, children: label, ...look } = buttonProps;

  return (
    <>
      <button
        type="button"
        id={`${id}-button`}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={title}
        title={title}
        className={buttonClassNames(look)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            event.currentTarget.click();
          }
        }}
      >
        {icon}
        {label}
      </button>
      <div
        id={id}
        popover="auto"
        role="menu"
        aria-labelledby={`${id}-button`}
        data-align={align}
        className="cc-menu max-h-[calc(100dvh-1rem)] min-w-52 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-1.5 text-left text-content-primary shadow-panel"
        onBeforeToggle={(event) => {
          if (event.newState === 'open') {
            setOpen(true);
          }
        }}
        onToggle={(event) => {
          if (event.newState === 'open') {
            itemsOf(event.currentTarget)[0]?.focus();
          } else {
            // Only once it is closed: focus goes back to the button from an item that is still there.
            setOpen(false);
          }
        }}
        onKeyDown={moveFocus}
      >
        {open && children}
      </div>
    </>
  );
}

function itemsOf(menu: HTMLElement): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

/** Arrows, Home and End go through the items, a letter to the next that starts with it; Tab leaves the menu. */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const { key, currentTarget: menu } = event;
  if (key === 'Tab') {
    menu.hidePopover();
    return;
  }
  const items = itemsOf(menu);
  const at = items.findIndex((item) => item === document.activeElement);
  const after = [...items.slice(at + 1), ...items.slice(0, at + 1)];
  const next =
    key === 'ArrowDown'
      ? after[0]
      : key === 'ArrowUp'
        ? after.at(-2)
        : key === 'Home'
          ? items[0]
          : key === 'End'
            ? items.at(-1)
            : key.length === 1 && key !== ' '
              ? after.find((item) => item.textContent?.trim().toLowerCase().startsWith(key.toLowerCase()))
              : undefined;
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

export function MenuItem({
  children,
  action,
  danger = false,
}: {
  children: ReactNode;
  action?: () => void;
  /** A destructive item, in the error color. */
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={`flex min-h-10 w-full items-center gap-2.5 rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm font-medium outline-hidden transition-colors hover:bg-bolt-elements-background-depth-2 focus-visible:bg-bolt-elements-background-depth-2 ${danger ? 'text-content-error' : 'text-content-primary'}`}
      onClick={(event) => {
        // First, so focus is back on the menu's button when a dialog opens and can return there.
        event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
        action?.();
      }}
    >
      {children}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="my-1 h-px bg-bolt-elements-borderColor" />;
}
