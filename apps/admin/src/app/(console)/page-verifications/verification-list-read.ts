import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { PageSummary, VerificationRequest } from '@/lib/types';
import { exactPage, validUuid } from './verification-receipt';

export const VERIFICATION_QUEUE_LIMIT = 50;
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
export function checkedVerificationQueue(raw: unknown): VerificationRequest[] | null {
  if (!Array.isArray(raw) || raw.length > VERIFICATION_QUEUE_LIMIT) return null;
  const out: VerificationRequest[] = [],
    ids = new Set<string>(),
    pages = new Set<string>();
  let previous: string | null = null;
  for (const value of raw as unknown[]) {
    const r = object(value),
      at = instant(r?.createdAt);
    if (
      !r ||
      !validUuid(r.id) ||
      ids.has(r.id.toLowerCase()) ||
      !validUuid(r.pageId) ||
      pages.has(r.pageId.toLowerCase()) ||
      !validUuid(r.requestedBy) ||
      r.state !== 'PENDING' ||
      !at ||
      typeof r.createdAt !== 'string' ||
      r.decidedAt != null ||
      r.decisionNote != null ||
      (previous !== null && at < previous)
    )
      return null;
    // Native queue orders createdAt ASC only, no UUID tiebreaker.
    previous = at;
    ids.add(r.id.toLowerCase());
    pages.add(r.pageId.toLowerCase());
    out.push({
      id: r.id,
      pageId: r.pageId,
      requestedBy: r.requestedBy,
      state: 'PENDING',
      createdAt: r.createdAt,
    });
  }
  return out;
}
async function exactRead<T>(path: string, parse: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const data = parse(await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' }));
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed response. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The requested data is unavailable. Try again.' };
  }
}
export function readVerificationQueue(): Promise<Read<VerificationRequest[]>> {
  return exactRead(
    '/api/v1/admin/page-verifications?limit=' + String(VERIFICATION_QUEUE_LIMIT),
    checkedVerificationQueue,
  );
}
export function readVerificationPage(id: string): Promise<Read<PageSummary>> {
  if (!validUuid(id))
    return Promise.resolve({ status: 'error', message: 'The selected page is not confirmed.' });
  return exactRead('/api/v1/pages/' + encodeURIComponent(id), (raw) => {
    const value = object(raw);
    return value && typeof value.slug === 'string' && value.slug.length > 0
      ? exactPage(value, value.slug, id)
      : null;
  });
}
