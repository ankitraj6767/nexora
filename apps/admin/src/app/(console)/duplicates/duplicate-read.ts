import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import { isUuid } from '@/lib/validate';

export const WINDOWS = [6, 24, 72, 168] as const;
export const CLUSTER_LIMIT = 50;
export const MEMBER_LIMIT = 100;
type Filters = { windowHours: number; minAuthors: number; simhash?: string };
type Cluster = {
  simhash: string;
  distinctAuthors: number;
  posts: number;
  firstSeenAt: string;
  lastSeenAt: string;
};
type Member = {
  postId: string;
  authorId: string;
  state: string;
  deleted: boolean;
  createdAt: string;
};
type ClusterPage = { since: string; clusters: Cluster[] };
type MemberPage = { since: string; members: Member[]; distinctAuthors: number };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const states = new Set(['DRAFT', 'AWAITING_MEDIA', 'PUBLISHED', 'PENDING_APPROVAL']);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
export function validHash(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !/^(?:0|-?[1-9]\d{0,18})$/.test(raw)) return false;
  const v = BigInt(raw);
  return v >= -(1n << 63n) && v <= (1n << 63n) - 1n;
}
const validFilters = (f: Filters) =>
  (WINDOWS as readonly number[]).includes(f.windowHours) &&
  count(f.minAuthors) &&
  f.minAuthors >= 2 &&
  f.minAuthors <= 1000 &&
  (f.simhash === undefined || validHash(f.simhash));
export function duplicateFilters(
  raw: Record<string, string | string[] | undefined>,
): Filters | null {
  const w = raw.windowHours ?? '24';
  const m = raw.minAuthors ?? '3';
  if (
    typeof w !== 'string' ||
    !/^[1-9]\d{0,2}$/.test(w) ||
    typeof m !== 'string' ||
    !/^[1-9]\d{0,3}$/.test(m) ||
    (raw.simhash !== undefined && !validHash(raw.simhash))
  )
    return null;
  const f = { windowHours: Number(w), minAuthors: Number(m), simhash: raw.simhash };
  return validFilters(f) ? f : null;
}
export function checkedClusters(raw: unknown, f: Filters): ClusterPage | null {
  const page = object(raw),
    since = instant(page?.since);
  if (
    !validFilters(f) ||
    !page ||
    !since ||
    typeof page.since !== 'string' ||
    page.windowHours !== f.windowHours ||
    page.minAuthors !== f.minAuthors ||
    !Array.isArray(page.clusters) ||
    page.clusters.length > CLUSTER_LIMIT
  )
    return null;
  const clusters: Cluster[] = [],
    seen = new Set<string>();
  let previous: { authors: number; last: string } | null = null;
  for (const value of page.clusters as unknown[]) {
    const r = object(value),
      first = instant(r?.firstSeenAt),
      last = instant(r?.lastSeenAt);
    if (
      !r ||
      !validHash(r.simhash) ||
      seen.has(r.simhash) ||
      !count(r.distinctAuthors) ||
      !count(r.posts) ||
      r.distinctAuthors < f.minAuthors ||
      r.posts < r.distinctAuthors ||
      !first ||
      !last ||
      typeof r.firstSeenAt !== 'string' ||
      typeof r.lastSeenAt !== 'string' ||
      Date.parse(first) < Date.parse(since) - 1 ||
      last < first ||
      (previous &&
        (r.distinctAuthors > previous.authors ||
          (r.distinctAuthors === previous.authors && last > previous.last)))
    )
      return null;
    seen.add(r.simhash);
    previous = { authors: r.distinctAuthors, last };
    clusters.push({
      simhash: r.simhash,
      distinctAuthors: r.distinctAuthors,
      posts: r.posts,
      firstSeenAt: r.firstSeenAt,
      lastSeenAt: r.lastSeenAt,
    });
  }
  return { since: page.since, clusters };
}
export function checkedMembers(raw: unknown, f: Filters): MemberPage | null {
  const page = object(raw),
    since = instant(page?.since);
  if (
    !validFilters(f) ||
    !validHash(f.simhash) ||
    page?.simhash !== f.simhash ||
    !since ||
    typeof page.since !== 'string' ||
    !count(page.distinctAuthors) ||
    !Array.isArray(page.members) ||
    page.members.length > MEMBER_LIMIT
  )
    return null;
  const members: Member[] = [],
    posts = new Set<string>(),
    authors = new Set<string>();
  let previous: string | null = null;
  for (const value of page.members as unknown[]) {
    const r = object(value),
      created = instant(r?.createdAt);
    if (
      !r ||
      !uuid(r.postId) ||
      !uuid(r.authorId) ||
      posts.has(r.postId.toLowerCase()) ||
      typeof r.state !== 'string' ||
      !states.has(r.state) ||
      typeof r.deleted !== 'boolean' ||
      !created ||
      typeof r.createdAt !== 'string' ||
      Date.parse(created) < Date.parse(since) - 1
    )
      return null;
    const key = created + r.postId.toLowerCase();
    if (previous !== null && key >= previous) return null;
    previous = key;
    posts.add(r.postId.toLowerCase());
    authors.add(r.authorId.toLowerCase());
    members.push({
      postId: r.postId,
      authorId: r.authorId,
      state: r.state,
      deleted: r.deleted,
      createdAt: r.createdAt,
    });
  }
  return authors.size === page.distinctAuthors
    ? { since: page.since, members, distinctAuthors: page.distinctAuthors }
    : null;
}
async function readExact<T>(path: string, parser: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const data = parser(await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' }));
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed duplicate-cluster page. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'Duplicate-cluster information is unavailable. Try again.' };
  }
}
export function readClusters(f: Filters): Promise<Read<ClusterPage>> {
  if (!validFilters(f))
    return Promise.resolve({ status: 'error', message: 'Invalid cluster filters.' });
  return readExact(
    '/api/v1/moderation/duplicates?' +
      new URLSearchParams({
        windowHours: String(f.windowHours),
        minAuthors: String(f.minAuthors),
        limit: String(CLUSTER_LIMIT),
      }).toString(),
    (raw) => checkedClusters(raw, f),
  );
}
export function readMembers(f: Filters): Promise<Read<MemberPage>> {
  if (!validFilters(f) || !validHash(f.simhash))
    return Promise.resolve({ status: 'error', message: 'Invalid cluster selection.' });
  return readExact(
    '/api/v1/moderation/duplicates/' +
      encodeURIComponent(f.simhash) +
      '?' +
      new URLSearchParams({
        windowHours: String(f.windowHours),
        limit: String(MEMBER_LIMIT),
      }).toString(),
    (raw) => checkedMembers(raw, f),
  );
}
