import type { DataRequestView } from '@/lib/types';

export const requestTypeLabels = {
  EXPORT: 'accountData.typeExport',
  DELETION: 'accountData.typeDeletion',
  CORRECTION: 'accountData.typeCorrection',
  RESTRICTION: 'accountData.typeRestriction',
  OBJECTION: 'accountData.typeObjection',
} as const;

type RequestType = keyof typeof requestTypeLabels;
export type HistoryRequest = DataRequestView & { type: RequestType };

const statuses = new Set([
  'RECEIVED',
  'VERIFIED',
  'IN_PROGRESS',
  'COMPLETED',
  'PARTIALLY_FULFILLED',
  'REJECTED',
  'CANCELLED',
]);
const idFormat = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/** Distinguish a trustworthy empty history from an incomplete or unrecognized response. */
export function parseRequestHistory(value: unknown): HistoryRequest[] | null {
  if (!Array.isArray(value)) return null;
  const requests: HistoryRequest[] = [];
  const known = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    const { requestId, type, status, createdAt, cancellable, downloadable, exportPartCount } = row;
    if (
      typeof requestId !== 'string' ||
      !idFormat.test(requestId) ||
      known.has(requestId.toLowerCase()) ||
      typeof type !== 'string' ||
      !Object.hasOwn(requestTypeLabels, type) ||
      typeof status !== 'string' ||
      !statuses.has(status) ||
      !isTimestamp(createdAt) ||
      typeof cancellable !== 'boolean' ||
      typeof downloadable !== 'boolean' ||
      (downloadable && (type !== 'EXPORT' || status !== 'COMPLETED')) ||
      (exportPartCount != null &&
        (typeof exportPartCount !== 'number' ||
          !Number.isSafeInteger(exportPartCount) ||
          exportPartCount < 1 ||
          exportPartCount > 10000))
    ) {
      return null;
    }
    const { effectiveAt, downloadExpiresAt, failureReason, completedAt } = row;
    if (
      (effectiveAt != null && !isTimestamp(effectiveAt)) ||
      (downloadExpiresAt != null && !isTimestamp(downloadExpiresAt)) ||
      (completedAt != null && !isTimestamp(completedAt)) ||
      (failureReason != null && typeof failureReason !== 'string')
    ) {
      return null;
    }
    known.add(requestId.toLowerCase());
    requests.push({
      requestId,
      type: type as RequestType,
      status,
      createdAt,
      cancellable,
      downloadable,
      effectiveAt: effectiveAt ?? undefined,
      downloadExpiresAt: downloadExpiresAt ?? undefined,
      failureReason: failureReason ?? undefined,
      completedAt: completedAt ?? undefined,
      exportPartCount: exportPartCount ?? null,
    });
  }
  return requests;
}
