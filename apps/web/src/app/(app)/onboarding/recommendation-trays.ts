import { api, ApiError } from '@/lib/api';
import type { RecommendationView, ProfileSummary, CommunityView } from '@/lib/types';
import type { OwnListScope } from '../settings/own-list-scope';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';

type Tray<T> =
  | { state: 'rows'; rows: T[]; partial: boolean }
  | { state: 'empty' | 'withheld' | 'error' };
export type PersonSuggestionRow = { pick: RecommendationView; person: ProfileSummary };
export type CommunitySuggestionRow = { pick: RecommendationView; community: CommunityView };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function obj(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function optionalText(value: unknown): value is string | null | undefined {
  return value === null || value === undefined || typeof value === 'string';
}
function optionalId(value: unknown): value is string | null | undefined {
  return value === null || value === undefined || id(value);
}
function safeSegment(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/.test(value)
  );
}
const error = { state: 'error' } as const;
async function ownerCurrent(owner: OwnListScope): Promise<boolean> {
  try {
    return (await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok;
  } catch {
    return false;
  }
}
async function exact(path: string): Promise<unknown> {
  let whole = false;
  const data = await api<unknown>(path, {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 131072,
    onHeaders(headers) {
      const media = headers.get('content-type');
      whole =
        !headers.has('content-range') &&
        media !== null &&
        !media.includes(',') &&
        media.split(';')[0]?.trim().toLowerCase() === 'application/json';
    },
  });
  if (!whole) throw new Error('Suggestions unavailable');
  return data;
}
function picks(
  value: unknown,
  domain: 'PEOPLE' | 'COMMUNITIES',
  limit: number,
): RecommendationView[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error('Suggestions unavailable');
  const seen = new Set<string>();
  return value.map((item: unknown) => {
    if (
      !obj(item) ||
      !id(item.candidateId) ||
      seen.has(item.candidateId) ||
      item.domain !== domain ||
      typeof item.score !== 'number' ||
      !Number.isFinite(item.score) ||
      !optionalText(item.reasonCode) ||
      (item.reasonDetail != null &&
        (typeof item.reasonDetail !== 'number' || !Number.isFinite(item.reasonDetail))) ||
      (item.explainable != null && typeof item.explainable !== 'boolean')
    )
      throw new Error('Suggestion unavailable');
    seen.add(item.candidateId);
    return {
      candidateId: item.candidateId,
      domain,
      score: item.score,
      ...(typeof item.reasonCode === 'string' ? { reasonCode: item.reasonCode } : {}),
      ...(typeof item.reasonDetail === 'number' ? { reasonDetail: item.reasonDetail } : {}),
      ...(typeof item.explainable === 'boolean' ? { explainable: item.explainable } : {}),
    };
  });
}
function people(value: unknown, requested: Set<string>): Map<string, ProfileSummary> {
  if (!Array.isArray(value) || value.length > requested.size)
    throw new Error('Suggestions unavailable');
  const result = new Map<string, ProfileSummary>();
  for (const row of value as unknown[]) {
    if (
      !obj(row) ||
      !id(row.userId) ||
      !requested.has(row.userId) ||
      result.has(row.userId) ||
      !safeSegment(row.handle) ||
      !optionalText(row.displayName) ||
      !optionalId(row.avatarMediaId) ||
      typeof row.verified !== 'boolean'
    )
      throw new Error('Suggestion unavailable');
    result.set(row.userId, {
      userId: row.userId,
      handle: row.handle,
      verified: row.verified,
      ...(typeof row.displayName === 'string' ? { displayName: row.displayName } : {}),
      ...(typeof row.avatarMediaId === 'string' ? { avatarMediaId: row.avatarMediaId } : {}),
    });
  }
  return result;
}
function validCommunity(value: unknown, requested: string): value is CommunityView {
  if (
    !obj(value) ||
    value.id !== requested ||
    !safeSegment(value.slug) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    typeof value.visibility !== 'string' ||
    !['PUBLIC', 'RESTRICTED', 'PRIVATE'].includes(value.visibility) ||
    !optionalText(value.description) ||
    !optionalText(value.category) ||
    !optionalId(value.avatarMediaId) ||
    !optionalId(value.coverMediaId) ||
    !id(value.ownerId) ||
    typeof value.memberCount !== 'number' ||
    !Number.isSafeInteger(value.memberCount) ||
    value.memberCount < 0 ||
    typeof value.postCount !== 'number' ||
    !Number.isSafeInteger(value.postCount) ||
    value.postCount < 0 ||
    (value.viewerRole != null &&
      (typeof value.viewerRole !== 'string' ||
        !['MEMBER', 'MODERATOR', 'OWNER'].includes(value.viewerRole))) ||
    typeof value.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(value.createdAt))
  )
    return false;
  return [
    'approvalRequired',
    'postApprovalRequired',
    'memberInviteEnabled',
    'viewerRequestPending',
    'viewerBanned',
    'canRead',
    'quarantined',
  ].every((key) => typeof value[key] === 'boolean');
}
function projectCommunity(value: CommunityView): CommunityView {
  const {
    id,
    slug,
    name,
    visibility,
    ownerId,
    memberCount,
    postCount,
    approvalRequired,
    postApprovalRequired,
    memberInviteEnabled,
    viewerRequestPending,
    viewerBanned,
    canRead,
    quarantined,
    createdAt,
    description,
    category,
    avatarMediaId,
    coverMediaId,
    viewerRole,
  } = value;
  return {
    id,
    slug,
    name,
    visibility,
    ownerId,
    memberCount,
    postCount,
    approvalRequired,
    postApprovalRequired,
    memberInviteEnabled,
    viewerRequestPending,
    viewerBanned,
    canRead,
    quarantined,
    createdAt,
    ...(description != null ? { description } : {}),
    ...(category != null ? { category } : {}),
    ...(avatarMediaId != null ? { avatarMediaId } : {}),
    ...(coverMediaId != null ? { coverMediaId } : {}),
    ...(viewerRole != null ? { viewerRole } : {}),
  };
}
/** A complete empty native response is different from a failed hydration. A missing
 * summary in an otherwise complete native response is an authorization withholding,
 * and no withheld identity or count is retained in the rendered result. */
export async function readPeopleTray(owner: OwnListScope): Promise<Tray<PersonSuggestionRow>> {
  try {
    if (!(await ownerCurrent(owner))) return error;
    const selected = picks(await exact('/api/v1/recommendations/people?limit=8'), 'PEOPLE', 8);
    if (selected.length === 0) return (await ownerCurrent(owner)) ? { state: 'empty' } : error;
    const ids = new Set(selected.map((row) => row.candidateId));
    const summaries = people(await exact(`/api/v1/users/summaries?ids=${[...ids].join(',')}`), ids);
    if (!(await ownerCurrent(owner))) return error;
    const rows = selected.flatMap((pick) => {
      const person = summaries.get(pick.candidateId);
      return person ? [{ pick, person }] : [];
    });
    return rows.length ? { state: 'rows', rows, partial: false } : { state: 'withheld' };
  } catch {
    return error;
  }
}
type CommunityRead =
  | { state: 'visible'; row: CommunitySuggestionRow }
  | { state: 'withheld' | 'error' };
async function communityDetail(pick: RecommendationView): Promise<CommunityRead> {
  try {
    const value = await exact(`/api/v1/communities/${pick.candidateId}`);
    if (!validCommunity(value, pick.candidateId)) return error;
    if (!value.canRead || value.viewerBanned || value.quarantined) return { state: 'withheld' };
    return { state: 'visible', row: { pick, community: projectCommunity(value) } };
  } catch (caught) {
    return caught instanceof ApiError && [403, 404].includes(caught.status)
      ? { state: 'withheld' }
      : error;
  }
}
export async function readCommunitiesTray(
  owner: OwnListScope,
): Promise<Tray<CommunitySuggestionRow>> {
  try {
    if (!(await ownerCurrent(owner))) return error;
    const selected = picks(
      await exact('/api/v1/recommendations/communities?limit=6'),
      'COMMUNITIES',
      6,
    );
    if (selected.length === 0) return (await ownerCurrent(owner)) ? { state: 'empty' } : error;
    const reads = await Promise.all(selected.map(communityDetail));
    if (!(await ownerCurrent(owner))) return error;
    const rows = reads.flatMap((value) => (value.state === 'visible' ? [value.row] : []));
    const partial = reads.some((value) => value.state === 'error');
    return rows.length ? { state: 'rows', rows, partial } : partial ? error : { state: 'withheld' };
  } catch {
    return error;
  }
}
