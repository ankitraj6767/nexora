import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { TransparencyReport } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { reportView } from '../receipt';
import { checkedReportList } from '../list-read';

export function checkedSelectedReport(raw: unknown, reportId: string): TransparencyReport | null {
  if (!isUuid(reportId)) return null;
  const report = reportView(raw);
  if (report?.id.toLowerCase() !== reportId.toLowerCase()) return null;
  // Apply the same precise period/status/timestamp checks as the native summary.
  return checkedReportList({ items: [report], totalCount: null, nextCursor: null }) ? report : null;
}
export async function readSelectedReport(reportId: string): Promise<Read<TransparencyReport>> {
  if (!isUuid(reportId)) return { status: 'error', message: 'Invalid selected report.' };
  try {
    const data = checkedSelectedReport(
      await api<unknown>('/api/v1/admin/transparency-reports/' + encodeURIComponent(reportId), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      reportId,
    );
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed report snapshot. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The report is unavailable. Try again.' };
  }
}
