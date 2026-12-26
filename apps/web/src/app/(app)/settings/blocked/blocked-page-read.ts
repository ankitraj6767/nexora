import { api } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import type { BlockedView, ProfileSummary } from '@/lib/types';
import { blockRows, blockQuery, blockNext, type BlockCursor } from './blocked-cursor';
export type BlockedRow = BlockedView & { summary?: ProfileSummary };
export type BlockedPageData = { rows: BlockedRow[]; next: BlockCursor | null };

export async function readBlockedPage(cursor: BlockCursor | null): Promise<BlockedPageData> {
  let whole = false;
  const data = await api<unknown>(`/api/v1/graph/blocks?${blockQuery(cursor).toString()}`, {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    onHeaders(headers) {
      whole =
        !headers.has('content-range') &&
        headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
    },
  });
  if (!whole) throw new Error('Own block list unavailable');
  const blocks = blockRows(data, cursor);
  const people = blocks.length
    ? await hydratePeople(blocks.map((row) => row.userId))
    : new Map<string, ProfileSummary>();
  return {
    rows: blocks.map((row) => ({ ...row, summary: people.get(row.userId) })),
    next: blockNext(blocks),
  };
}
