import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { LinkReputationEntry, LinkVerdict } from '@/lib/types';
import { entryView, VERDICTS } from '../link-receipt';

const LIMIT = 50;
const cursorValue = (raw: unknown): raw is string =>
  typeof raw === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(raw);
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
function instant(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
}
export type LinkFilters = { verdict?: LinkVerdict; q?: string; cursor?: string };
export type LinkList = { items: LinkReputationEntry[]; nextCursor: string | null };

/** Explicit filter clear is valid; multivalued or malformed selection never becomes the first page. */
export function checkedLinkFilters(
  raw: Record<string, string | string[] | undefined>,
): LinkFilters | null {
  if (
    Array.isArray(raw.verdict) ||
    Array.isArray(raw.q) ||
    Array.isArray(raw.cursor) ||
    (raw.cursor !== undefined && !cursorValue(raw.cursor))
  )
    return null;
  const verdict = raw.verdict?.trim().toUpperCase();
  if (verdict && !VERDICTS.includes(verdict as LinkVerdict)) return null;
  const q = raw.q?.trim().toLowerCase();
  if (
    q &&
    (q.length > 253 || Array.from(q).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
  )
    return null;
  return {
    ...(verdict ? { verdict: verdict as LinkVerdict } : {}),
    ...(q ? { q } : {}),
    ...(raw.cursor ? { cursor: raw.cursor } : {}),
  };
}
/** Native list order is the stored millisecond tuple and UUID, not the full display timestamp. */
export function checkedLinkList(raw: unknown, filters: LinkFilters): LinkList | null {
  const p = object(raw);
  if (
    !p ||
    !Array.isArray(p.items) ||
    p.items.length > LIMIT ||
    p.totalCount !== null ||
    (p.nextCursor !== null &&
      (!cursorValue(p.nextCursor) || p.nextCursor === filters.cursor || p.items.length !== LIMIT))
  )
    return null;
  const items: LinkReputationEntry[] = [];
  const ids = new Set<string>(),
    domains = new Set<string>();
  let priorTime: number | null = null,
    priorId: string | null = null;
  for (const raw of p.items as unknown[]) {
    const row = entryView(raw);
    const created = instant(row?.createdAt),
      updated = instant(row?.updatedAt);
    if (
      !row ||
      !created ||
      !updated ||
      updated < created ||
      (row.expiresAt !== undefined && !instant(row.expiresAt)) ||
      !row.reason.trim() ||
      row.reason.length > 500 ||
      (filters.verdict !== undefined && row.verdict !== filters.verdict) ||
      (filters.q !== undefined && !row.domain.includes(filters.q))
    )
      return null;
    const id = row.id.toLowerCase(),
      at = Date.parse(created);
    if (
      ids.has(id) ||
      domains.has(row.domain) ||
      (priorTime !== null &&
        (at > priorTime || (at === priorTime && priorId !== null && id >= priorId)))
    )
      return null;
    ids.add(id);
    domains.add(row.domain);
    priorTime = at;
    priorId = id;
    items.push(row);
  }
  return { items, nextCursor: typeof p.nextCursor === 'string' ? p.nextCursor : null };
}
export async function readLinkList(filters: LinkFilters): Promise<Read<LinkList>> {
  const normalized = checkedLinkFilters(filters);
  if (!normalized) return { status: 'error', message: 'Choose valid link entry filters.' };
  const query = new URLSearchParams({ limit: String(LIMIT) });
  if (normalized.verdict) query.set('verdict', normalized.verdict);
  if (normalized.q) query.set('q', normalized.q);
  if (normalized.cursor) query.set('cursor', normalized.cursor);
  try {
    const data = checkedLinkList(
      await api<unknown>('/api/v1/admin/security/link-reputation?' + query.toString(), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      normalized,
    );
    return data
      ? { status: 'ok', data }
      : { status: 'error', message: 'The link entries could not be confirmed. Try again.' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The link entries are unavailable. Try again.' };
  }
}
