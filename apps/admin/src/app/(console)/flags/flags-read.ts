import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { FlagView, FlagRules, StaleFlag } from '@/lib/types';
import { FLAG_KEY, flagView, rulesView } from './receipt';
import { ruleProblem } from './rules';

const LIMIT = 1000;
export function checkedFlags(raw: unknown): FlagView[] | null {
  if (!Array.isArray(raw) || raw.length > LIMIT) return null;
  const flags: FlagView[] = [],
    seen = new Set<string>();
  for (const value of raw as unknown[]) {
    const v = flagView(value);
    if (!v || seen.has(v.key)) return null;
    seen.add(v.key);
    flags.push(v);
  }
  return flags;
}
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
export function checkedStaleFlags(raw: unknown): StaleFlag[] | null {
  if (!Array.isArray(raw) || raw.length > LIMIT) return null;
  const flags: StaleFlag[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  for (const value of raw as unknown[]) {
    const v = object(value),
      at = instant(v?.fullyRolledOutAt);
    if (
      !v ||
      typeof v.key !== 'string' ||
      !FLAG_KEY.test(v.key) ||
      seen.has(v.key) ||
      !at ||
      typeof v.fullyRolledOutAt !== 'string' ||
      (prior !== null && at < prior) ||
      (v.description != null && (typeof v.description !== 'string' || v.description.length > 1000))
    )
      return null;
    prior = at;
    seen.add(v.key);
    flags.push({
      key: v.key,
      fullyRolledOutAt: v.fullyRolledOutAt,
      ...(v.description == null ? {} : { description: v.description }),
    });
  }
  return flags;
}
export function checkedFlagRules(raw: unknown, flag: FlagView): FlagRules | null {
  const verified = flagView(flag);
  if (!verified || verified.type === 'KILL_SWITCH') return null;
  const rules = rulesView(raw, verified);
  // List and rule reads are independent. A changed count is not a confirmed editor snapshot.
  return rules?.rules.length === verified.ruleCount &&
    rules.rules.every((rule) => ruleProblem(rule) === null)
    ? rules
    : null;
}
async function exact<T>(path: string, parse: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const data = parse(await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' }));
    return data === null
      ? {
          status: 'error',
          message: 'The server returned unconfirmed flag information. Reload to review.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'Flag information is unavailable. Try again.' };
  }
}
export const readFlags = () => exact('/api/v1/admin/flags', checkedFlags);
export const readStaleFlags = () => exact('/api/v1/admin/flags/stale', checkedStaleFlags);
export function readFlagRules(flag: FlagView): Promise<Read<FlagRules>> {
  if (!flagView(flag) || flag.type === 'KILL_SWITCH')
    return Promise.resolve({
      status: 'error',
      message: 'Targeting is not available for this flag.',
    });
  return exact('/api/v1/admin/flags/' + encodeURIComponent(flag.key) + '/rules', (raw) =>
    checkedFlagRules(raw, flag),
  );
}
export async function readRulesByFlag(flags: FlagView[]): Promise<Map<string, Read<FlagRules>>> {
  const out = new Map<string, Read<FlagRules>>();
  const valid = checkedFlags(flags);
  if (!valid) return out;
  const eligible = valid.filter((flag) => flag.type !== 'KILL_SWITCH');
  // Confirm even empty rule lists before mounting an editor, with bounded concurrency.
  for (let i = 0; i < eligible.length; i += 8) {
    const batch = eligible.slice(i, i + 8);
    const rows = await Promise.all(
      batch.map(async (flag) => [flag.key, await readFlagRules(flag)] as const),
    );
    for (const [key, read] of rows) out.set(key, read);
  }
  return out;
}
