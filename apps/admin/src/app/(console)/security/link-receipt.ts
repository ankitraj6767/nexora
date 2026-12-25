import type { LinkCheckResult, LinkReputationEntry, LinkVerdict } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const VERDICTS: readonly LinkVerdict[] = ['BLOCKED', 'SUSPICIOUS', 'ALLOWED'];
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
export function validDomain(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 3 &&
    value.length <= 253 &&
    value === value.toLowerCase() &&
    !value.startsWith('www.') &&
    !/\s|\/|@|[?#]/.test(value)
  );
}
export function entryView(raw: unknown): LinkReputationEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as LinkReputationEntry;
  if (
    !isUuid(e.id) ||
    !validDomain(e.domain) ||
    !VERDICTS.includes(e.verdict) ||
    typeof e.reason !== 'string' ||
    !isUuid(e.createdBy) ||
    !instant(e.createdAt) ||
    !instant(e.updatedAt) ||
    (e.expiresAt != null && !instant(e.expiresAt))
  )
    return null;
  return {
    id: e.id,
    domain: e.domain,
    verdict: e.verdict,
    reason: e.reason,
    createdBy: e.createdBy,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    expiresAt: e.expiresAt ?? undefined,
  };
}
export function sameEntry(a: LinkReputationEntry, b: LinkReputationEntry): boolean {
  return (
    a.id === b.id &&
    a.domain === b.domain &&
    a.createdBy === b.createdBy &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.verdict === b.verdict &&
    a.reason === b.reason &&
    a.expiresAt === b.expiresAt
  );
}
export function exactChange(
  e: LinkReputationEntry,
  verdict: LinkVerdict,
  reason: string,
  expiresAt: string,
): boolean {
  return (
    e.verdict === verdict &&
    e.reason === reason &&
    (expiresAt
      ? !!e.expiresAt && Date.parse(e.expiresAt) === Date.parse(expiresAt)
      : e.expiresAt == null)
  );
}

export function checkView(raw: unknown): LinkCheckResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as LinkCheckResult;
  if (
    !validDomain(c.host) ||
    !Array.isArray(c.candidates) ||
    c.candidates[0] !== c.host ||
    c.candidates.some((candidate) => typeof candidate !== 'string') ||
    (c.verdict !== 'NONE' && !VERDICTS.includes(c.verdict))
  )
    return null;
  const matched = entryView(c.matched);
  if (
    c.verdict === 'NONE'
      ? c.matched != null
      : matched?.verdict !== c.verdict || !c.candidates.includes(matched.domain)
  )
    return null;
  return {
    host: c.host,
    candidates: c.candidates,
    verdict: c.verdict,
    matched: matched ?? undefined,
  };
}
