'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { cookieSecure } from '@/lib/session';
import { THEME_COOKIE, isTheme, type Theme } from '@/lib/theme';
import { DATA_SAVER_COOKIE, isDataSaverChoice, type DataSaverChoice } from '@/lib/data-saver';
import { rememberLocale } from '../../locale-actions';
import type { ActionResult } from '../actions';

export interface AccountPreferences {
  locale: string;
  timezone: string;
  countryCode?: string | null;
  region: string;
  /** ISO-639-1 codes, most preferred first (V1073). Absent from a server that predates them. */
  contentLanguages?: string[];
  /**
   * Translate posts in other languages as they come into view. Acted on by this client only when the server has a
   * translation provider (`capabilities.translation`).
   */
  translateAutomatically?: boolean;
}

type LanguageChanges = Pick<
  AccountPreferences,
  'locale' | 'timezone' | 'contentLanguages' | 'translateAutomatically'
>;
type LanguageUpdate = Partial<LanguageChanges>;

const LANGUAGE_UNCONFIRMED =
  'We could not confirm your language and region changes. Reload to check what was saved.';

function confirmsLanguageChanges(
  receipt: unknown,
  changes: LanguageUpdate,
): receipt is AccountPreferences {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return false;
  const view = receipt as Record<string, unknown>;
  if (
    typeof view.locale !== 'string' ||
    !view.locale.trim() ||
    typeof view.timezone !== 'string' ||
    !view.timezone.trim() ||
    typeof view.region !== 'string' ||
    !view.region.trim() ||
    (view.countryCode != null && typeof view.countryCode !== 'string') ||
    (view.translateAutomatically !== undefined &&
      typeof view.translateAutomatically !== 'boolean') ||
    (view.contentLanguages !== undefined &&
      (!Array.isArray(view.contentLanguages) ||
        view.contentLanguages.some(
          (code: unknown) => typeof code !== 'string' || !/^[a-z]{2}$/.test(code),
        )))
  )
    return false;
  if (changes.locale && view.locale.toLowerCase() !== changes.locale.trim().toLowerCase())
    return false;
  if (changes.timezone && view.timezone !== changes.timezone.trim()) return false;
  if (
    changes.translateAutomatically !== undefined &&
    view.translateAutomatically !== changes.translateAutomatically
  )
    return false;
  if (changes.contentLanguages !== undefined) {
    // Native stores the lower-case primary language subtag, deduplicated in the submitted order.
    const expected = [
      ...new Set(
        changes.contentLanguages.map((tag) => tag.trim().split(/[-_]/, 1)[0]?.toLowerCase()),
      ),
    ];
    if (
      !Array.isArray(view.contentLanguages) ||
      view.contentLanguages.length !== expected.length ||
      view.contentLanguages.some((code, index) => code !== expected[index])
    )
      return false;
  }
  return true;
}

/**
 * Saves language, timezone, reading languages and/or the translation choice on the account. Only what changed is
 * sent: an absent field is left alone by the server, and an empty `contentLanguages` clears the list.
 */
export async function saveLocalePreferences(
  changes: LanguageUpdate,
): Promise<ActionResult & { view?: AccountPreferences }> {
  if (
    !changes.locale &&
    !changes.timezone &&
    changes.contentLanguages === undefined &&
    changes.translateAutomatically === undefined
  ) {
    return { ok: true };
  }
  try {
    let completeJson = false;
    const view = await api<unknown>('/api/v1/users/me/preferences', {
      method: 'PATCH',
      body: changes,
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        completeJson =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ===
            'application/json';
      },
    });
    if (!completeJson || !confirmsLanguageChanges(view, changes)) {
      return { ok: false, error: LANGUAGE_UNCONFIRMED };
    }
    // Mirrored into the device cookie so the screens stay in this language after signing out. The account
    // value still wins while signed in (i18n/server.ts), so another device changing it is not overridden.
    if (view?.locale) {
      await rememberLocale(view.locale);
    }
    // The layout re-renders with the new catalogue and direction, because `<html lang dir>` live there.
    revalidatePath('/', 'layout');
    return { ok: true, view };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: LANGUAGE_UNCONFIRMED };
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
