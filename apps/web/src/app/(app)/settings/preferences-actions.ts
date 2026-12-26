'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { cookieSecure } from '@/lib/session';
import { THEME_COOKIE, isTheme, type Theme } from '@/lib/theme';
import { DATA_SAVER_COOKIE, isDataSaverChoice, type DataSaverChoice } from '@/lib/data-saver';
import { rememberLocale } from '../../locale-actions';
import { isLanguageTag } from '@/i18n/config';
import type { ActionResult } from '../actions';
import { verifyCurrentStepUpScope } from './security/step-up-actions';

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

const LANGUAGE_REVIEW = { ok: false, code: 'LANGUAGE_REVIEW' } as const;
const languageKeys = ['locale', 'timezone', 'contentLanguages', 'translateAutomatically'] as const;
function completePreferences(value: unknown): value is AccountPreferences {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const view = value as Record<string, unknown>;
  return (
    typeof view.locale === 'string' &&
    !!view.locale.trim() &&
    typeof view.timezone === 'string' &&
    !!view.timezone.trim() &&
    typeof view.region === 'string' &&
    !!view.region.trim() &&
    (view.countryCode == null || typeof view.countryCode === 'string') &&
    typeof view.translateAutomatically === 'boolean' &&
    Array.isArray(view.contentLanguages) &&
    view.contentLanguages.length <= 10 &&
    new Set(view.contentLanguages).size === view.contentLanguages.length &&
    view.contentLanguages.every(
      (code: unknown) => typeof code === 'string' && /^[a-z]{2}$/.test(code),
    )
  );
}
function sameLanguages(left: string[] | undefined, right: string[] | undefined): boolean {
  return (
    !!left &&
    !!right &&
    left.length === right.length &&
    left.every((code, index) => code === right[index])
  );
}
function validUpdate(value: unknown): value is LanguageUpdate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((key) => !languageKeys.includes(key as (typeof languageKeys)[number])))
    return false;
  return (
    (row.locale === undefined || (typeof row.locale === 'string' && !!row.locale.trim())) &&
    (row.timezone === undefined || (typeof row.timezone === 'string' && !!row.timezone.trim())) &&
    (row.translateAutomatically === undefined || typeof row.translateAutomatically === 'boolean') &&
    (row.contentLanguages === undefined ||
      (Array.isArray(row.contentLanguages) &&
        row.contentLanguages.length <= 50 &&
        row.contentLanguages.every(
          (tag: unknown) =>
            typeof tag === 'string' &&
            tag.length <= 35 &&
            /^[A-Za-z]{2}(?:[-_][A-Za-z0-9]+)*$/.test(tag.trim()),
        )))
  );
}
function confirmsLanguageChanges(view: AccountPreferences, changes: LanguageUpdate): boolean {
  if (
    changes.locale !== undefined &&
    view.locale.toLowerCase() !== changes.locale.trim().toLowerCase()
  )
    return false;
  if (changes.timezone !== undefined && view.timezone !== changes.timezone.trim()) return false;
  if (
    changes.translateAutomatically !== undefined &&
    view.translateAutomatically !== changes.translateAutomatically
  )
    return false;
  if (changes.contentLanguages !== undefined) {
    const expected = [
      ...new Set(
        changes.contentLanguages.map((tag) => tag.trim().split(/[-_]/, 1)[0]?.toLowerCase() ?? ''),
      ),
    ];
    if (!sameLanguages(view.contentLanguages, expected)) return false;
  }
  return true;
}
function matchesBaseline(
  before: AccountPreferences,
  fresh: AccountPreferences,
  changes: LanguageUpdate,
): boolean {
  return (
    (changes.locale === undefined || before.locale.toLowerCase() === fresh.locale.toLowerCase()) &&
    (changes.timezone === undefined || before.timezone === fresh.timezone) &&
    (changes.contentLanguages === undefined ||
      sameLanguages(before.contentLanguages, fresh.contentLanguages)) &&
    (changes.translateAutomatically === undefined ||
      before.translateAutomatically === fresh.translateAutomatically)
  );
}
function wholePreferenceJson(headers: Headers): boolean {
  const media = headers.get('content-type');
  return (
    !headers.has('content-range') &&
    media !== null &&
    !media.includes(',') &&
    media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  );
}
async function readPreferences(): Promise<AccountPreferences | null> {
  let whole = false;
  const view = await api<unknown>('/api/v1/users/me/preferences', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    onHeaders: (headers) => {
      whole = wholePreferenceJson(headers);
    },
  });
  return whole && completePreferences(view) ? view : null;
}
export async function readOwnedLocalePreferences(
  userId: string,
  binding: string,
): Promise<AccountPreferences | null> {
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return null;
    return await readPreferences();
  } catch {
    return null;
  }
}
/** Save only the deliberate rendered own fields, never overwriting a known changed same field.
 * The precheck is not an atomic compare-and-set across devices; the existing API remains authoritative. */
export async function saveLocalePreferences(
  userId: string,
  binding: string,
  baseline: AccountPreferences,
  changes: LanguageUpdate,
): Promise<ActionResult & { view?: AccountPreferences }> {
  if (!completePreferences(baseline) || !validUpdate(changes)) return LANGUAGE_REVIEW;
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return LANGUAGE_REVIEW;
    const fresh = await readPreferences();
    if (!fresh || !matchesBaseline(baseline, fresh, changes)) return LANGUAGE_REVIEW;
    if (Object.values(changes).every((value) => value === undefined))
      return { ok: true, view: fresh };
    let whole = false;
    const view = await api<unknown>('/api/v1/users/me/preferences', {
      method: 'PATCH',
      body: changes,
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders: (headers) => {
        whole = wholePreferenceJson(headers);
      },
    });
    if (!whole || !completePreferences(view) || !confirmsLanguageChanges(view, changes))
      return LANGUAGE_REVIEW;
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 403, 408, 409].includes(error.status) &&
      error.code !== 'UNKNOWN'
    )
      return { ok: false, error: error.message, code: error.code };
    return LANGUAGE_REVIEW;
  }
  const stored = await readPreferences().catch(() => null);
  if (!stored || !confirmsLanguageChanges(stored, changes)) return LANGUAGE_REVIEW;
  // No Flight revalidation or cookie mutation in the account write response.
  return { ok: true, view: stored };
}
/** Device fallback is mirrored only for the exact current own account after durable account
 * acknowledgement. The account mutation is never replayed to recover a cookie receipt. */
export async function mirrorOwnedLocale(
  userId: string,
  binding: string,
  expectedLocale: string,
): Promise<ActionResult> {
  try {
    const current = await readOwnedLocalePreferences(userId, binding);
    if (current?.locale !== expectedLocale || !isLanguageTag(current.locale))
      return LANGUAGE_REVIEW;
    await rememberLocale(current.locale);
    return { ok: true };
  } catch {
    return LANGUAGE_REVIEW;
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
