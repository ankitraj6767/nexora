'use server';

import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import type { ActionResult } from '../../actions';
import { emailUuid, matchesEmailOwner, readEmailCompletion } from './email-receipts';
import {
  readPhoneRequest,
  readPhoneState,
  validExpectedPhone,
  validPhoneChangeId,
  validPhoneInput,
  type ExpectedPhone,
} from './phone-receipts';

export type PhoneRequestResult = ActionResult & { changeId?: string | null; notice?: string };
export type PhoneConfirmResult = ActionResult & {
  otherSessionsEnded?: number;
  maskedNumber?: string;
};

const path = '/api/v1/auth/contact/phone';
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
const stale = { ok: false, code: 'PHONE_OWNER_STALE' } as const;
const invalid = { ok: false, code: 'PHONE_INVALID_INPUT' } as const;

function validContext(
  userId: string,
  expected: ExpectedPhone,
  password: string | undefined,
): boolean {
  return (
    typeof userId === 'string' &&
    emailUuid.test(userId) &&
    validExpectedPhone(expected) &&
    (expected.confirmWith === 'password'
      ? typeof password === 'string' && password.length > 0 && password.length <= 256
      : password === undefined)
  );
}

function refused(error: unknown, uncertain: string): ActionResult {
  if (error instanceof ApiError) {
    if (error.status === 403 && error.code === 'STEP_UP_REQUIRED')
      return { ok: false, code: 'STEP_UP_REQUIRED', error: error.message };
    if (error.status === 401) return stale;
    if (
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'STEP_UP_REQUIRED'
    ) {
      return {
        ok: false,
        code: error.code,
        error:
          error.fieldMessage('currentPassword') ?? error.fieldMessage('phone') ?? error.message,
      };
    }
  }
  return { ok: false, code: uncertain };
}

async function currentMatches(userId: string, expected: ExpectedPhone): Promise<ActionResult> {
  try {
    if (
      !matchesEmailOwner(
        await api<unknown>('/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 }),
        userId,
      )
    )
      return stale;
    const state = readPhoneState(await api<unknown>(path, { ...exact, boundedJsonBytes: 4096 }));
    return state?.number === expected.number && state.confirmWith === expected.confirmWith
      ? { ok: true }
      : stale;
  } catch (error) {
    return error instanceof ApiError && (error.status === 401 || error.status === 403)
      ? stale
      : { ok: false, code: 'PHONE_READ_UNAVAILABLE' };
  }
}

export async function requestPhone(
  userId: string,
  expected: ExpectedPhone,
  phone: string,
  password: string | undefined,
): Promise<PhoneRequestResult> {
  if (!validContext(userId, expected, password) || !validPhoneInput(phone)) return invalid;
  const owner = await currentMatches(userId, expected);
  if (!owner.ok) return owner;
  try {
    const receipt = readPhoneRequest(
      await api<unknown>(path, {
        ...exact,
        method: 'POST',
        body: { phone, currentPassword: password },
      }),
      expected.number !== null,
    );
    return receipt ? { ok: true, ...receipt } : { ok: false, code: 'PHONE_REQUEST_UNCONFIRMED' };
  } catch (error) {
    return refused(error, 'PHONE_REQUEST_UNCONFIRMED');
  }
}

export async function confirmPhone(
  userId: string,
  expected: ExpectedPhone,
  changeId: string | null,
  phone: string,
  code: string,
  password: string | undefined,
): Promise<PhoneConfirmResult> {
  if (
    !validContext(userId, expected, password) ||
    !validPhoneInput(phone) ||
    !validPhoneChangeId(changeId, expected.number !== null) ||
    typeof code !== 'string' ||
    !/^\d{6}$/.test(code)
  )
    return invalid;
  const owner = await currentMatches(userId, expected);
  if (!owner.ok) return owner;
  let receipt: ReturnType<typeof readEmailCompletion>;
  try {
    receipt = readEmailCompletion(
      await api<unknown>(path + '/confirm', {
        ...exact,
        method: 'POST',
        body: { changeId: changeId ?? undefined, phone, code, currentPassword: password },
      }),
    );
  } catch (error) {
    return refused(error, 'PHONE_CONFIRM_UNCONFIRMED');
  }
  if (!receipt) return { ok: false, code: 'PHONE_CONFIRM_UNCONFIRMED' };

  // A completed mutation is not undone by a failed readback. Only the authenticated server's
  // own masked value may bridge stale UI; never derive a mask from the submitted number.
  const state = await api<unknown>(path, {
    ...exact,
    boundedJsonBytes: 4096,
    signal: AbortSignal.timeout(2000),
  })
    .then(readPhoneState)
    .catch(() => null);
  revalidatePath('/settings/security');
  revalidatePath('/settings/account');
  return { ok: true, ...receipt, ...(state?.number ? { maskedNumber: state.number } : {}) };
}

export async function removePhone(
  userId: string,
  expected: ExpectedPhone,
  password: string | undefined,
): Promise<ActionResult> {
  if (!validContext(userId, expected, password) || expected.number === null) return invalid;
  const owner = await currentMatches(userId, expected);
  if (!owner.ok) return owner;
  try {
    await api<void>(path + '/remove', {
      ...exact,
      expectedStatus: 204,
      method: 'POST',
      body: { currentPassword: password },
    });
    revalidatePath('/settings/security');
    revalidatePath('/settings/account');
    return { ok: true };
  } catch (error) {
    return refused(error, 'PHONE_REMOVE_UNCONFIRMED');
  }
}
