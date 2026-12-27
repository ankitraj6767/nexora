import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { RuntimeSetting } from '@/lib/types';
import { equivalent, settingView } from './config-receipt';

export function checkedSettings(raw: unknown): RuntimeSetting[] | null {
  // The native catalogue is a finite code-defined list; it is not a paged count.
  if (!Array.isArray(raw) || raw.length > 1000) return null;
  const settings: RuntimeSetting[] = [],
    seen = new Set<string>();
  for (const value of raw as unknown[]) {
    const s = settingView(value);
    if (
      !s ||
      seen.has(s.key) ||
      s.version > 2147483647 ||
      !s.description.trim() ||
      s.description.length > 4000 ||
      [s.defaultValue, s.min, s.max, s.effectiveValue].some(
        (v) => v.length > 120 || !equivalent(s.type, v, v),
      ) ||
      (s.override != null && s.override.length > 120) ||
      (s.effectiveValue !== s.defaultValue && s.effectiveValue !== s.override) ||
      (s.version === 0 && (s.override != null || s.updatedAt != null || s.updatedBy != null)) ||
      (s.version > 0 && s.updatedAt == null)
    )
      return null;
    seen.add(s.key);
    // Keep historical overrides that no longer apply. Do not infer effective value from stored override.
    settings.push({
      key: s.key,
      type: s.type,
      description: s.description,
      min: s.min,
      max: s.max,
      defaultValue: s.defaultValue,
      effectiveValue: s.effectiveValue,
      rateLimit: s.rateLimit,
      version: s.version,
      ...(s.override == null ? {} : { override: s.override }),
      ...(s.updatedAt == null ? {} : { updatedAt: s.updatedAt }),
      ...(s.updatedBy == null ? {} : { updatedBy: s.updatedBy }),
    });
  }
  return settings;
}
export async function readSettings(): Promise<Read<RuntimeSetting[]>> {
  try {
    const data = checkedSettings(
      await api<unknown>('/api/v1/admin/config', { expectedStatus: 200, cache: 'no-store' }),
    );
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed setting catalogue. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The setting catalogue is unavailable. Try again.' };
  }
}
