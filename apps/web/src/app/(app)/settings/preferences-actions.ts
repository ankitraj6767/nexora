'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { cookieSecure } from '@/lib/session';
import { THEME_COOKIE, isTheme, type Theme } from '@/lib/theme';
import {
  CONTRAST_CHOICES,
  CONTRAST_COOKIE,
  MOTION_CHOICES,
  MOTION_COOKIE,
  TEXT_SIZE_CHOICES,
  TEXT_SIZE_COOKIE,
  type AccessibilityPreferences,
} from '@/lib/accessibility';
import { DATA_SAVER_COOKIE, isDataSaverChoice, type DataSaverChoice } from '@/lib/data-saver';
import { rememberLocale } from '../../locale-actions';
import type { ActionResult } from '../actions';

export interface AccountPreferences {
  locale: string;
  timezone: string;
  countryCode?: string;
  region: string;
  /** ISO-639-1 codes, most preferred first (V1073). Absent from a server that predates them. */
  contentLanguages?: string[];
  /**
   * Translate posts in other languages as they come into view. Acted on by this client only when the server has a
   * translation provider (`capabilities.translation`).
   */
  translateAutomatically?: boolean;
}

/**
 * Saves language, timezone, reading languages and/or the translation choice on the account. Only what changed is
 * sent: an absent field is left alone by the server, and an empty `contentLanguages` clears the list.
 */
export async function saveLocalePreferences(changes: {
  locale?: string;
  timezone?: string;
  contentLanguages?: string[];
  translateAutomatically?: boolean;
}): Promise<ActionResult & { view?: AccountPreferences }> {
  if (
    !changes.locale &&
    !changes.timezone &&
    changes.contentLanguages === undefined &&
    changes.translateAutomatically === undefined
  ) {
    return { ok: true };
  }
  try {
    const view = await api<AccountPreferences>('/api/v1/users/me/preferences', {
      method: 'PATCH',
      body: changes,
    });
    // Mirrored into the device cookie so the screens stay in this language after signing out. The account
    // value still wins while signed in (i18n/server.ts), so another device changing it is not overridden.
    if (view?.locale) {
      await rememberLocale(view.locale);
    }
    // The layout re-renders with the new catalogue and direction, because `<html lang dir>` live there.
    revalidatePath('/', 'layout');
    return { ok: true, view };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not save your language and region.' };
  }
}

/**
 * Appearance is a per-device choice, kept in a cookie rather than on the account: somebody may want dark mode on
 * their phone at night and light on a bright office monitor. Read by the root layout on the server, so the right
 * theme is in the first byte of HTML and nothing flashes.
 */
export async function saveTheme(theme: Theme): Promise<ActionResult> {
  if (!isTheme(theme)) {
    return { ok: false, error: 'Choose light, dark or system.' };
  }
  const jar = await cookies();
  if (theme === 'system') {
    jar.delete(THEME_COOKIE);
  } else {
    jar.set(THEME_COOKIE, theme, {
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 400,
      secure: cookieSecure(),
    });
  }
  revalidatePath('/', 'layout');
  return { ok: true };
}

/**
 * Saves one accessibility preference on this device. Same cookie treatment as the theme — see
 * `lib/accessibility.ts` for why these are per device. A default choice deletes the cookie rather than
 * storing "system", so the OS setting is what applies and nothing stale lingers.
 */
export async function saveAccessibility<K extends keyof AccessibilityPreferences>(
  key: K,
  value: AccessibilityPreferences[K],
): Promise<ActionResult> {
  const spec = {
    motion: { cookie: MOTION_COOKIE, choices: MOTION_CHOICES, fallback: 'system' },
    textSize: { cookie: TEXT_SIZE_COOKIE, choices: TEXT_SIZE_CHOICES, fallback: 'default' },
    contrast: { cookie: CONTRAST_COOKIE, choices: CONTRAST_CHOICES, fallback: 'system' },
  }[key] as { cookie: string; choices: readonly string[]; fallback: string } | undefined;
  if (!spec?.choices.includes(value)) {
    return { ok: false, error: 'That is not one of the choices.' };
  }
  const jar = await cookies();
  if (value === spec.fallback) {
    jar.delete(spec.cookie);
  } else {
    jar.set(spec.cookie, value, {
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 400,
      secure: cookieSecure(),
    });
  }
  // Changing these per-device cookies already updates the current layout.
  // This action does not change any cached data.
  return { ok: true };
}

/**
 * Saves the data-saver choice on this device. See `lib/data-saver.ts`: a per-device cookie like the theme, since
 * the API has no account field for it and the right answer depends on the connection. "Follow my browser" is the
 * default and deletes the cookie, so the `Save-Data` signal is what applies.
 */
export async function saveDataSaver(choice: DataSaverChoice): Promise<ActionResult> {
  if (!isDataSaverChoice(choice)) {
    return { ok: false, error: 'That is not one of the choices.' };
  }
  const jar = await cookies();
  if (choice === 'system') {
    jar.delete(DATA_SAVER_COOKIE);
  } else {
    jar.set(DATA_SAVER_COOKIE, choice, {
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 400,
      secure: cookieSecure(),
    });
  }
  revalidatePath('/', 'layout');
  return { ok: true };
}
