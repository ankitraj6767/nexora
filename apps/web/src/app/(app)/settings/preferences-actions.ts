'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { cookieSecure } from '@/lib/session';
import { THEME_COOKIE, isTheme, type Theme } from '@/lib/theme';
import type { ActionResult } from '../actions';

export interface AccountPreferences {
  locale: string;
  timezone: string;
  countryCode?: string;
  region: string;
}

/** Saves language and/or timezone on the account. Only what changed is sent. */
export async function saveLocalePreferences(changes: {
  locale?: string;
  timezone?: string;
}): Promise<ActionResult & { view?: AccountPreferences }> {
  if (!changes.locale && !changes.timezone) {
    return { ok: true };
  }
  try {
    const view = await api<AccountPreferences>('/api/v1/users/me/preferences', {
      method: 'PATCH',
      body: changes,
    });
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
