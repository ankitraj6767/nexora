import { isUuid } from '../../post-receipt';
import { instantKey } from '../../scheduled/scheduled-receipt';
import { samePersistedTransitionTime } from '../../persisted-transition-time';
import { AUDIENCES } from '../new/receipt';
export const MAX_HIGHLIGHTS = 100;
type CoverKind = 'TEXT' | 'PHOTO' | 'VIDEO';
export type Highlight = {
  id: string;
  owner: string;
  title: string;
  position: number;
  audience: (typeof AUDIENCES)[number];
  storyCount: number;
  coverStoryId: string | null;
  coverKind: CoverKind | null;
  createdAt: string;
  updatedAt: string;
};
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function javaWhitespace(code: number) {
  return (
    (code >= 9 && code <= 13) ||
    (code >= 0x1c && code <= 0x20) ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x2006) ||
    (code >= 0x2008 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x205f ||
    code === 0x3000
  );
}
function strip(raw: string) {
  const chars = [...raw];
  let start = 0,
    end = chars.length;
  while (start < end && javaWhitespace(chars[start]?.codePointAt(0) ?? -1)) start++;
  while (end > start && javaWhitespace(chars[end - 1]?.codePointAt(0) ?? -1)) end--;
  return chars.slice(start, end).join('');
}
function validStoredTitle(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    [...raw].length <= 40 &&
    strip(raw) === raw &&
    ![...raw].some((character) => {
      const code = character.codePointAt(0) ?? -1;
      return (code >= 0 && code <= 31) || (code >= 127 && code <= 159);
    })
  );
}
export function renameTitle(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 40) return null;
  const title = strip(raw);
  return validStoredTitle(title) ? title : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 100;
}
function coverKind(raw: unknown): raw is CoverKind {
  return raw === 'TEXT' || raw === 'PHOTO' || raw === 'VIDEO';
}
export function checkedHighlight(raw: unknown, owner: string): Highlight | null {
  const v = object(raw),
    audience = AUDIENCES.find((a) => a === v?.audience),
    created = instantKey(v?.createdAt),
    updated = instantKey(v?.updatedAt);
  if (
    !v ||
    !isUuid(owner) ||
    !isUuid(v.id) ||
    v.ownerId !== owner ||
    !validStoredTitle(v.title) ||
    !audience ||
    !count(v.position) ||
    v.position >= MAX_HIGHLIGHTS ||
    !count(v.storyCount) ||
    !created ||
    !updated ||
    updated < created ||
    typeof v.createdAt !== 'string' ||
    typeof v.updatedAt !== 'string'
  )
    return null;
  const cover = object(v.cover);
  let coverStoryId: string | null = null,
    kind: CoverKind | null = null;
  if (v.storyCount > 0) {
    if (!cover || !isUuid(cover.storyId) || !coverKind(cover.kind)) return null;
    coverStoryId = cover.storyId;
    kind = cover.kind;
  } else if (v.cover != null) return null;
  // Native cover projection can carry signed media and background; never retain either.
  return {
    id: v.id,
    owner,
    title: v.title,
    position: v.position,
    audience,
    storyCount: v.storyCount,
    coverStoryId,
    coverKind: kind,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}
export function checkedHighlights(raw: unknown, owner: string): Highlight[] | null {
  if (!isUuid(owner) || !Array.isArray(raw) || raw.length > MAX_HIGHLIGHTS) return null;
  const out: Highlight[] = [],
    seen = new Set<string>();
  for (const [position, value] of raw.entries()) {
    const row = checkedHighlight(value, owner);
    if (row?.position !== position || seen.has(row.id.toLowerCase())) return null;
    seen.add(row.id.toLowerCase());
    out.push(row);
  }
  return out;
}
function sameContext(a: Highlight, b: Highlight) {
  return (
    a.id === b.id &&
    a.owner === b.owner &&
    a.position === b.position &&
    a.audience === b.audience &&
    a.storyCount === b.storyCount &&
    a.coverStoryId === b.coverStoryId &&
    a.coverKind === b.coverKind &&
    instantKey(a.createdAt) === instantKey(b.createdAt)
  );
}
export function sameSnapshot(a: Highlight, b: Highlight) {
  return (
    sameContext(a, b) && a.title === b.title && instantKey(a.updatedAt) === instantKey(b.updatedAt)
  );
}
export function exactRename(base: Highlight, receipt: Highlight, title: string): boolean {
  const before = instantKey(base.updatedAt),
    after = instantKey(receipt.updatedAt);
  return Boolean(
    before && after && after >= before && sameContext(base, receipt) && receipt.title === title,
  );
}
export function confirmedRename(receipt: Highlight, durable: Highlight): boolean {
  return (
    sameContext(receipt, durable) &&
    receipt.title === durable.title &&
    samePersistedTransitionTime(receipt.updatedAt, durable.updatedAt)
  );
}
