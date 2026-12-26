import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CODE = /^[A-Z_]{1,64}$/;
export type OwnReportEntry = {
  reportId: string;
  reason: string;
  targetType: string;
  createdAt: string;
  withdrawn: boolean;
  status: 'RECEIVED' | 'UNDER_REVIEW' | 'REVIEWED';
};
const MAX = 50;

/** This is only the reporter's bounded history, not a moderation-case outcome or a correlation proof.
 * Reject incomplete/malformed reads instead of showing a false empty list, and project only the fields
 * the current caller needs. Never retain target IDs, evidence, report detail, severity or case IDs.
 */
export function reportHistoryRows(value: unknown): OwnReportEntry[] | null {
  if (!Array.isArray(value) || value.length > MAX) return null;
  const rows: OwnReportEntry[] = [];
  const ids = new Set<string>();
  for (const record of value) {
    if (!record || typeof record !== 'object') return null;
    const row = record as Record<string, unknown>;
    if (
      typeof row.reportId !== 'string' ||
      !UUID.test(row.reportId) ||
      ids.has(row.reportId) ||
      typeof row.reason !== 'string' ||
      !CODE.test(row.reason) ||
      typeof row.targetType !== 'string' ||
      !CODE.test(row.targetType) ||
      typeof row.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(row.createdAt)) ||
      typeof row.withdrawn !== 'boolean' ||
      (row.status !== 'RECEIVED' && row.status !== 'UNDER_REVIEW' && row.status !== 'REVIEWED')
    )
      return null;
    ids.add(row.reportId);
    rows.push({
      reportId: row.reportId,
      reason: row.reason,
      targetType: row.targetType,
      createdAt: row.createdAt,
      withdrawn: row.withdrawn,
      status: row.status,
    });
  }
  return rows;
}

export async function loadOwnReportHistory(
  expectedViewerId: string,
): Promise<OwnReportEntry[] | null> {
  if (typeof expectedViewerId !== 'string' || !UUID.test(expectedViewerId)) return null;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    if (me?.userId !== expectedViewerId) return null;
    return reportHistoryRows(
      await api<unknown>('/api/v1/reports?limit=50', {
        expectedStatus: 200,
        rejectRedirect: true,
      }),
    );
  } catch {
    return null;
  }
}
