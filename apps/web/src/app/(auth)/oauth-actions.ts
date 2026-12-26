'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { isCountryCode, preferredLocale } from '@/lib/locale-options';
import { signupOnboardingDestination } from '@/lib/onboarding-session';
import { applyLoginOutcome } from '@/lib/login-outcome';
import { clearPendingSignup, readPendingSignup } from '@/lib/oauth';
import { completeLoginJson, confirmedLoginReceipt } from '@/lib/login-receipts';
import { clearInviteToken, readInviteToken } from '@/lib/invite-cookie';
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
export async function completeOAuthSignup(previous: FormState, data: FormData): Promise<FormState> {
  if (previous.code === 'OAUTH_SIGNUP_REVIEW') return previous;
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

  // The invite is scoped to /register, which includes this same-origin completion page.
  const inviteToken = await readInviteToken();
  const review = async (): Promise<FormState> => {
    await clearPendingSignup();
    return {
      code: 'OAUTH_SIGNUP_REVIEW',
      error:
        'We could not confirm account creation. Start a fresh sign-in before trying to create an account again.',
    };
  };
  let outcome: unknown;
  let whole = false;
  try {
    outcome = await api<unknown>('/api/v1/auth/oauth/signup', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeLoginJson(headers);
      },
      body: {
        ticket: pending.ticket,
        handle,
        displayName,
        birthDate,
        countryCode,
        ...(locale ? { locale } : {}),
        ...(timezone ? { timezone } : {}),
        ...(inviteToken ? { inviteToken } : {}),
      },
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 425 &&
      error.code !== 'UNKNOWN' &&
      error.code !== 'OAUTH_FAILED'
    ) {
      return { error: error.fieldMessage('handle') ?? error.message, code: error.code };
    }
    return review();
  }

  const receipt = whole ? confirmedLoginReceipt(outcome) : null;
  if (!receipt) return review();
  await clearPendingSignup();
  if (inviteToken) await clearInviteToken();
  const applied = await applyLoginOutcome(outcome);
  if ('error' in applied) {
    return { code: 'OAUTH_SIGNUP_REVIEW', error: applied.error };
  }
  await queueAnalyticsEvent('registration_completed', { method: pending.provider });
  redirect(receipt.status === 'AUTHENTICATED' ? await signupOnboardingDestination() : applied.next);
}
