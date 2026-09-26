/** Appearance: a per-device cookie, applied as `data-theme` on `<html>` by the root layout. */

export const THEME_COOKIE = 'nx_theme';

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

/** The `data-theme` value, or undefined for "follow the system" (the tokens' media query then applies). */
export function dataTheme(cookie: string | undefined): 'light' | 'dark' | undefined {
  return cookie === 'light' || cookie === 'dark' ? cookie : undefined;
}
