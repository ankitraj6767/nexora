import type { PageView } from './types';
import { pageSettingsId } from './page-settings-receipt';
import {
  publicationScope,
  samePublicationScope,
  validPublicationScope,
  type PublicationScope,
} from './page-publication-receipt';
export type PageVerificationScope = PublicationScope & { verified: boolean };
export type VerificationState = 'PENDING' | 'APPROVED' | 'REJECTED';
export type VerificationRow = {
  id: string;
  state: VerificationState;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
};
export const VERIFICATION_HISTORY_LIMIT = 20;
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const instant = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(Date.parse(value)).toISOString().slice(0, 19) === value.slice(0, 19);
const state = (value: unknown): value is VerificationState =>
  value === 'PENDING' || value === 'APPROVED' || value === 'REJECTED';
export function pageVerificationScope(
  page: PageView | undefined,
  pageId: string,
  actor: unknown,
): PageVerificationScope | null {
  const base = publicationScope(page, pageId, actor);
  return base && typeof page?.verified === 'boolean' ? { ...base, verified: page.verified } : null;
}
export function validVerificationScope(scope: PageVerificationScope): boolean {
  return validPublicationScope(scope) && typeof scope.verified === 'boolean';
}
export function sameVerificationScope(
  current: PageVerificationScope | null,
  scope: PageVerificationScope,
): boolean {
  return samePublicationScope(current, scope) && current?.verified === scope.verified;
}
export function canRequestVerification(scope: PageVerificationScope): boolean {
  return validVerificationScope(scope) && scope.state === 'PUBLISHED' && scope.verified === false;
}
function exactVerificationRow(raw: unknown, pageId: string): VerificationRow | null {
  const row = object(raw);
  if (
    !row ||
    !pageSettingsId(row.id) ||
    row.pageId !== pageId ||
    !pageSettingsId(row.requestedBy) ||
    !state(row.state) ||
    !instant(row.createdAt) ||
    (row.decisionNote != null &&
      (typeof row.decisionNote !== 'string' || row.decisionNote.length > 1000))
  )
    return null;
  if (row.state === 'PENDING') {
    if (row.decidedAt != null || row.decisionNote != null) return null;
  } else if (!instant(row.decidedAt) || Date.parse(row.decidedAt) < Date.parse(row.createdAt))
    return null;
  return {
    id: row.id,
    state: row.state,
    createdAt: row.createdAt,
    decidedAt: typeof row.decidedAt === 'string' ? row.decidedAt : null,
    decisionNote: typeof row.decisionNote === 'string' ? row.decisionNote : null,
  };
}
/** Native recent history, never complete; no requester IDs or evidence references exposed to UI. */
export function exactVerificationHistory(raw: unknown, pageId: string): VerificationRow[] | null {
  if (!pageSettingsId(pageId) || !Array.isArray(raw) || raw.length > VERIFICATION_HISTORY_LIMIT)
    return null;
  const seen = new Set<string>(),
    rows: VerificationRow[] = [];
  for (const value of raw as unknown[]) {
    const row = exactVerificationRow(value, pageId),
      previous = rows[rows.length - 1];
    if (
      !row ||
      seen.has(row.id) ||
      (previous && Date.parse(row.createdAt) > Date.parse(previous.createdAt))
    )
      return null;
    seen.add(row.id);
    rows.push(row);
  }
  if (rows.filter((row) => row.state === 'PENDING').length > 1) return null;
  return rows;
}
export function verificationEvidence(lines: unknown): string[] | null {
  if (typeof lines !== 'string') return null;
  const refs = lines
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (refs.length > 10 || refs.some((ref) => ref.length > 500)) return null;
  return [...new Set(refs)];
}
export function exactVerificationReceipt(
  raw: unknown,
  scope: PageVerificationScope,
  previous: VerificationRow[],
): boolean {
  if (!canRequestVerification(scope)) return false;
  const row = exactVerificationRow(raw, scope.pageId),
    original = object(raw);
  return (
    !!row &&
    row.state === 'PENDING' &&
    original?.requestedBy === scope.viewerId &&
    !previous.some((old) => old.id === row.id)
  );
}
