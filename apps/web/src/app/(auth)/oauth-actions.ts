'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { isCountryCode, preferredLocale } from '@/lib/locale-options';
import { signupOnboardingDestination } from '@/lib/onboarding-session';
import { applyLoginOutcome } from '@/lib/login-outcome';
import { clearPendingSignup, readPendingSignup } from '@/lib/oauth';
import type { LoginResponse } from '@/lib/types';
import type { FormState } from './actions';
import { queueAnalyticsEvent } from '@/lib/analytics/pending';

/** `undefined` for an empty field. */
function field(data: FormData, name: string): string | undefined {
  const value = data.get(name);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * Finishes a Google/Apple signup: the provider already verified the email; the person chooses a handle and gives
 * a birth date (the age gate) and a country (the privacy region). The ticket comes from an httpOnly cookie set by
 * the callback, never from the form.
 */
export async function completeOAuthSignup(
  _previous: FormState,
  data: FormData,
): Promise<FormState> {
  const pending = await readPendingSignup();
  if (!pending) {
    return {
      error: 'This sign-up has expired. Start again with Google or Apple.',
      code: 'SIGNUP_EXPIRED',
    };
  }
  const handle = field(data, 'handle');
  const displayName = field(data, 'displayName');
  const birthDate = field(data, 'birthDate');
  const countryCode = field(data, 'countryCode')?.toUpperCase();
  const timezone = field(data, 'timezone');
  const locale = preferredLocale((await headers()).get('accept-language'));
  if (!handle || !displayName || !birthDate) {
    return { error: 'Fill in every field to create your account.' };
  }
  if (!isCountryCode(countryCode)) {
    return { error: 'Choose the country you live in.' };
  }

  let outcome: LoginResponse;
  try {
    outcome = await api<LoginResponse>('/api/v1/auth/oauth/signup', {
      method: 'POST',
      anonymous: true,
      body: {
        ticket: pending.ticket,
        handle,
        displayName,
        birthDate,
        countryCode,
        ...(locale ? { locale } : {}),
        ...(timezone ? { timezone } : {}),
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'OAUTH_FAILED') {
        await clearPendingSignup();
      }
      return { error: error.fieldMessage('handle') ?? error.message, code: error.code };
    }
    return { error: `We could not reach ${brand.name}. Check your connection and try again.` };
  }

  await clearPendingSignup();
  const applied = await applyLoginOutcome(outcome);
  if ('error' in applied) {
    return applied;
  }
  await queueAnalyticsEvent('registration_completed', { method: pending.provider });
  redirect(outcome.status === 'AUTHENTICATED' ? await signupOnboardingDestination() : applied.next);
}
