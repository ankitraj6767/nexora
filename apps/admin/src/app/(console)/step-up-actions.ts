'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { sameStaffStepUpScope, type StaffStepUpScope } from '@/lib/staff-step-up-scope';
import { checkedStaffAssertionOptions, type StaffAssertionOptions } from '@/lib/staff-webauthn';
import type { MfaStatus, ProfileView } from '@/lib/types';
import { staffStepUpProof, matchesStaffStepUpChallenge } from '@/lib/staff-step-up-receipt';

const EXACT = { expectedStatus: 200, noRetry: true } as const;
const UNCERTAIN: ActionResult = {
  actionUnconfirmed: true,
  error: 'The factor could not be confirmed. No action was retried.',
};
const STALE: ActionResult = {
  actionUnconfirmed: true,
  error:
    'The staff session changed or could not be confirmed. Reload the console before continuing.',
};

/** A nonsecret view marker does not authorize anything; verify the actual current owner at the API. */
export async function verifyStaffStepUpScope(
  scope: StaffStepUpScope | null,
): Promise<ActionResult> {
  try {
    if (!(await sameStaffStepUpScope(scope))) return STALE;
    const me = await api<ProfileView>('/api/v1/users/me', EXACT);
    if (me?.userId !== scope?.userId || !(await sameStaffStepUpScope(scope))) return STALE;
    return { success: 'Current staff session confirmed.' };
  } catch {
    return STALE;
  }
}

export async function readStaffStepUpMethods(
  scope: StaffStepUpScope | null,
): Promise<ActionResult & { methods?: { code: boolean; passkey: boolean } }> {
  const verified = await verifyStaffStepUpScope(scope);
  if (!verified.success) return verified;
  try {
    const status = await api<MfaStatus>('/api/v1/auth/mfa', EXACT);
    if (
      typeof status?.totpEnrolled !== 'boolean' ||
      typeof status.webauthnAvailable !== 'boolean' ||
      typeof status.webauthnCredentials !== 'number' ||
      !Number.isSafeInteger(status.webauthnCredentials) ||
      status.webauthnCredentials < 0 ||
      typeof status.recoveryCodesRemaining !== 'number' ||
      !Number.isSafeInteger(status.recoveryCodesRemaining) ||
      status.recoveryCodesRemaining < 0 ||
      !(await sameStaffStepUpScope(scope))
    )
      return STALE;
    return {
      success: 'Available factors confirmed.',
      methods: {
        code: status.totpEnrolled || status.recoveryCodesRemaining > 0,
        passkey: status.webauthnAvailable && status.webauthnCredentials > 0,
      },
    };
  } catch {
    return {
      error: 'The enrolled factors could not be confirmed. Reload the console and try again.',
    };
  }
}

function failure(error: unknown): ActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 429].includes(error.status)
  ) {
    if (
      error.status === 401 &&
      !['OTP_INVALID', 'OTP_EXPIRED', 'PASSKEY_NOT_ACCEPTED'].includes(error.code)
    )
      return STALE;
    return describeFailure(error, undefined, 'That factor could not be checked.');
  }
  return UNCERTAIN;
}

async function confirm(
  scope: StaffStepUpScope | null,
  path: string,
  body: unknown,
): Promise<ActionResult> {
  const verified = await verifyStaffStepUpScope(scope);
  if (!verified.success) return verified;
  const start = Date.now();
  try {
    const receipt = await api<unknown>(path, { ...EXACT, method: 'POST', body });
    // No replay based on a generic success, an old receipt or a changed staff session.
    if (!staffStepUpProof(receipt, start, Date.now()) || !(await sameStaffStepUpScope(scope)))
      return UNCERTAIN;
    return { success: 'Confirmed.' };
  } catch (error) {
    return failure(error);
  }
}

/** The server's 15-minute window is the only authority, never a client timer or an inferred permission. */
export async function stepUpWithCode(
  code: string,
  scope: StaffStepUpScope | null,
): Promise<ActionResult> {
  const cleaned = typeof code === 'string' ? code.replace(/\s/g, '') : '';
  if (cleaned.length < 6 || cleaned.length > 24)
    return { error: 'Enter the code from your authenticator app, or a recovery code.' };
  return confirm(scope, '/api/v1/auth/step-up', { code: cleaned });
}

export async function beginStaffPasskeyStepUp(
  scope: StaffStepUpScope | null,
): Promise<ActionResult & { options?: StaffAssertionOptions }> {
  const available = await readStaffStepUpMethods(scope);
  if (!available.success) return available;
  if (!available.methods?.passkey)
    return { error: 'No registered passkey is available for this staff session.' };
  try {
    const raw = await api<unknown>('/api/v1/auth/webauthn/step-up/options', {
      ...EXACT,
      method: 'POST',
    });
    const options = checkedStaffAssertionOptions(raw);
    if (!options || !(await sameStaffStepUpScope(scope))) return UNCERTAIN;
    return { success: 'Passkey options confirmed.', options };
  } catch (error) {
    return failure(error);
  }
}

export async function finishStaffPasskeyStepUp(
  scope: StaffStepUpScope | null,
  challenge: string,
  assertion: string,
): Promise<ActionResult> {
  if (!matchesStaffStepUpChallenge(assertion, challenge))
    return { error: 'The passkey response did not match the pending check. Try the factor again.' };
  return confirm(scope, '/api/v1/auth/webauthn/step-up', { response: assertion });
}
