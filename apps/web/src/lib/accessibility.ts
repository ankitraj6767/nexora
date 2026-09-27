/**
 * Accessibility preferences: per-device cookies, applied as `data-*` attributes on `<html>` by the root
 * layout — the same mechanism as the theme, and for the same reason. They are in the first byte of HTML,
 * so a reader who needs larger text or no motion never sees a frame of the default first.
 *
 * <h2>Why cookies and not the account</h2>
 * These describe a screen and a situation more than a person: larger text on a phone held at arm's length,
 * normal text on a desktop monitor. There is also no account endpoint for them, and inventing a client-only
 * copy that pretended to sync would be worse than being honest that it is per device.
 *
 * <h2>"Match my device" is always the default</h2>
 * Motion and contrast default to the operating system's own setting (`prefers-reduced-motion`,
 * `prefers-contrast`), which the stylesheet honours without any cookie. The choices here can only *add*
 * accommodation — "always reduce motion", "always increase contrast" — never switch off something the
 * system asked for. A site that overrides an OS-level reduced-motion request is how vestibular disorders
 * turn into migraines.
 */

export const MOTION_COOKIE = 'nx_motion';
export const TEXT_SIZE_COOKIE = 'nx_text';
export const CONTRAST_COOKIE = 'nx_contrast';

export const MOTION_CHOICES = ['system', 'reduce'] as const;
export const TEXT_SIZE_CHOICES = ['default', 'large', 'larger'] as const;
export const CONTRAST_CHOICES = ['system', 'more'] as const;

export type MotionChoice = (typeof MOTION_CHOICES)[number];
export type TextSizeChoice = (typeof TEXT_SIZE_CHOICES)[number];
export type ContrastChoice = (typeof CONTRAST_CHOICES)[number];

export interface AccessibilityPreferences {
  motion: MotionChoice;
  textSize: TextSizeChoice;
  contrast: ContrastChoice;
}

function pick<T extends string>(choices: readonly T[], value: string | undefined, fallback: T): T {
  return (choices as readonly string[]).includes(value ?? '') ? (value as T) : fallback;
}

export function readAccessibility(
  get: (name: string) => string | undefined,
): AccessibilityPreferences {
  return {
    motion: pick(MOTION_CHOICES, get(MOTION_COOKIE), 'system'),
    textSize: pick(TEXT_SIZE_CHOICES, get(TEXT_SIZE_COOKIE), 'default'),
    contrast: pick(CONTRAST_CHOICES, get(CONTRAST_COOKIE), 'system'),
  };
}

/**
 * The attributes for `<html>`. A default choice produces no attribute at all, so the stylesheet's media
 * queries (the OS setting) are what apply.
 */
export function accessibilityAttributes(prefs: AccessibilityPreferences): Record<string, string> {
  return {
    ...(prefs.motion === 'reduce' ? { 'data-motion': 'reduce' } : {}),
    ...(prefs.textSize !== 'default' ? { 'data-text-size': prefs.textSize } : {}),
    ...(prefs.contrast === 'more' ? { 'data-contrast': 'more' } : {}),
  };
}

/**
 * Whether motion should be avoided right now, for JavaScript-driven movement (smooth scrolling, auto-advancing
 * stories). CSS handles its own; this is for the code paths CSS cannot reach.
 */
export function prefersReducedMotion(): boolean {
  if (typeof document === 'undefined') {
    return true;
  }
  if (document.documentElement.dataset.motion === 'reduce') {
    return true;
  }
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
