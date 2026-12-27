import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { ConfigHistoryEntry, RuntimeSetting } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { checkedSettings } from '../config-list-read';
import { CONFIG_KEY } from '../config-receipt';

const LIMIT = 50;
type HistoryPage = { items: ConfigHistoryEntry[]; nextCursor: string | null };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const cursorValue = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(v);
export function selectedCursor(raw: string | string[] | undefined): string | undefined | null {
  if (raw === undefined) return undefined;
  return cursorValue(raw) ? raw : null;
}
const instant = (raw: unknown): number | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  const time = Date.parse(raw);
  return m && Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === m[1]
    ? time
    : null;
};
export function checkedSelectedSetting(raw: unknown, key: string): RuntimeSetting | null {
  if (!CONFIG_KEY.test(key)) return null;
  const candidate = checkedSettings([raw])?.[0];
  return candidate?.key === key ? candidate : null;
}
const valueText = (v: unknown): v is string | null | undefined =>
  v == null || (typeof v === 'string' && v.length <= 120);
export function checkedHistory(raw: unknown, key: string, cursor?: string): HistoryPage | null {
  const page = object(raw);
  if (
    !CONFIG_KEY.test(key) ||
    (cursor !== undefined && !cursorValue(cursor)) ||
    page?.totalCount !== null ||
    !Array.isArray(page.items) ||
    page.items.length > LIMIT ||
    (page.nextCursor !== null && (!cursorValue(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const items: ConfigHistoryEntry[] = [],
    seen = new Set<string>();
  let previous: { time: number; id: string } | null = null;
  for (const value of page.items as unknown[]) {
    const r = object(value),
      time = instant(r?.changedAt);
    if (
      r?.key !== key ||
      !uuid(r.id) ||
      seen.has(r.id.toLowerCase()) ||
      !uuid(r.changedBy) ||
      typeof r.version !== 'number' ||
      !Number.isInteger(r.version) ||
      r.version < 1 ||
      r.version > 2147483647 ||
      !valueText(r.oldValue) ||
      !valueText(r.newValue) ||
      typeof r.changedAt !== 'string' ||
      time === null ||
      typeof r.reason !== 'string' ||
      !r.reason.trim() ||
      r.reason.length > 500
    )
      return null;
    const id = r.id.toLowerCase();
    // Native history keyset truncates timestamps to milliseconds and breaks ties by UUID.
    if (previous && (time > previous.time || (time === previous.time && id >= previous.id)))
      return null;
    previous = { time, id };
    seen.add(id);
    items.push({
      id: r.id,
      key,
      version: r.version,
      changedBy: r.changedBy,
      changedAt: r.changedAt,
      reason: r.reason,
      ...(r.oldValue == null ? {} : { oldValue: r.oldValue }),
      ...(r.newValue == null ? {} : { newValue: r.newValue }),
    });
  }
  return { items, nextCursor: page.nextCursor };
}
async function exact<T>(path: string, parse: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const data = parse(await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' }));
    return data === null
      ? {
          status: 'error',
          message: 'The server returned unconfirmed setting information. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The setting information is unavailable. Try again.' };
  }
}
export function readSelectedSetting(key: string): Promise<Read<RuntimeSetting>> {
  if (!CONFIG_KEY.test(key))
    return Promise.resolve({ status: 'error', message: 'Invalid selected setting.' });
  return exact('/api/v1/admin/config/' + encodeURIComponent(key), (raw) =>
    checkedSelectedSetting(raw, key),
  );
}
export function readSettingHistory(
  key: string,
  cursor?: string | null,
): Promise<Read<HistoryPage>> {
  if (!CONFIG_KEY.test(key) || (cursor !== undefined && !cursorValue(cursor)))
    return Promise.resolve({
      status: 'error',
      message: 'Invalid history selection. Return to the first page.',
    });
  const query = new URLSearchParams({ limit: String(LIMIT) });
  if (cursor !== undefined) query.set('cursor', cursor);
  return exact(
    '/api/v1/admin/config/' + encodeURIComponent(key) + '/history?' + query.toString(),
    (raw) => checkedHistory(raw, key, cursor),
  );
}
