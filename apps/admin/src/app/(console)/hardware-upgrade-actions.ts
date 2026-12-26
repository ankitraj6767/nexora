'use server';

import { api, ApiError, refreshHardwareSession } from '@/lib/api';
import { sameStaffStepUpScope, type StaffStepUpScope } from '@/lib/staff-step-up-scope';
import { checkedStaffAssertionOptions, type StaffAssertionOptions } from '@/lib/staff-webauthn';
import { staffStepUpProof, matchesStaffStepUpChallenge } from '@/lib/staff-step-up-receipt';
import type { ActionResult } from '@/lib/action-result';
import type { MfaStatus, ProfileView } from '@/lib/types';

const EXACT = { expectedStatus: 200, noRetry: true } as const;
const STALE: ActionResult = {
  actionUnconfirmed: true,
  error: 'The current staff session could not be confirmed. Reload the console or sign out.',
};
const UNCERTAIN: ActionResult = {
  actionUnconfirmed: true,
  error:
    'The hardware factor could not be confirmed. Reload the console or sign out before trying again.',
};

/** The pre-existing /auth/mfa and WebAuthn step-up carve-outs authenticate the session while
 * the ordinary console profile route intentionally refuses MFA_REQUIRED. Never bypass that gate. */
async function verifyEnrolledPasskey(scope: StaffStepUpScope | null): Promise<ActionResult> {
  try {
    if (!(await sameStaffStepUpScope(scope))) return STALE;
    const status = await api<MfaStatus>('/api/v1/auth/mfa', EXACT);
    if (!(await sameStaffStepUpScope(scope))) return STALE;
    if (
      status?.webauthnAvailable !== true ||
      !Number.isSafeInteger(status.webauthnCredentials) ||
      status.webauthnCredentials < 1
    ) {
      return {
        error:
          'No enrolled passkey is available in this deployment. Enrol one or sign in with a registered passkey.',
      };
    }
    return { success: 'Current enrolled passkey confirmed.' };
  } catch {
    return STALE;
  }
}
function refusal(error: unknown): ActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 429].includes(error.status)
  ) {
    if (error.status === 401 && error.code !== 'PASSKEY_NOT_ACCEPTED') return STALE;
    return { error: error.message };
  }
  return UNCERTAIN;
}
export async function beginHardwareUpgrade(
  scope: StaffStepUpScope | null,
): Promise<ActionResult & { options?: StaffAssertionOptions }> {
  const verified = await verifyEnrolledPasskey(scope);
  if (!verified.success) return verified;
  try {
    const raw = await api<unknown>('/api/v1/auth/webauthn/step-up/options', {
      ...EXACT,
      method: 'POST',
    });
    const options = checkedStaffAssertionOptions(raw);
    if (!options || !(await sameStaffStepUpScope(scope))) return UNCERTAIN;
    return { success: 'Passkey options confirmed.', options };
  } catch (error) {
    return refusal(error);
  }
}
export async function finishHardwareUpgrade(
  scope: StaffStepUpScope | null,
  challenge: string,
  assertion: string,
): Promise<ActionResult> {
  if (!matchesStaffStepUpChallenge(assertion, challenge))
    return { error: 'The passkey response did not match the pending check. Try again.' };
  const verified = await verifyEnrolledPasskey(scope);
  if (!verified.success) return verified;
  const start = Date.now();
  try {
    const receipt = await api<unknown>('/api/v1/auth/webauthn/step-up', {
      ...EXACT,
      method: 'POST',
      body: { response: assertion },
    });
    if (!staffStepUpProof(receipt, start, Date.now()) || !(await sameStaffStepUpScope(scope)))
      return UNCERTAIN;
  } catch (error) {
    return refusal(error);
  }
  // The existing signed JWT carries the old AMR even after the session row records WebAuthn.
  // Rotate that same session once; no factor is repeated, and only the ordinary gate decides access.
  try {
    if (!scope || !(await refreshHardwareSession(scope)))
      return {
        actionUnconfirmed: true,
        error:
          'The factor was confirmed, but the current session refresh could not be confirmed. Reload the console or sign out.',
      };
    const me = await api<ProfileView>('/api/v1/users/me', EXACT);
    if (me?.userId !== scope?.userId || !(await sameStaffStepUpScope(scope))) return STALE;
    return { success: 'Hardware factor confirmed for this staff session.' };
  } catch {
    return {
      actionUnconfirmed: true,
      error:
        'The factor was confirmed, but console access is not yet confirmed. Reload the console or sign out.',
    };
  }
}
