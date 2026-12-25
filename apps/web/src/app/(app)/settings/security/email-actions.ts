'use server';

import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import type { ActionResult } from '../../actions';
import {
  emailUuid,
  matchesEmailOwner,
  readEmailCompletion,
  readEmailRequest,
  validEmailInput,
} from './email-receipts';

export type EmailRequestResult = ActionResult & { changeId?: string; notice?: string };
export type EmailConfirmResult = ActionResult & { otherSessionsEnded?: number };

const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
const stale = { ok: false, code: 'EMAIL_OWNER_STALE' } as const;
const invalid = { ok: false, code: 'EMAIL_INVALID_INPUT' } as const;

function refused(error: unknown, uncertain: string): ActionResult {
  if (error instanceof ApiError) {
    // Only the server's explicit 403 step-up gate may be retried after a successful factor challenge.
    if (error.status === 403 && error.code === 'STEP_UP_REQUIRED') {
      return { ok: false, code: 'STEP_UP_REQUIRED', error: error.message };
    }
    if (error.status === 401) return stale;
    if (
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'STEP_UP_REQUIRED'
    ) {
      return { ok: false, error: error.message, code: error.code };
    }
  }
  return { ok: false, code: uncertain };
}

async function ownProfileMatches(userId: string): Promise<boolean> {
  return matchesEmailOwner(
    await api<unknown>('/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 }),
    userId,
  );
}

export async function requestEmailChange(
  userId: string,
  newEmail: string,
): Promise<EmailRequestResult> {
  if (typeof userId !== 'string' || !emailUuid.test(userId) || !validEmailInput(newEmail))
    return invalid;
  try {
    if (!(await ownProfileMatches(userId))) return stale;
  } catch (error) {
    return error instanceof ApiError && (error.status === 401 || error.status === 403)
      ? stale
      : { ok: false, code: 'EMAIL_READ_UNAVAILABLE' };
  }
  try {
    const receipt = readEmailRequest(
      await api<unknown>('/api/v1/auth/contact/email', {
        ...exact,
        method: 'POST',
        body: { newEmail },
      }),
    );
    return receipt ? { ok: true, ...receipt } : { ok: false, code: 'EMAIL_REQUEST_UNCONFIRMED' };
  } catch (error) {
    return refused(error, 'EMAIL_REQUEST_UNCONFIRMED');
  }
}

export async function confirmEmailChange(
  userId: string,
  changeId: string,
  newEmail: string,
  code: string,
): Promise<EmailConfirmResult> {
  if (
    typeof userId !== 'string' ||
    !emailUuid.test(userId) ||
    typeof changeId !== 'string' ||
    !emailUuid.test(changeId) ||
    !validEmailInput(newEmail) ||
    typeof code !== 'string' ||
    code.length < 4 ||
    code.length > 12 ||
    /\s/.test(code)
  )
    return invalid;
  try {
    if (!(await ownProfileMatches(userId))) return stale;
  } catch (error) {
    return error instanceof ApiError && (error.status === 401 || error.status === 403)
      ? stale
      : { ok: false, code: 'EMAIL_READ_UNAVAILABLE' };
  }
  try {
    const receipt = readEmailCompletion(
      await api<unknown>(`/api/v1/auth/contact/email/${encodeURIComponent(changeId)}/confirm`, {
        ...exact,
        method: 'POST',
        body: { newEmail, code },
      }),
    );
    if (!receipt) return { ok: false, code: 'EMAIL_CONFIRM_UNCONFIRMED' };
    revalidatePath('/settings/security');
    revalidatePath('/settings/account');
    return { ok: true, ...receipt };
  } catch (error) {
    return refused(error, 'EMAIL_CONFIRM_UNCONFIRMED');
  }
}
