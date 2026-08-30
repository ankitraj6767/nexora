'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString } from '@/lib/form';
import type { AccountState } from '@/lib/types';

export interface AccountActionState {
  error?: string;
  success?: string;
  /** Set when the server wants a recent second factor. The action is retried after stepping up. */
  needsStepUp?: boolean;
  /** Set when the caller's role requires a hardware factor its session does not carry. */
  needsPasskey?: boolean;
}

function describe(error: unknown, fallback: string): AccountActionState {
  if (error instanceof ApiError) {
    if (error.needsStrongerFactor) {
      return {
        needsPasskey: true,
        error:
          'Your role requires a security key or passkey for this. Enrol one and sign in again — an authenticator code is not enough.',
      };
    }
    if (error.needsStepUp) {
      return {
        needsStepUp: true,
        error: 'Confirm your identity again before making this change.',
      };
    }
    return { error: error.message };
  }
  return { error: fallback };
}

/**
 * Changes an account's state.
 *
 * <h2>The justification is the same string in two places, and that is intentional</h2>
 * It goes in the `X-Nexora-Justification` header, which the interceptor checks before the handler runs,
 * and in the body's `reason`, which is what the audit row records and what the subject's appeal is
 * answered against. Sending different values would leave the audit trail and the access log telling
 * different stories about the same action.
 */
export async function changeAccountState(
  _previous: AccountActionState,
  formData: FormData,
): Promise<AccountActionState> {
  // formString rather than String(formData.get(...)): FormData.get is `string | File | null`, so the old
  // form could record "[object Object]" as the justification for a suspension. See lib/form.ts.
  const userId = formString(formData, 'userId');
  const state = formString(formData, 'state') as AccountState;
  const reason = formString(formData, 'reason');

  if (!userId || !state) {
    return { error: 'Choose a state.' };
  }
  if (reason.length < 20) {
    // 20 because that is what the interceptor requires of the justification header. Checked here so the
    // reviewer is told before the request, rather than getting a 400 that does not say which field.
    return {
      error:
        'Write at least 20 characters explaining why. This is recorded and the account may appeal it.',
    };
  }

  try {
    await api<unknown>(`/api/v1/admin/users/${encodeURIComponent(userId)}/state`, {
      method: 'POST',
      body: { state, reason },
      justification: reason,
    });
  } catch (error) {
    return describe(error, 'We could not reach the API. Try again.');
  }

  revalidatePath(`/users/${userId}`);
  return {
    success:
      state === 'BANNED' || state === 'SUSPENDED'
        ? `Account moved to ${state}. Every session was ended.`
        : `Account moved to ${state}.`,
  };
}

/** Ends every session on the account. The account-takeover response. */
export async function endAllSessions(
  _previous: AccountActionState,
  formData: FormData,
): Promise<AccountActionState> {
  const userId = formString(formData, 'userId');
  const reason = formString(formData, 'reason');

  if (!userId) {
    return { error: 'Missing account.' };
  }
  if (reason.length < 20) {
    return {
      error: 'Write at least 20 characters explaining why. This is recorded against your account.',
    };
  }

  let result: { sessionsEnded?: number };
  try {
    result = await api<{ sessionsEnded?: number }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/sessions`,
      { method: 'DELETE', justification: reason },
    );
  } catch (error) {
    return describe(error, 'We could not reach the API. Try again.');
  }

  revalidatePath(`/users/${userId}`);
  const ended = result?.sessionsEnded ?? 0;
  return {
    // Zero is worth saying rather than hiding. "There were none" and "it did not work" look identical
    // otherwise, and during a takeover report that difference matters.
    success:
      ended === 0
        ? 'There were no live sessions to end.'
        : `${ended} session(s) ended. The account has to sign in again.`,
  };
}

/** Ends one session. */
export async function endSession(userId: string, sessionId: string): Promise<AccountActionState> {
  try {
    await api<unknown>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}?reason=ADMIN_REVOKE`,
      { method: 'DELETE' },
    );
  } catch (error) {
    return describe(error, 'We could not reach the API. Try again.');
  }
  revalidatePath(`/users/${userId}`);
  return { success: 'Session ended.' };
}
