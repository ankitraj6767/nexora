'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { cookieSecure } from '@/lib/session';
import { LOCALE_COOKIE, isLanguageTag } from '@/i18n/config';

/**
 * Remembers a language on this device, for a reader who is not signed in.
 *
 * A signed-in reader's language is their account preference (`/settings/language`), which also sets this
 * cookie so the choice survives signing out. Not httpOnly: nothing about a language is secret, and the value
 * is only ever read by the server anyway.
 */
export async function setDeviceLocale(data: FormData): Promise<void> {
  const value = data.get('locale');
  if (!isLanguageTag(value)) {
    return;
  }
  await rememberLocale(value);
  revalidatePath('/', 'layout');
}

/** Shared with the account preference action. Only callable from an action or route handler. */
export async function rememberLocale(locale: string): Promise<void> {
  if (!isLanguageTag(locale)) {
    return;
  }
  (await cookies()).set(LOCALE_COOKIE, locale, {
    httpOnly: false,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 400,
    secure: cookieSecure(),
  });
}
