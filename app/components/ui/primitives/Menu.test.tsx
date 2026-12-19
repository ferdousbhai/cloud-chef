// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Menu, MenuItem } from './Menu';

const BUTTON = { title: 'More' };
const renamed = vi.fn();
let container: HTMLElement;
let root: Root;
let button: HTMLButtonElement;

beforeEach(async () => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () =>
    root.render(
      <Menu buttonProps={BUTTON}>
        <MenuItem>Open</MenuItem>
        <MenuItem action={() => renamed(document.activeElement)}>Rename</MenuItem>
        <MenuItem danger>Delete</MenuItem>
      </Menu>,
    ),
  );
  button = container.querySelector('button')!;
  button.focus();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** Does it, and waits until the menu has said it is open. */
async function settle(what: () => void) {
  await act(async () => what());
  await act(async () => new Promise((resolve) => setTimeout(resolve)));
}

const press = (key: string) =>
  settle(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));

it('opens from its button and goes through its items by key', async () => {
  await press('ArrowDown');
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const visited = [document.activeElement?.textContent];
  for (const key of ['ArrowDown', 'End', 'ArrowDown', 'ArrowUp', 'Home', 'r']) {
    await press(key);
    visited.push(document.activeElement?.textContent);
  }
  expect(visited).toEqual(['Open', 'Rename', 'Delete', 'Open', 'Delete', 'Open', 'Rename']);
});

it.each(['Escape', 'Tab'])('closes with %s and gives focus back to its button', async (key) => {
  await settle(() => button.click());
  await press(key);
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelector('[role="menuitem"]')).toBeNull();
  expect(document.activeElement).toBe(button);
});

it('closes before it does what was picked, so a dialog that opens gives focus back to its button', async () => {
  await settle(() => button.click());
  await settle(() => container.querySelectorAll<HTMLElement>('[role="menuitem"]')[1].click());
  expect(renamed).toHaveBeenCalledExactlyOnceWith(button);
  expect(button.getAttribute('aria-expanded')).toBe('false');
});
