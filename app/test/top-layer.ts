/**
 * Dialogs and popovers as a browser has them, which jsdom doesn't: they open and close, say so, give focus back, and
 * go with Escape. Nothing is drawn, so where they are and what they cover isn't here.
 */

const page = globalThis.document;
const shown: { element: HTMLElement; close: () => void; returnTo: Element | null }[] = [];

function enter(element: HTMLElement, close: () => void): void {
  shown.push({ element, close, returnTo: page.activeElement });
}

function leave(element: HTMLElement): void {
  const at = shown.findIndex((entry) => entry.element === element);
  const [entry] = at < 0 ? [] : shown.splice(at, 1);
  if (entry?.returnTo instanceof HTMLElement && (element.contains(page.activeElement) || element.matches('dialog'))) {
    entry.returnTo.focus();
  }
}

function tell(element: HTMLElement, type: 'beforetoggle' | 'toggle', newState: 'open' | 'closed'): void {
  const oldState = newState === 'open' ? 'closed' : 'open';
  element.dispatchEvent(Object.assign(new Event(type), { newState, oldState }));
}

if (page) {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
      enter(this, () => this.dispatchEvent(new Event('cancel', { cancelable: true })) && this.close());
      this.querySelector<HTMLElement>('button, input, a[href], select, textarea')?.focus();
    },
    close(this: HTMLDialogElement) {
      this.open = false;
      leave(this);
    },
  });
  Object.assign(HTMLElement.prototype, {
    showPopover(this: HTMLElement) {
      tell(this, 'beforetoggle', 'open');
      enter(this, () => this.hidePopover());
      // jsdom hides every popover, and nothing hidden takes focus.
      this.style.display = 'block';
      setTimeout(() => tell(this, 'toggle', 'open'));
    },
    hidePopover(this: HTMLElement) {
      if (shown.some(({ element }) => element === this)) {
        tell(this, 'beforetoggle', 'closed');
        leave(this);
        this.style.display = '';
        setTimeout(() => tell(this, 'toggle', 'closed'));
      }
    },
  });
  page.addEventListener('click', ({ target }) => {
    const button = target instanceof Element ? target.closest('[popovertarget]') : null;
    const popover = button && page.getElementById(button.getAttribute('popovertarget') ?? '');
    if (popover) {
      popover[shown.some(({ element }) => element === popover) ? 'hidePopover' : 'showPopover']();
    }
  });
  page.addEventListener('keydown', ({ key }) => {
    if (key === 'Escape') {
      shown.at(-1)?.close();
    }
  });
}
