// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast, toastStore } from '~/lib/toast';
import { Modal } from './primitives/Modal';
import { Toaster } from './Toaster';

let container: HTMLElement;
let root: Root;
const region = () => document.querySelector('[aria-live="polite"]')!;
const said = () => Array.from(region().querySelectorAll('p'), (line) => line.textContent);

beforeEach(async () => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  vi.useFakeTimers();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<Toaster />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  toastStore.set([]);
  vi.useRealTimers();
});

it('says the last three things, each for a few seconds', async () => {
  await act(async () => ['one', 'two', 'three', 'four'].forEach((text) => toast.message(text)));
  expect(said()).toEqual(['two', 'three', 'four']);
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(said()).toEqual([]);
});

it('stays while it has focus', async () => {
  await act(async () => toast.error('It failed'));
  const dismiss = region().querySelector<HTMLElement>('[aria-label="Dismiss"]')!;
  await act(async () => dismiss.focus());
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(said()).toEqual(['It failed']);
  await act(async () => dismiss.click());
  expect(said()).toEqual([]);
});

it('does what it offers, once', async () => {
  const undo = vi.fn();
  await act(async () => toast.success('Deleted', { action: { label: 'Undo', onClick: undo } }));
  await act(async () => region().querySelector('button')!.click());
  expect(undo).toHaveBeenCalledOnce();
  expect(said()).toEqual([]);
});

it('speaks from inside an open dialog, which alone can be read', async () => {
  const page = (open: boolean) => (
    <>
      <Toaster />
      {open && <Modal title="Example">Content</Modal>}
    </>
  );
  await act(async () => root.render(page(true)));
  await act(async () => toast.success('Saved'));
  expect(region().closest('dialog')).not.toBeNull();
  await act(async () => root.render(page(false)));
  expect(region().closest('dialog')).toBeNull();
  expect(said()).toEqual(['Saved']);
});
