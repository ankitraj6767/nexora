'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';

/**
 * Re-asserts an authenticator or recovery code, opening the server's step-up window.
 *
 * <h2>Code only, no passkey ceremony</h2>
 * The console signs staff in with a password and a TOTP code; it has no WebAuthn client. That is not a
 * gap this action can paper over: the roles that *require* a passkey (`TRUST_SAFETY_ADMIN`, `ADMIN`,
 * `SUPER_ADMIN`) are refused on every route by a TOTP-backed session, so they never reach a step-up
 * prompt here — they see the factor-required screen instead. Every role that can reach this prompt can
 * satisfy it with a code.
 *
 * <h2>Nothing here decides locally whether a step-up is needed</h2>
 * The server's 15-minute window is the only truth. The console asks for a code when an action comes back
 * `STEP_UP_REQUIRED` and never before, because a client-side guess is wrong the moment it lapses.
 */
export async function stepUpWithCode(code: string): Promise<ActionResult> {
  // Whitespace is stripped because authenticator apps display "123 456" and people type what they see.
  const cleaned = typeof code === 'string' ? code.replace(/\s/g, '') : '';
  if (cleaned.length < 6) {
    return { error: 'Enter the code from your authenticator app, or a recovery code.' };
  }
  try {
    const receipt = await api<{ steppedUpAt?: unknown; validForSeconds?: unknown }>(
      '/api/v1/auth/step-up',
      { method: 'POST', expectedStatus: 200, body: { code: cleaned } },
    );
    if (
      typeof receipt?.steppedUpAt !== 'string' ||
      !Number.isFinite(Date.parse(receipt.steppedUpAt)) ||
      typeof receipt.validForSeconds !== 'number' ||
      !Number.isSafeInteger(receipt.validForSeconds) ||
      receipt.validForSeconds <= 0
    )
      return {
        actionUnconfirmed: true,
        error: 'The factor response could not be confirmed. No action was retried.',
      };
    return { success: 'Confirmed.' };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![408, 429].includes(error.status)
    )
      return describeFailure(error, undefined, 'That code could not be checked.');
    return {
      actionUnconfirmed: true,
      error: 'The factor could not be confirmed. No action was retried.',
    };
  }
}
