import type { MonetizationReadiness, ReadinessCheck, ReadinessKey } from '@/lib/types';

const KEYS: readonly ReadinessKey[] = [
  'PROFESSIONAL_ACCOUNT',
  'ACCOUNT_AGE',
  'FOLLOWERS',
  'VERIFIED_EMAIL',
  'VERIFIED_PHONE',
  'SECOND_FACTOR',
  'GOOD_STANDING',
  'COMMUNITY_GUIDELINES',
];
const REQUIRED = new Set<ReadinessKey>([
  'PROFESSIONAL_ACCOUNT',
  'ACCOUNT_AGE',
  'FOLLOWERS',
  'VERIFIED_EMAIL',
  'GOOD_STANDING',
]);
function object(input: unknown): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null;
}
function count(input: unknown): input is number {
  return typeof input === 'number' && Number.isSafeInteger(input) && input >= 0;
}
function checked(raw: unknown, key: ReadinessKey): ReadinessCheck | null {
  const r = object(raw);
  if (r?.key !== key || typeof r.required !== 'boolean') return null;
  if (REQUIRED.has(key) && !r.required) return null;
  if (key === 'COMMUNITY_GUIDELINES') {
    if (r.required || r.status !== 'NOT_TRACKED' || r.current != null || r.threshold != null)
      return null;
    return { key, status: 'NOT_TRACKED', required: false };
  }
  if (r.status !== 'MET' && r.status !== 'NOT_MET') return null;
  if (key === 'ACCOUNT_AGE' || key === 'FOLLOWERS') {
    if (!count(r.threshold)) return null;
    if (key === 'ACCOUNT_AGE' && r.current == null) {
      if (r.status !== 'NOT_MET') return null;
      return { key, status: r.status, required: r.required, threshold: r.threshold };
    }
    if (!count(r.current) || (r.status === 'MET') !== r.current >= r.threshold) return null;
    return {
      key,
      status: r.status,
      required: r.required,
      current: r.current,
      threshold: r.threshold,
    };
  }
  if (r.current != null || r.threshold != null) return null;
  return { key, status: r.status, required: r.required };
}
export function checkedReadiness(raw: unknown): MonetizationReadiness | null {
  const r = object(raw);
  if (
    r?.available !== false ||
    typeof r.ready !== 'boolean' ||
    typeof r.evaluatedAt !== 'string' ||
    !Number.isFinite(Date.parse(r.evaluatedAt)) ||
    !Array.isArray(r.checks) ||
    r.checks.length !== KEYS.length
  )
    return null;
  const checks: ReadinessCheck[] = [];
  for (const [i, key] of KEYS.entries()) {
    const check = checked((r.checks as unknown[])[i], key);
    if (!check) return null;
    checks.push(check);
  }
  if (r.ready !== checks.filter((c) => c.required).every((c) => c.status === 'MET')) return null;
  return { available: false, ready: r.ready, checks, evaluatedAt: r.evaluatedAt };
}
