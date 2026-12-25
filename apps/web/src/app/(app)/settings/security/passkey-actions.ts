'use server';

import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import type { ActionResult } from '../../actions';
import type { RegistrationOptionsJSON } from '@/lib/webauthn-client';
import { emailUuid, matchesEmailOwner } from './email-receipts';
import {
  bindingShape,
  matchesRegistrationChallenge,
  ownRegistrationOptions,
  readPasskeyReceipt,
} from './passkey-receipts';
import { currentPasskeyBinding } from './passkey-session';

export type BeginPasskeyResult = ActionResult & { options?: RegistrationOptionsJSON };
export type FinishPasskeyResult = ActionResult & { credentialId?: string };
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
const stale = { ok: false, code: 'PASSKEY_OWNER_STALE' } as const;
const invalid = { ok: false, code: 'PASSKEY_INVALID_INPUT' } as const;

async function ownHandle(userId: string, binding: string): Promise<string | null> {
  if (
    !emailUuid.test(userId) ||
    !bindingShape.test(binding) ||
    (await currentPasskeyBinding(userId)) !== binding
  )
    return null;
  const profile = await api<unknown>('/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 });
  if (
    !matchesEmailOwner(profile, userId) ||
    !profile ||
    typeof profile !== 'object' ||
    !('handle' in profile) ||
    typeof profile.handle !== 'string' ||
    !/^[a-z0-9._]{3,24}$/.test(profile.handle)
  )
    return null;
  return profile.handle;
}

function denied(error: unknown, uncertain: string, stepUp: boolean): ActionResult {
  if (error instanceof ApiError) {
    if (error.status === 401) return stale;
    if (stepUp && error.status === 403 && error.code === 'STEP_UP_REQUIRED')
      return { ok: false, code: 'STEP_UP_REQUIRED', error: error.message };
    if (
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'STEP_UP_REQUIRED'
    )
      return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, code: uncertain };
}

async function checkedOwner(
  userId: string,
  binding: string,
): Promise<{ handle: string } | ActionResult> {
  if (typeof userId !== 'string' || typeof binding !== 'string') return invalid;
  try {
    const handle = await ownHandle(userId, binding);
    return handle ? { handle } : stale;
  } catch (error) {
    return error instanceof ApiError && (error.status === 401 || error.status === 403)
      ? stale
      : { ok: false, code: 'PASSKEY_READ_UNAVAILABLE' };
  }
}

export async function beginPasskeyEnrolment(
  userId: string,
  binding: string,
): Promise<BeginPasskeyResult> {
  const owner = await checkedOwner(userId, binding);
  if (!('handle' in owner)) return owner;
  try {
    const options = ownRegistrationOptions(
      await api<unknown>('/api/v1/auth/webauthn/registration/options', {
        ...exact,
        method: 'POST',
        boundedJsonBytes: 65536,
      }),
      userId,
      owner.handle,
    );
    return options ? { ok: true, options } : { ok: false, code: 'PASSKEY_BEGIN_UNCONFIRMED' };
  } catch (error) {
    return denied(error, 'PASSKEY_BEGIN_UNCONFIRMED', false);
  }
}

export async function finishPasskeyEnrolment(
  userId: string,
  binding: string,
  challenge: string,
  response: string,
  label: string,
): Promise<FinishPasskeyResult> {
  if (
    typeof label !== 'string' ||
    label.length > 120 ||
    !matchesRegistrationChallenge(response, challenge)
  )
    return invalid;
  const owner = await checkedOwner(userId, binding);
  if (!('handle' in owner)) return owner;
  const expectedLabel = label.trim() || null;
  try {
    const receipt = readPasskeyReceipt(
      await api<unknown>('/api/v1/auth/webauthn/registration', {
        ...exact,
        expectedStatus: 201,
        method: 'POST',
        body: { response, label: expectedLabel ?? undefined },
      }),
      expectedLabel,
    );
    if (!receipt) return { ok: false, code: 'PASSKEY_SAVE_UNCONFIRMED' };
    revalidatePath('/settings/security');
    return { ok: true, credentialId: receipt.id };
  } catch (error) {
    return denied(error, 'PASSKEY_SAVE_UNCONFIRMED', false);
  }
}

export async function removePasskey(
  userId: string,
  binding: string,
  credentialId: string,
): Promise<ActionResult> {
  if (typeof credentialId !== 'string' || !emailUuid.test(credentialId)) return invalid;
  const owner = await checkedOwner(userId, binding);
  if (!('handle' in owner)) return owner;
  try {
    await api<void>(`/api/v1/auth/webauthn/credentials/${encodeURIComponent(credentialId)}`, {
      ...exact,
      expectedStatus: 204,
      method: 'DELETE',
    });
    revalidatePath('/settings/security');
    return { ok: true };
  } catch (error) {
    return denied(error, 'PASSKEY_REMOVE_UNCONFIRMED', true);
  }
}
