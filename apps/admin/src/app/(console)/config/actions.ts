'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ProfileView, RuntimeSetting } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { currentSetting, exactPreflight, exactWrite, settingView } from './config-receipt';

export type ConfigActionResult = ActionResult & { setting?: RuntimeSetting; check?: true };
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
function unconfirmed(written: boolean): ConfigActionResult {
  return {
    check: true,
    error: written
      ? 'The change could not be confirmed. Read the current setting before making another change.'
      : 'The exact setting or actor could not be confirmed. No change was attempted. Read the current setting.',
  };
}
function refusal(error: unknown, permission: string, written: boolean): ConfigActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  )
    return describeFailure(error, permission);
  if (error instanceof ApiError && error.status === 409) {
    return { ...unconfirmed(written), code: 'CONFLICT' };
  }
  return unconfirmed(written);
}
/** Read-only recovery. A read is not evidence that an earlier ambiguous write succeeded. */
export async function reloadSetting(displayed: RuntimeSetting): Promise<ConfigActionResult> {
  const before = settingView(displayed);
  if (!before) return { error: 'That is not a valid setting.' };
  try {
    const setting = currentSetting(
      await api<unknown>(`/api/v1/admin/config/${encodeURIComponent(before.key)}`, READ),
      before,
    );
    return setting
      ? { setting }
      : { check: true, error: 'The current setting could not be confirmed. Try the read again.' };
  } catch (error) {
    return refusal(error, 'config:read', false);
  }
}

/** Exact conditional write. The backend enforces bounds, expectedVersion, justification, permissions and MFA. */
export async function writeSetting(
  displayed: RuntimeSetting,
  value: string | null,
  justification: string,
): Promise<ConfigActionResult> {
  const before = settingView(displayed);
  if (!before)
    return { error: 'That is not a valid configuration setting. Reload before changing it.' };
  if (
    value !== null &&
    (typeof value !== 'string' || value.trim() === '' || value.trim().length > 64)
  ) {
    return {
      error: 'Enter a value, or revert to the default.',
      fieldErrors: { value: 'Enter a value of at most 64 characters.' },
    };
  }
  if (typeof justification !== 'string') return { error: 'Write an audit justification.' };
  const trimmed = justification.trim();
  if (trimmed.length < JUSTIFICATION_MIN || trimmed.length > REASON_MAX) {
    return {
      error: `Write ${JUSTIFICATION_MIN} to ${REASON_MAX} characters saying why. It is recorded with the change.`,
    };
  }
  const permission = before.rateLimit ? 'config:write and config:ratelimit:write' : 'config:write';
  const requested = value === null ? null : value.trim();
  let actor: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', READ);
    if (!isUuid(me?.userId)) return unconfirmed(false);
    actor = me.userId;
    if (
      !exactPreflight(
        await api<unknown>(`/api/v1/admin/config/${encodeURIComponent(before.key)}`, READ),
        before,
      )
    )
      return { ...unconfirmed(false), code: 'CONFLICT' };
  } catch (error) {
    return refusal(error, permission, false);
  }
  try {
    const result = exactWrite(
      await api<unknown>('/api/v1/admin/config', {
        method: 'PUT',
        expectedStatus: 200,
        body: { key: before.key, value: requested, expectedVersion: before.version },
        justification: trimmed,
      }),
      before,
      requested,
      actor,
    );
    if (result) {
      const { setting, changed } = result;
      return {
        setting,
        success: !changed
          ? `${setting.key} already has that value. No configuration change was recorded.`
          : setting.override == null
            ? `${setting.key} is back to its default (${setting.effectiveValue}).`
            : `${setting.key} is now ${setting.effectiveValue}. Clients read it from /meta/config.`,
      };
    }
  } catch (error) {
    return refusal(error, permission, true);
  }
  return unconfirmed(true);
}
