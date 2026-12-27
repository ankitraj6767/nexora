import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type {
  AccountState,
  DashboardOverview,
  IncidentSeverity,
  IncidentSummary,
  MetricSource,
} from '@/lib/types';

const STATES: readonly AccountState[] = [
  'PENDING_VERIFICATION',
  'ACTIVE',
  'DEACTIVATED',
  'SUSPENDED',
  'BANNED',
  'DELETION_PENDING',
  'DELETED',
];
const SEVERITIES: readonly IncidentSeverity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
const ACCOUNT_FIELDS = [
  'totalAccounts',
  'registeredLast24h',
  'registeredLast7d',
  'activeLast24h',
  'activeLast7d',
  'activeLast30d',
  'staffAccounts',
] as const;
const SOURCE_FIELDS = [...ACCOUNT_FIELDS, 'accountsByState'] as const;
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const count = (raw: unknown): raw is number =>
  typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
const instant = (raw: unknown): raw is string =>
  typeof raw === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) &&
  Number.isFinite(Date.parse(raw)) &&
  new Date(raw).toISOString().slice(0, 19) === raw.slice(0, 19);

function countMap<K extends string>(raw: unknown, keys: readonly K[]): Record<K, number> | null {
  const values = object(raw);
  if (!values || Object.keys(values).length !== keys.length) return null;
  const result = {} as Record<K, number>;
  for (const key of keys) {
    const value = values[key];
    if (!count(value)) return null;
    result[key] = value;
  }
  return result;
}
function sum(values: readonly number[]): number | null {
  let total = 0;
  for (const value of values) {
    total += value;
    if (!count(total)) return null;
  }
  return total;
}

/** Native AccountAdministration totals, all account states present whether zero or nonzero. */
export function checkedOverview(raw: unknown): DashboardOverview | null {
  const row = object(raw);
  if (
    !row ||
    !instant(row.computedAt) ||
    !Array.isArray(row.caveats) ||
    row.caveats.length !== 3 ||
    row.caveats.some(
      (c: unknown) => typeof c !== 'string' || c.trim().length === 0 || c.length > 1000,
    )
  )
    return null;
  const numbers = countMap(
    Object.fromEntries(ACCOUNT_FIELDS.map((key) => [key, row[key]])),
    ACCOUNT_FIELDS,
  );
  const accountsByState = countMap(row.accountsByState, STATES);
  const sources = object(row.metricSources);
  if (
    !numbers ||
    !accountsByState ||
    !sources ||
    Object.keys(sources).length !== SOURCE_FIELDS.length ||
    sum(Object.values(accountsByState)) !== numbers.totalAccounts ||
    numbers.registeredLast24h > numbers.registeredLast7d ||
    numbers.registeredLast7d > numbers.totalAccounts ||
    numbers.activeLast24h > numbers.activeLast7d ||
    numbers.activeLast7d > numbers.activeLast30d ||
    numbers.activeLast30d > numbers.totalAccounts ||
    numbers.staffAccounts > numbers.totalAccounts
  )
    return null;
  // AdminDashboardService supplies every figure from the same current LIVE or ROLLUP snapshot.
  const source = sources.totalAccounts;
  if (
    (source !== 'LIVE' && source !== 'ROLLUP') ||
    SOURCE_FIELDS.some((key) => sources[key] !== source)
  )
    return null;
  const metricSources: Record<string, MetricSource> = Object.fromEntries(
    SOURCE_FIELDS.map((key) => [key, source]),
  );
  return {
    computedAt: row.computedAt,
    ...numbers,
    accountsByState,
    metricSources,
    caveats: row.caveats as string[],
  };
}

/** Native unresolved incident totals, with every severity present including genuine zeros. */
export function checkedIncidents(raw: unknown): IncidentSummary | null {
  const row = object(raw);
  if (!row || !count(row.open) || !count(row.mitigated)) return null;
  const bySeverity = countMap(row.bySeverity, SEVERITIES);
  const total = sum([row.open, row.mitigated]);
  if (!bySeverity || total === null || sum(Object.values(bySeverity)) !== total) return null;
  return { open: row.open, mitigated: row.mitigated, bySeverity };
}

/** Exact native 200 for each independently permissioned overview panel. */
export async function readOverviewSection<T>(
  path: string,
  parse: (raw: unknown) => T | null,
): Promise<Read<T>> {
  try {
    const data = parse(await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' }));
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed overview read. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'We could not reach the API. Try again.' };
  }
}
