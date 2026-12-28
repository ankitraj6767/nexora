const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['IMAGE', 'GIF', 'VIDEO', 'AUDIO', 'DOCUMENT'] as const;
const STATUSES = [
  ['READY', 'Ready'],
  ['PENDING', 'Pending'],
  ['UPLOADED', 'Uploaded'],
  ['PROCESSING', 'Processing'],
  ['FAILED', 'Failed'],
  ['REJECTED', 'Rejected'],
] as const;

/** Count only the bounded entries in the already-authorized PostView. Never inspect or copy renditions. */
export function readPostMediaSummary(raw: unknown): string {
  const unavailable = 'Media summary unavailable.';
  if (!Array.isArray(raw) || raw.length > 20) return unavailable;
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const item of raw as unknown[]) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return unavailable;
    const { id, kind, status } = item as Record<string, unknown>;
    const knownKind = KINDS.some((value) => value === kind);
    const knownStatus = STATUSES.find(([value]) => value === status);
    if (
      typeof id !== 'string' ||
      !UUID.test(id) ||
      seen.has(id.toLowerCase()) ||
      !knownKind ||
      !knownStatus
    )
      return unavailable;
    seen.add(id.toLowerCase());
    counts.set(knownStatus[0], (counts.get(knownStatus[0]) ?? 0) + 1);
  }
  if (!raw.length) return 'No media returned.';
  const parts = STATUSES.flatMap(([status, label]) => {
    const count = counts.get(status);
    return count ? [label + ': ' + count] : [];
  });
  return 'Media returned: ' + raw.length + ' · ' + parts.join(' · ');
}
