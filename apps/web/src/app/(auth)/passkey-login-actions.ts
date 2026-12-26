'use server';

import { redirect } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { applyLoginOutcome } from '@/lib/login-outcome';
import { queueAnalyticsEvent } from '@/lib/analytics/pending';
import { completeLoginJson, confirmedLoginReceipt } from '@/lib/login-receipts';
import { confirmedPasskeyLoginOptions } from '@/lib/passkey-login-receipts';
import type { AssertionOptionsJSON } from '@/lib/webauthn-client';
import type { FormState } from './actions';

/**
 * Passwordless "Sign in with a passkey", as Server Actions (`POST /auth/webauthn/login/options`, then `/login`).
 *
 * Server-side for the same reason as every other sign-in here: the session the API returns is written into httpOnly
 * cookies, which only server code can do, so no token ever reaches browser JavaScript. Unlike the second-factor
 * passkey step on `/login/mfa` there is no ticket to attach — the passkey is the whole sign-in — and the API binds
 * the challenge to this browser's device id, which the BFF sends on both calls.
 */

const UNREACHABLE = `We could not reach ${brand.name}. Check your connection and try again.`;

/** The longest serialised `AuthenticationResponseJSON` the API accepts (`ResponseOnlyRequest`). */
const MAX_RESPONSE_CHARS = 20_000;

/** Fresh options for `navigator.credentials.get`: a single-use server challenge and an empty allow-list. */
export async function beginPasskeyLogin(): Promise<
  { ok: true; options: AssertionOptionsJSON } | { ok: false; error: string; code?: string }
> {
  try {
    let whole = false;
    const raw = await api<unknown>('/api/v1/auth/webauthn/login/options', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeLoginJson(headers);
      },
    });
    const options = whole ? confirmedPasskeyLoginOptions(raw, 'passwordless') : null;
    if (!options)
      return {
        ok: false,
        error: 'We could not confirm passkey options. Try again.',
        code: 'UNEXPECTED_LOGIN_STATUS',
      };
    return { ok: true, options };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: UNREACHABLE };
  }
}

/**
 * Completes the sign-in with the authenticator's `AuthenticationResponseJSON`, serialised.
 *
 * The answer is the same `LoginResponse` as a password sign-in and goes through the same `applyLoginOutcome`, so a
 * new-device step — should policy ever ask for one here — is handled exactly as it is after a password. On success
 * this redirects, so the caller only ever sees a failure. Every refusal of the passkey itself is the API's one
 * `PASSKEY_NOT_ACCEPTED`, passed through unchanged so this page cannot become an oracle the API is not.
 */
export async function finishPasskeyLogin(response: string): Promise<FormState> {
  if (
    typeof response !== 'string' ||
    response.length === 0 ||
    response.length > MAX_RESPONSE_CHARS
  ) {
    return {
      error: 'Your passkey did not return a usable response. Try again.',
      code: 'MALFORMED',
    };
  }

  let outcome: unknown;
  let whole = false;
  try {
    outcome = await api<unknown>('/api/v1/auth/webauthn/login', {
      method: 'POST',
      anonymous: true,
      body: { response },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeLoginJson(headers);
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message, code: error.code };
    }
    return { error: UNREACHABLE };
  }

  const receipt = whole ? confirmedLoginReceipt(outcome) : null;
  if (!receipt)
    return {
      error: 'We could not confirm passkey sign-in. Start a fresh sign-in.',
      code: 'UNEXPECTED_LOGIN_STATUS',
    };
  const applied = await applyLoginOutcome(outcome);
  if ('error' in applied) {
    return applied;
  }
  if (receipt.status === 'AUTHENTICATED') {
    // mfaUsed: the ceremony required user verification, and the session's amr (["webauthn"]) satisfies the MFA
    // policy — so this is reported the way the server treats it.
    await queueAnalyticsEvent('login_completed', { method: 'passkey', mfaUsed: true });
  }
  redirect(applied.next);
}
