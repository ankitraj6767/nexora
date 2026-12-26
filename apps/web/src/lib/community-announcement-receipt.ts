import type { CommunityAnnouncementView } from './types';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
export type AnnouncementSelection = {
  id: string;
  body: string;
  createdAt: string;
  pinnedUntil: string | null;
};
function instant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    UTC.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(Date.parse(value)).toISOString().slice(0, 19) === value.slice(0, 19)
  );
}
export function announcementBody(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const body = value.trim();
  return body && body.length <= 2000 ? body : null;
}
export function validAnnouncementSelection(value: AnnouncementSelection): boolean {
  return Boolean(
    value &&
      typeof value.id === 'string' &&
      UUID.test(value.id) &&
      typeof value.body === 'string' &&
      value.body.length <= 2000 &&
      Boolean(value.body.trim()) &&
      instant(value.createdAt) &&
      (value.pinnedUntil === null || instant(value.pinnedUntil)),
  );
}
export function announcementSelection(value: CommunityAnnouncementView): AnnouncementSelection {
  return {
    id: value.id,
    body: value.body,
    createdAt: value.createdAt,
    pinnedUntil: value.pinnedUntil ?? null,
  };
}
export function exactAnnouncementList(
  value: unknown,
  communityId: string,
): CommunityAnnouncementView[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const ids = new Set<string>();
  const result: CommunityAnnouncementView[] = [];
  for (const row of value as CommunityAnnouncementView[]) {
    if (
      row?.communityId !== communityId ||
      !validAnnouncementSelection(announcementSelection(row)) ||
      ids.has(row.id)
    )
      return null;
    ids.add(row.id);
    result.push(row);
  }
  return result;
}
export function exactAnnouncementCreation(
  value: unknown,
  communityId: string,
  actor: string,
  body: string,
  current: CommunityAnnouncementView[],
): boolean {
  const receipt = value as CommunityAnnouncementView | undefined;
  return Boolean(
    receipt?.communityId === communityId &&
      validAnnouncementSelection(announcementSelection(receipt)) &&
      receipt.body === body &&
      receipt.createdBy === actor &&
      receipt.postId == null &&
      receipt.pinnedUntil == null &&
      !current.some((row) => row.id === receipt.id),
  );
}
export function sameAnnouncementSelection(
  a: AnnouncementSelection,
  b: AnnouncementSelection,
): boolean {
  return (
    a.id === b.id &&
    a.body === b.body &&
    a.createdAt === b.createdAt &&
    a.pinnedUntil === b.pinnedUntil
  );
}
