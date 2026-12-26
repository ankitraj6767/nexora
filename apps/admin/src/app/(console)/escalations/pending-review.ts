import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid } from '@/lib/validate';
type Base = { decisionId: string; caseId: string; policyRule: string; createdAt: string };
type QuarantineReview = {
  durationSeconds: 86400 | 604800;
  ownerExplanation: string;
  ownerRemediation: string;
};
export type PendingReview = Base &
  (
    | { action: 'PERMANENT_BAN' | 'LAW_ENFORCEMENT_REFERRAL'; quarantine: null }
    | { action: 'COMMUNITY_QUARANTINE'; quarantine: QuarantineReview | null }
  );
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function uuid(raw: unknown): raw is string {
  return typeof raw === 'string' && isUuid(raw);
}
function timestamp(raw: unknown): raw is string {
  if (
    typeof raw !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) ||
    !Number.isFinite(Date.parse(raw))
  )
    return false;
  return new Date(raw).toISOString().slice(0, 19) === raw.slice(0, 19);
}
function ownerText(raw: unknown, max: number): raw is string {
  return (
    typeof raw === 'string' && raw.length <= max && raw.trim().length > 0 && raw.trim() === raw
  );
}
export function checkedPendingReviews(raw: unknown): PendingReview[] | null {
  if (!Array.isArray(raw) || raw.length > 50) return null;
  const seen = new Set<string>();
  const rows: PendingReview[] = [];
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !uuid(row.decisionId) ||
      seen.has(row.decisionId.toLowerCase()) ||
      !uuid(row.caseId) ||
      typeof row.policyRule !== 'string' ||
      !row.policyRule.trim() ||
      row.policyRule.length > 120 ||
      !timestamp(row.createdAt) ||
      (row.action !== 'PERMANENT_BAN' &&
        row.action !== 'LAW_ENFORCEMENT_REFERRAL' &&
        row.action !== 'COMMUNITY_QUARANTINE')
    )
      return null;
    seen.add(row.decisionId.toLowerCase());
    const base = {
      decisionId: row.decisionId,
      caseId: row.caseId,
      policyRule: row.policyRule,
      createdAt: row.createdAt,
    };
    if (row.action === 'COMMUNITY_QUARANTINE') {
      // The server emits these fields only for marker-backed quarantine. All three must be intact,
      // exactly as recorded: no normalization, guessing, or partial owner-facing notice.
      const quarantine: QuarantineReview | null =
        (row.durationSeconds === 86400 || row.durationSeconds === 604800) &&
        ownerText(row.ownerExplanation, 1000) &&
        ownerText(row.ownerRemediation, 500)
          ? {
              durationSeconds: row.durationSeconds,
              ownerExplanation: row.ownerExplanation,
              ownerRemediation: row.ownerRemediation,
            }
          : null;
      rows.push({ ...base, action: row.action, quarantine });
    } else {
      if (
        row.durationSeconds != null ||
        row.ownerExplanation != null ||
        row.ownerRemediation != null
      )
        return null;
      rows.push({ ...base, action: row.action, quarantine: null });
    }
  }
  return rows;
}
export type PendingRead =
  | { status: 'ready'; rows: PendingReview[] }
  | { status: 'denied' | 'unavailable' };
export async function readPendingReviews(): Promise<PendingRead> {
  try {
    const raw = await api<unknown>('/api/v1/moderation/decisions/awaiting-confirmation?limit=50', {
      expectedStatus: 200,
      cache: 'no-store',
    });
    const rows = checkedPendingReviews(raw);
    return rows !== null ? { status: 'ready', rows } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
