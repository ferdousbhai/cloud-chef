import { createAtom, useAtom } from './observable';

export type Theme = 'dark' | 'light';
/** What the person chose in Settings: a theme, or to follow the device's. Dark until they choose. */
export type ThemePreference = Theme | 'system';

/** Holds the person's choice; absent means dark, as `__root.tsx`'s early script reads it. */
export const THEME_KEY = 'cloudchef_theme';

const DARK_QUERY = '(prefers-color-scheme: dark)';
const DEFAULT_PREFERENCE: ThemePreference = 'dark';

const themePreferenceStore = createAtom<ThemePreference>(storedPreference());
/** The theme the page shows now. */
export const themeStore = createAtom<Theme>(resolve(themePreferenceStore.get()));

export function useTheme(): Theme {
  return useAtom(themeStore);
}

export function useThemePreference(): ThemePreference {
  return useAtom(themePreferenceStore);
}

function isPreference(value: string | null): value is ThemePreference {
  return value === 'dark' || value === 'light' || value === 'system';
}

function storedPreference(): ThemePreference {
  try {
    // Absent on the server, where reading it throws.
    const stored = localStorage.getItem(THEME_KEY);
    return isPreference(stored) ? stored : DEFAULT_PREFERENCE;
  } catch {
    // Storage can be unavailable in privacy-restricted browser contexts.
    return DEFAULT_PREFERENCE;
  }
}

function deviceTheme(): Theme {
  return globalThis.window?.matchMedia?.(DARK_QUERY).matches ? 'dark' : 'light';
}

function resolve(preference: ThemePreference): Theme {
  return preference === 'system' ? deviceTheme() : preference;
}

/** Saves the person's choice and shows it at once. */
export function setThemePreference(preference: ThemePreference) {
  themePreferenceStore.set(preference);
  themeStore.set(resolve(preference));
  try {
    localStorage.setItem(THEME_KEY, preference);
  } catch {
    // The choice still holds for this page.
  }
}

// Following the device: when it switches between light and dark, so does the page.
// Not on the server, where there is no window.
globalThis.window?.matchMedia?.(DARK_QUERY).addEventListener('change', () => {
  if (themePreferenceStore.get() === 'system') {
    themeStore.set(deviceTheme());
  }
});
