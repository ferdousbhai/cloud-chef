// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

const closed = vi.fn();
let container: HTMLElement;
let root: Root;

function Example({ closable = true }: { closable?: boolean }) {
  const [open, setOpen] = useState(false);
  const close = () => {
    closed();
    setOpen(false);
  };
  return (
    <>
      <button onClick={() => setOpen(true)}>Open dialog</button>
      {open && (
        <Modal title="Example" onClose={closable ? close : undefined}>
          <input type="file" />
          <input autoFocus aria-label="Name" />
        </Modal>
      )}
    </>
  );
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  closed.mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function openFrom(example: React.ReactNode) {
  await act(async () => root.render(example));
  const opener = container.querySelector('button')!;
  opener.focus();
  await act(async () => opener.click());
  return { opener, dialog: document.querySelector('dialog')! };
}

async function press(target: EventTarget, ...events: Event[]) {
  await act(async () => events.forEach((event) => target.dispatchEvent(event)));
}

const pointerDown = () => new MouseEvent('pointerdown', { bubbles: true });
const click = () => new MouseEvent('click', { bubbles: true });
const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });

it('takes focus to the field that asks for it, and back to the opener when it closes', async () => {
  const { opener, dialog } = await openFrom(<Example />);
  expect(document.activeElement).toBe(dialog.querySelector('[aria-label="Name"]'));
  await press(dialog.querySelector('[aria-label="Close dialog"]')!, click());
  expect(document.querySelector('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it('closes with Escape and a press outside it', async () => {
  const { dialog } = await openFrom(<Example />);
  await press(document.body, escape());
  expect(closed).toHaveBeenCalledOnce();
  expect(dialog.isConnected).toBe(false);

  const again = await openFrom(<Example />);
  await press(again.dialog, pointerDown(), click());
  expect(closed).toHaveBeenCalledTimes(2);
});

it('stays for a file picker given up on, and for text selected past its edge', async () => {
  const { dialog } = await openFrom(<Example />);
  await press(dialog.querySelector('input')!, new Event('cancel', { bubbles: true }));
  await press(dialog.querySelector('input')!, pointerDown());
  await press(dialog, click());
  expect(closed).not.toHaveBeenCalled();
});

it('stays until what is in it ends it when it has no way to close', async () => {
  const { dialog } = await openFrom(<Example closable={false} />);
  expect(dialog.querySelector('[aria-label="Close dialog"]')).toBeNull();
  await press(document.body, escape());
  await press(dialog, pointerDown(), click());
  expect(dialog.open).toBe(true);
});
