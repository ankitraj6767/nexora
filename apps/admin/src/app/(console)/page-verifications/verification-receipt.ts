import type { PageSummary, VerificationRequest } from '@/lib/types';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
export type VerificationTarget = {
  requestId: string;
  pageId: string;
  requestedBy: string;
  createdAt: string;
};
export function validTarget(raw: unknown): raw is VerificationTarget {
  if (!raw || typeof raw !== 'object') return false;
  const value = raw as Record<string, unknown>;
  return (
    validUuid(value.requestId) &&
    validUuid(value.pageId) &&
    validUuid(value.requestedBy) &&
    typeof value.createdAt === 'string' &&
    Number.isFinite(Date.parse(value.createdAt))
  );
}
function requestRecord(raw: unknown, target: VerificationTarget): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  return value.id === target.requestId &&
    value.pageId === target.pageId &&
    value.requestedBy === target.requestedBy &&
    value.createdAt === target.createdAt
    ? value
    : null;
}
export function pendingTarget(raw: unknown, target: VerificationTarget): boolean {
  return (
    Array.isArray(raw) &&
    (raw as unknown[]).some((row) => requestRecord(row, target)?.state === 'PENDING')
  );
}
export function exactDecision(
  raw: unknown,
  target: VerificationTarget,
  approve: boolean,
  note: string,
): VerificationRequest | null {
  const value = requestRecord(raw, target);
  if (
    value?.state !== (approve ? 'APPROVED' : 'REJECTED') ||
    (note
      ? value.decisionNote !== note
      : value.decisionNote != null && value.decisionNote !== '') ||
    typeof value.decidedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.decidedAt)) ||
    Date.parse(value.decidedAt) < Date.parse(target.createdAt)
  )
    return null;
  return {
    id: target.requestId,
    pageId: target.pageId,
    requestedBy: target.requestedBy,
    createdAt: target.createdAt,
    state: approve ? 'APPROVED' : 'REJECTED',
    decidedAt: value.decidedAt,
    ...(note ? { decisionNote: note } : {}),
  };
}
export function exactPage(raw: unknown, slug: string, id?: string): PageSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (
    !validUuid(value.id) ||
    (id && value.id !== id) ||
    value.slug !== slug ||
    typeof value.name !== 'string' ||
    !value.name ||
    typeof value.category !== 'string' ||
    typeof value.state !== 'string' ||
    !['DRAFT', 'PUBLISHED', 'UNPUBLISHED'].includes(value.state) ||
    typeof value.verified !== 'boolean' ||
    typeof value.followerCount !== 'number' ||
    !Number.isSafeInteger(value.followerCount) ||
    value.followerCount < 0
  )
    return null;
  return {
    id: value.id,
    slug,
    name: value.name,
    category: value.category,
    state: value.state,
    verified: value.verified,
    followerCount: value.followerCount,
  };
}
