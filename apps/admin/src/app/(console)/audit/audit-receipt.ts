import type { ChainBreak, ChainVerification, SealCheck, SealStatus } from '@/lib/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statuses = new Set<SealStatus>([
  'OK',
  'UNSEALED',
  'TRUNCATED',
  'REWRITTEN',
  'LEDGER_BROKEN',
  'ARCHIVE_MISMATCH',
]);
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}
function shard(v: unknown): v is number {
  return count(v) && v < 16;
}
function detail(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}
function chainBreak(raw: unknown): ChainBreak | null {
  const r = object(raw);
  if (!r || !shard(r.shardKey) || !count(r.sequenceNo) || !detail(r.detail)) return null;
  const eventId = r.eventId;
  const occurredAt = r.occurredAt;
  if (eventId == null && occurredAt == null)
    return { shardKey: r.shardKey, sequenceNo: r.sequenceNo, detail: r.detail };
  if (
    typeof eventId !== 'string' ||
    !UUID.test(eventId) ||
    typeof occurredAt !== 'string' ||
    !Number.isFinite(Date.parse(occurredAt))
  )
    return null;
  return { shardKey: r.shardKey, sequenceNo: r.sequenceNo, eventId, occurredAt, detail: r.detail };
}
function seal(raw: unknown): SealCheck | null {
  const r = object(raw);
  if (
    !r ||
    !shard(r.shardKey) ||
    typeof r.status !== 'string' ||
    !statuses.has(r.status as SealStatus) ||
    !count(r.sealsChecked) ||
    !count(r.lastSealIndex) ||
    !count(r.lastSealedSeq) ||
    !count(r.dbTipSeq) ||
    !count(r.unsealedRows) ||
    typeof r.archiveChecked !== 'boolean' ||
    !detail(r.detail)
  )
    return null;
  if (r.unsealedRows !== Math.max(0, r.dbTipSeq - r.lastSealedSeq)) return null;
  if (
    r.status === 'UNSEALED' &&
    (r.archiveChecked || r.sealsChecked !== 0 || r.lastSealedSeq !== 0 || r.lastSealIndex !== 0)
  )
    return null;
  return {
    shardKey: r.shardKey,
    status: r.status as SealStatus,
    sealsChecked: r.sealsChecked,
    lastSealIndex: r.lastSealIndex,
    lastSealedSeq: r.lastSealedSeq,
    dbTipSeq: r.dbTipSeq,
    unsealedRows: r.unsealedRows,
    archiveChecked: r.archiveChecked,
    detail: r.detail,
  };
}
export function checkedVerification(raw: unknown): ChainVerification | null {
  const r = object(raw);
  if (
    !r ||
    typeof r.intact !== 'boolean' ||
    !count(r.rowsChecked) ||
    !count(r.shardsChecked) ||
    r.shardsChecked > 16 ||
    r.shardsChecked > r.rowsChecked ||
    (r.rowsChecked > 0 && r.shardsChecked === 0) ||
    !Array.isArray(r.breaks) ||
    !Array.isArray(r.seals) ||
    r.breaks.length > 32 ||
    r.seals.length > 16 ||
    typeof r.headProtected !== 'boolean' ||
    typeof r.archiveEnabled !== 'boolean' ||
    typeof r.archiveCrossChecked !== 'boolean'
  )
    return null;
  const breaks: ChainBreak[] = [];
  for (const value of r.breaks as unknown[]) {
    const b = chainBreak(value);
    if (!b) return null;
    breaks.push(b);
  }
  const seals: SealCheck[] = [];
  for (const value of r.seals as unknown[]) {
    const s = seal(value);
    if (!s || seals.some((v) => v.shardKey === s.shardKey)) return null;
    seals.push(s);
  }
  if (
    r.intact !== (breaks.length === 0) ||
    (r.archiveCrossChecked &&
      (!r.archiveEnabled || !seals.length || seals.some((s) => !s.archiveChecked))) ||
    (r.headProtected &&
      (!r.intact || !r.archiveCrossChecked || seals.some((s) => s.status !== 'OK'))) ||
    (r.intact && seals.some((s) => s.status !== 'OK' && s.status !== 'UNSEALED'))
  )
    return null;
  return {
    intact: r.intact,
    rowsChecked: r.rowsChecked,
    shardsChecked: r.shardsChecked,
    breaks,
    headProtected: r.headProtected,
    archiveEnabled: r.archiveEnabled,
    archiveCrossChecked: r.archiveCrossChecked,
    seals,
  };
}
