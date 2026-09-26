'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { clearSession } from '@/lib/session';
import type { ActionResult } from '../../actions';
import type { AssertionOptionsJSON, RegistrationOptionsJSON } from '@/lib/webauthn-client';

/**
 * Security settings, as Server Actions: password, second factors, passkeys, email, sessions.
 *
 * <h2>Step-up</h2>
 * Removing a factor, regenerating recovery codes, removing a passkey and changing the email address are
 * step-up protected on the server (15 minutes). Those actions return `code: 'STEP_UP_REQUIRED'` untouched,
 * and the client component asks for a factor with {@link stepUpWithCode} or the passkey pair, then retries.
 * Nothing here decides locally whether a step-up is needed — the server's window is the only truth, and a
 * client-side guess would be wrong the moment it lapsed.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

const PATH = '/settings/security';

// ------------------------------------------------------------------ password

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<ActionResult & { otherSessionsEnded?: number }> {
  if (!currentPassword || !newPassword) {
    return { ok: false, error: 'Enter your current password and a new one.' };
  }
  try {
    const result = await api<{ otherSessionsEnded: number }>('/api/v1/auth/password/change', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
    revalidatePath(PATH);
    return { ok: true, otherSessionsEnded: result.otherSessionsEnded };
  } catch (error) {
    return failure(error, 'We could not change your password.');
  }
}

// ------------------------------------------------------------------ step-up

/** Re-asserts an authenticator or recovery code for this session. */
export async function stepUpWithCode(code: string): Promise<ActionResult> {
  const cleaned = code.replace(/\s/g, '');
  if (cleaned.length < 6) {
    return { ok: false, error: 'Enter the code from your authenticator app, or a recovery code.' };
  }
  try {
    await api<unknown>('/api/v1/auth/step-up', { method: 'POST', body: { code: cleaned } });
    return { ok: true };
  } catch (error) {
    return failure(error, 'That code could not be checked.');
  }
}

export async function beginPasskeyStepUp(): Promise<
  ActionResult & { options?: AssertionOptionsJSON }
> {
  try {
    const options = await api<AssertionOptionsJSON>('/api/v1/auth/webauthn/step-up/options', {
      method: 'POST',
    });
    return { ok: true, options };
  } catch (error) {
    return failure(error, 'We could not start the passkey check.');
  }
}

export async function finishPasskeyStepUp(response: string): Promise<ActionResult> {
  try {
    await api<unknown>('/api/v1/auth/webauthn/step-up', { method: 'POST', body: { response } });
    return { ok: true };
  } catch (error) {
    return failure(error, 'Your passkey could not be verified.');
  }
}

// ------------------------------------------------------------------ authenticator app

export interface TotpEnrolment {
  secret: string;
  provisioningUri: string;
  issuer: string;
}

/**
 * Starts enrolment. The seed is shown once, to this user, and is inert until confirmed — an abandoned
 * enrolment cannot lock anybody out.
 */
export async function beginTotp(): Promise<ActionResult & { enrolment?: TotpEnrolment }> {
  try {
    const enrolment = await api<TotpEnrolment>('/api/v1/auth/mfa/totp', { method: 'POST' });
    return { ok: true, enrolment };
  } catch (error) {
    return failure(error, 'We could not start setting up your authenticator app.');
  }
}

/** Confirms enrolment with the first code, and returns the recovery codes — shown once, never again. */
export async function confirmTotp(code: string): Promise<ActionResult & { codes?: string[] }> {
  const cleaned = code.replace(/\s/g, '');
  if (!/^\d{6,8}$/.test(cleaned)) {
    return { ok: false, error: 'Enter the six-digit code your authenticator app shows.' };
  }
  try {
    const result = await api<{ codes: string[] }>('/api/v1/auth/mfa/totp/confirm', {
      method: 'POST',
      body: { code: cleaned },
    });
    revalidatePath(PATH);
    return { ok: true, codes: result.codes };
  } catch (error) {
    return failure(error, 'That code did not match. Check the time on your phone and try again.');
  }
}

export async function removeTotp(): Promise<ActionResult> {
  try {
    await api<void>('/api/v1/auth/mfa/totp', { method: 'DELETE' });
    revalidatePath(PATH);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not turn off your authenticator app.');
  }
}

export async function regenerateRecoveryCodes(): Promise<ActionResult & { codes?: string[] }> {
  try {
    const result = await api<{ codes: string[] }>('/api/v1/auth/mfa/recovery-codes', {
      method: 'POST',
    });
    revalidatePath(PATH);
    return { ok: true, codes: result.codes };
  } catch (error) {
    return failure(error, 'We could not create new recovery codes.');
  }
}

// ------------------------------------------------------------------ passkeys

export async function beginPasskeyEnrolment(): Promise<
  ActionResult & { options?: RegistrationOptionsJSON }
> {
  try {
    const options = await api<RegistrationOptionsJSON>(
      '/api/v1/auth/webauthn/registration/options',
      { method: 'POST' },
    );
    return { ok: true, options };
  } catch (error) {
    return failure(error, 'We could not start adding a passkey.');
  }
}

export async function finishPasskeyEnrolment(
  response: string,
  label: string,
): Promise<ActionResult> {
  try {
    await api<unknown>('/api/v1/auth/webauthn/registration', {
      method: 'POST',
      body: { response, label: label.trim().slice(0, 120) || undefined },
    });
    revalidatePath(PATH);
    return { ok: true };
  } catch (error) {
    return failure(error, 'That passkey could not be saved.');
  }
}

export async function removePasskey(credentialId: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/auth/webauthn/credentials/${encodeURIComponent(credentialId)}`, {
      method: 'DELETE',
    });
    revalidatePath(PATH);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not remove that passkey.');
  }
}

// ------------------------------------------------------------------ email

/**
 * Starts an email change. The response is identical whether or not the address is available — that is the
 * server's anti-enumeration rule — so the caller shows the server's own `notice` and nothing else.
 */
export async function requestEmailChange(
  newEmail: string,
): Promise<ActionResult & { changeId?: string; notice?: string }> {
  const email = newEmail.trim();
  if (!email.includes('@')) {
    return { ok: false, error: 'Enter the new email address.' };
  }
  try {
    const result = await api<{ changeId: string; notice: string }>('/api/v1/auth/contact/email', {
      method: 'POST',
      body: { newEmail: email },
    });
    return { ok: true, changeId: result.changeId, notice: result.notice };
  } catch (error) {
    return failure(error, 'We could not start changing your email.');
  }
}

export async function confirmEmailChange(
  changeId: string,
  newEmail: string,
  code: string,
): Promise<ActionResult & { otherSessionsEnded?: number }> {
  try {
    const result = await api<{ otherSessionsEnded: number }>(
      `/api/v1/auth/contact/email/${encodeURIComponent(changeId)}/confirm`,
      { method: 'POST', body: { newEmail: newEmail.trim(), code: code.replace(/\s/g, '') } },
    );
    revalidatePath(PATH);
    return { ok: true, otherSessionsEnded: result.otherSessionsEnded };
  } catch (error) {
    return failure(error, 'That code did not work.');
  }
}

// ------------------------------------------------------------------ sessions

export async function revokeSession(sessionId: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
    revalidatePath(`${PATH}/sessions`);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not sign out that device.');
  }
}

export async function revokeOtherSessions(): Promise<ActionResult & { sessionsEnded?: number }> {
  try {
    const result = await api<{ sessionsEnded: number }>('/api/v1/auth/sessions/revoke-others', {
      method: 'POST',
    });
    revalidatePath(`${PATH}/sessions`);
    return { ok: true, sessionsEnded: result.sessionsEnded };
  } catch (error) {
    return failure(error, 'We could not sign out your other devices.');
  }
}

/** Signing out this browser from the sessions list is a sign-out, not a revocation of a row. */
export async function signOutHere(): Promise<void> {
  try {
    await api<void>('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // Cleared locally regardless, as in the header's sign-out.
  }
  await clearSession();
  redirect('/login');
}
