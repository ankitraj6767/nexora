'use server';

import { api, ApiError } from '@/lib/api';
import type { ActionResult } from '../../actions';
import type { AssertionOptionsJSON } from '@/lib/webauthn-client';
import { emailUuid, matchesEmailOwner } from './email-receipts';
import { bindingShape } from './passkey-receipts';
import { currentPasskeyBinding } from './passkey-session';
import {
  matchesStepUpChallenge,
  readStepUpOptions,
  readStepUpProof,
  type StepUpProof,
} from './step-up-receipts';

export type StepUpProofResult = ActionResult & { proof?: StepUpProof };
export type StepUpOptionsResult = ActionResult & { options?: AssertionOptionsJSON };
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
const stale = { ok: false, code: 'STEP_UP_OWNER_STALE' } as const;
const uncertain = { ok: false, code: 'STEP_UP_PROOF_UNCONFIRMED' } as const;
const invalid = { ok: false, code: 'STEP_UP_INVALID_INPUT' } as const;

export async function verifyCurrentStepUpScope(
  userId: string,
  binding: string,
): Promise<ActionResult> {
  if (
    typeof userId !== 'string' ||
    !emailUuid.test(userId) ||
    typeof binding !== 'string' ||
    !bindingShape.test(binding)
  )
    return stale;
  try {
    if ((await currentPasskeyBinding(userId)) !== binding) return stale;
    const profile = await api<unknown>('/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 });
    return matchesEmailOwner(profile, userId) ? { ok: true } : stale;
  } catch (error) {
    return error instanceof ApiError && (error.status === 401 || error.status === 403)
      ? stale
      : { ok: false, code: 'STEP_UP_READ_UNAVAILABLE' };
  }
}

function denied(error: unknown, ambiguous: ActionResult = uncertain): ActionResult {
  if (error instanceof ApiError) {
    // These are explicit factor refusals, not evidence that the owner session changed.
    if (
      error.status === 401 &&
      ['OTP_INVALID', 'OTP_EXPIRED', 'PASSKEY_NOT_ACCEPTED'].includes(error.code)
    )
      return { ok: false, code: error.code, error: error.message };
    if (error.status === 401) return stale;
    if (error.status >= 400 && error.status < 500 && error.status !== 408)
      return { ok: false, code: error.code, error: error.message };
  }
  return ambiguous;
}

async function confirm(
  path: string,
  body: unknown,
  userId: string,
  binding: string,
): Promise<StepUpProofResult> {
  const scope = await verifyCurrentStepUpScope(userId, binding);
  if (!scope.ok) return scope;
  const start = Date.now();
  try {
    const result = await api<unknown>(path, { ...exact, method: 'POST', body });
    const proof = readStepUpProof(result, start, Date.now());
    return proof ? { ok: true, proof } : uncertain;
  } catch (error) {
    return denied(error);
  }
}

export async function stepUpWithCode(
  userId: string,
  binding: string,
  code: string,
): Promise<StepUpProofResult> {
  if (typeof code !== 'string') return invalid;
  const cleaned = code.replace(/\s/g, '');
  if (cleaned.length < 6 || cleaned.length > 20) return invalid;
  return confirm('/api/v1/auth/step-up', { code: cleaned }, userId, binding);
}

export async function beginPasskeyStepUp(
  userId: string,
  binding: string,
): Promise<StepUpOptionsResult> {
  const scope = await verifyCurrentStepUpScope(userId, binding);
  if (!scope.ok) return scope;
  const unconfirmed = { ok: false, code: 'STEP_UP_OPTIONS_UNCONFIRMED' } as const;
  try {
    const options = readStepUpOptions(
      await api<unknown>('/api/v1/auth/webauthn/step-up/options', {
        ...exact,
        method: 'POST',
        boundedJsonBytes: 65536,
      }),
    );
    return options ? { ok: true, options } : unconfirmed;
  } catch (error) {
    return denied(error, unconfirmed);
  }
}

export async function finishPasskeyStepUp(
  userId: string,
  binding: string,
  challenge: string,
  response: string,
): Promise<StepUpProofResult> {
  if (!matchesStepUpChallenge(response, challenge)) return invalid;
  return confirm('/api/v1/auth/webauthn/step-up', { response }, userId, binding);
}
