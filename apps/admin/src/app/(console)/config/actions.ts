'use server';

import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { RuntimeSetting } from '@/lib/types';

/** Catalogue keys: lower-case, dotted, hyphenated (`limits.post-body-max-chars`). At most 120 characters. */
const CONFIG_KEY = /^[a-z0-9][a-z0-9.-]{0,119}$/;

/**
 * Sets or clears one runtime override.
 *
 * <h2>What the server enforces</h2>
 * `PUT /admin/config` needs `config:write` (plus `config:ratelimit:write` for `ratelimit.*` keys), a fresh
 * second factor, and `X-Nexora-Justification`. A value outside the setting's hard bounds is
 * `400 VALIDATION_FAILED` with field `value` and code `OUT_OF_BOUNDS`, whose message states the bounds; a
 * stale `expectedVersion` is `409`. Both come back through `describeFailure` — the bounds message keyed to
 * `value` so the editor shows it under the input.
 *
 * <h2>Always conditional</h2>
 * The console always sends the `version` it rendered as `expectedVersion`. Two operators editing the same
 * limit during an incident is exactly when an unconditional write silently undoes somebody's fix.
 *
 * @param value the new value in the setting's format, or null to revert to the default
 */
export async function writeSetting(
  key: string,
  value: string | null,
  expectedVersion: number,
  justification: string,
): Promise<ActionResult & { setting?: RuntimeSetting }> {
  if (!CONFIG_KEY.test(key)) {
    return { error: 'That is not a configuration key.' };
  }
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    return { error: 'Reload the page and try again.' };
  }
  if (value !== null && (value.trim() === '' || value.trim().length > 64)) {
    return {
      error: 'Enter a value, or revert to the default.',
      fieldErrors: { value: 'Enter a value of at most 64 characters.' },
    };
  }
  const trimmed = justification.trim();
  if (trimmed.length < JUSTIFICATION_MIN || trimmed.length > REASON_MAX) {
    return {
      error: `Write ${JUSTIFICATION_MIN} to ${REASON_MAX} characters saying why. It is recorded with the change.`,
    };
  }
  let setting: RuntimeSetting;
  try {
    setting = await api<RuntimeSetting>('/api/v1/admin/config', {
      method: 'PUT',
      body: { key, value: value === null ? null : value.trim(), expectedVersion },
      justification: trimmed,
    });
  } catch (error) {
    return describeFailure(
      error,
      key.startsWith('ratelimit.') ? 'config:write and config:ratelimit:write' : 'config:write',
    );
  }
  revalidatePath('/config');
  revalidatePath(`/config/${encodeURIComponent(key)}`);
  return {
    setting,
    success:
      setting.override === undefined
        ? `${key} is back to its default (${setting.effectiveValue}).`
        : `${key} is now ${setting.effectiveValue}. Clients read it from /meta/config.`,
  };
}
