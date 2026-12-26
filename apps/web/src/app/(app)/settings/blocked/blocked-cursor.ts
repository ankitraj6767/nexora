import type { BlockedView } from '@/lib/types';

export const BLOCK_LIMIT = 100;
export interface BlockCursor {
  before: string;
  beforeId: string;
}
export type BlockQuery = { before?: string | string[]; beforeId?: string | string[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The native Instant transport can contain nanosecond precision. Date.parse alone
// truncates it to milliseconds and would collapse two different cursor anchors.
function timeKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m?.[1] || !Number.isFinite(Date.parse(raw))) return null;
  const whole = m[1];
  if (new Date(whole + 'Z').toISOString().slice(0, 19) !== whole) return null;
  return whole + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
}
function validId(raw: unknown): raw is string {
  return typeof raw === 'string' && UUID.test(raw);
}
export function blockCursor(query: BlockQuery): BlockCursor | null | 'invalid' {
  if (query.before === undefined && query.beforeId === undefined) return null;
  if (typeof query.before !== 'string' || !timeKey(query.before) || !validId(query.beforeId))
    return 'invalid';
  return { before: query.before, beforeId: query.beforeId };
}
function older(row: BlockedView, cursor: BlockCursor): boolean {
  const a = timeKey(row.since),
    b = timeKey(cursor.before);
  return (
    !!a && !!b && (a < b || (a === b && row.userId.toLowerCase() < cursor.beforeId.toLowerCase()))
  );
}
/** Throws on malformed rows or a source ignoring the exact keyset: no fake empty tray. */
export function blockRows(data: unknown, cursor: BlockCursor | null): BlockedView[] {
  if (!Array.isArray(data) || data.length > BLOCK_LIMIT)
    throw new Error('Own block list unavailable');
  const seen = new Set<string>();
  let edge = cursor;
  return data.map((value: unknown) => {
    if (!value || typeof value !== 'object') throw new Error('Own block row unavailable');
    const row = value as Record<string, unknown>;
    if (
      !validId(row.userId) ||
      typeof row.since !== 'string' ||
      !timeKey(row.since) ||
      seen.has(row.userId.toLowerCase())
    )
      throw new Error('Own block row unavailable');
    const item = { userId: row.userId, since: row.since };
    if (edge && !older(item, edge)) throw new Error('Own block cursor did not advance');
    seen.add(row.userId.toLowerCase());
    edge = { before: item.since, beforeId: item.userId };
    return item;
  });
}
export function blockQuery(cursor: BlockCursor | null): URLSearchParams {
  const params = new URLSearchParams({ limit: String(BLOCK_LIMIT) });
  if (cursor) {
    params.set('before', cursor.before);
    params.set('beforeId', cursor.beforeId);
  }
  return params;
}
export function blockNext(rows: BlockedView[]): BlockCursor | null {
  const last = rows.at(-1);
  if (rows.length < BLOCK_LIMIT || !last) return null;
  return { before: last.since, beforeId: last.userId };
}
