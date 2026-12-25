import type { RuntimeSetting } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const CONFIG_KEY = /^[a-z0-9][a-z0-9.-]{0,119}$/;
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
/** Compare server canonical values without floating-point rounding. Do not use this to authorize or
 * bound-check the write: the backend's definition is the sole authority for that. */
function numericValue(type: RuntimeSetting['type'], value: string): bigint | null {
  try {
    if (type === 'INTEGER') return /^[+-]?\d+$/.test(value) ? BigInt(value) : null;
    // Java Duration supports day/time ISO-8601 components, explicit signs and up to nanosecond precision.
    const parts =
      /^([+-])?P(?:([+-]?\d+)D)?(?:T(?:([+-]?\d+)H)?(?:([+-]?\d+)M)?(?:([+-]?\d+)(?:[.,](\d{0,9}))?S)?)?$/i.exec(
        value,
      );
    if (!parts || parts.slice(2, 6).every((part) => part === undefined) || /T$/i.test(value))
      return null;
    const seconds =
      BigInt(parts[2] ?? 0) * 86400n +
      BigInt(parts[3] ?? 0) * 3600n +
      BigInt(parts[4] ?? 0) * 60n +
      BigInt(parts[5] ?? 0);
    const fraction = BigInt((parts[6] ?? '').padEnd(9, '0'));
    const nanos = seconds * 1000000000n + (parts[5]?.startsWith('-') ? -fraction : fraction);
    return parts[1] === '-' ? -nanos : nanos;
  } catch {
    return null;
  }
}
export function equivalent(type: RuntimeSetting['type'], a: string, b: string): boolean {
  const av = numericValue(type, a);
  return av !== null && av === numericValue(type, b);
}
export function settingView(raw: unknown): RuntimeSetting | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as RuntimeSetting;
  if (
    typeof s.key !== 'string' ||
    !CONFIG_KEY.test(s.key) ||
    !['INTEGER', 'DURATION'].includes(s.type) ||
    typeof s.description !== 'string' ||
    typeof s.defaultValue !== 'string' ||
    typeof s.min !== 'string' ||
    typeof s.max !== 'string' ||
    typeof s.effectiveValue !== 'string' ||
    typeof s.rateLimit !== 'boolean' ||
    !Number.isSafeInteger(s.version) ||
    s.version < 0 ||
    (s.override != null && typeof s.override !== 'string') ||
    (s.updatedAt != null && !instant(s.updatedAt)) ||
    (s.updatedBy != null && !isUuid(s.updatedBy))
  )
    return null;
  // A stored historical override can be outside today's bounds and not in effect.
  // Keep its displayed value; do not require it to be the effective value for preflight.
  return s;
}
function sameDefinition(a: RuntimeSetting, b: RuntimeSetting): boolean {
  return (
    a.key === b.key &&
    a.type === b.type &&
    a.description === b.description &&
    a.min === b.min &&
    a.max === b.max &&
    a.defaultValue === b.defaultValue &&
    a.rateLimit === b.rateLimit
  );
}
function sameValue(a: RuntimeSetting, b: RuntimeSetting): boolean {
  return (
    a.version === b.version &&
    a.effectiveValue === b.effectiveValue &&
    (a.override ?? null) === (b.override ?? null)
  );
}
export function currentSetting(raw: unknown, before: RuntimeSetting): RuntimeSetting | null {
  const s = settingView(raw);
  return s && sameDefinition(s, before) && s.version >= before.version ? s : null;
}
export function exactPreflight(raw: unknown, before: RuntimeSetting): RuntimeSetting | null {
  const s = currentSetting(raw, before);
  return s && sameValue(s, before) ? s : null;
}
export function exactWrite(
  raw: unknown,
  before: RuntimeSetting,
  requested: string | null,
  actor: string,
): { setting: RuntimeSetting; changed: boolean } | null {
  const s = currentSetting(raw, before);
  if (!s) return null;
  const requestedValue =
    requested === null
      ? s.override == null && s.effectiveValue === s.defaultValue
      : typeof s.override === 'string' &&
        equivalent(s.type, s.override, requested) &&
        s.effectiveValue === s.override;
  if (!requestedValue) return null;
  if (s.version === before.version) {
    // A canonical no-op returns the existing value/version and must not be claimed as a new change.
    return sameValue(s, before) ? { setting: s, changed: false } : null;
  }
  return s.version === before.version + 1 && s.updatedBy === actor && instant(s.updatedAt)
    ? { setting: s, changed: true }
    : null;
}
