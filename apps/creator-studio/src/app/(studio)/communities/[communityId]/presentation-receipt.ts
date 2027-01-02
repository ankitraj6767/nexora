import { isUuid } from '../../content/post-receipt';

export const PRESENTATION_LIMITS = { name: 120, description: 2000, category: 48 } as const;
export type PresentationField = keyof typeof PRESENTATION_LIMITS;
export type PresentationValues = Record<PresentationField, string>;
export const PRESENTATION_FIELDS = Object.keys(PRESENTATION_LIMITS) as PresentationField[];
export interface CommunityPresentation {
  id: string;
  ownerId: string;
  slug: string;
  values: PresentationValues;
}

function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function values(raw: unknown): PresentationValues | null {
  const item = object(raw);
  if (
    !item ||
    !isNativeCommunityName(item.name) ||
    (item.description != null && typeof item.description !== 'string') ||
    (item.category != null && typeof item.category !== 'string')
  )
    return null;
  return { name: item.name, description: item.description ?? '', category: item.category ?? '' };
}
/** Only an exact current owner receipt can seed this form. Other management remains independent. */
export function checkedPresentation(
  raw: unknown,
  communityId: string,
  actor: string,
): CommunityPresentation | null {
  const c = object(raw);
  if (
    !c ||
    !isUuid(communityId) ||
    !isUuid(actor) ||
    !isUuid(c.id) ||
    c.id.toLowerCase() !== communityId.toLowerCase() ||
    !isUuid(c.ownerId) ||
    c.ownerId.toLowerCase() !== actor.toLowerCase() ||
    c.viewerRole !== 'OWNER' ||
    c.viewerBanned !== false ||
    c.viewerRequestPending !== false ||
    c.canRead !== true ||
    typeof c.slug !== 'string' ||
    !c.slug.trim()
  )
    return null;
  const text = values(c);
  return text ? { id: c.id, ownerId: c.ownerId, slug: c.slug, values: text } : null;
}
export function validPresentationBase(raw: unknown): raw is CommunityPresentation {
  const r = object(raw),
    text = object(r?.values);
  return Boolean(
    r &&
      isUuid(r.id) &&
      isUuid(r.ownerId) &&
      typeof r.slug === 'string' &&
      r.slug.trim() &&
      text &&
      PRESENTATION_FIELDS.every((field) => typeof text[field] === 'string') &&
      isNativeCommunityName(text.name),
  );
}
export function samePresentation(a: CommunityPresentation, b: CommunityPresentation): boolean {
  return a.id === b.id && a.ownerId === b.ownerId && a.slug === b.slug;
}
// Match native Java String.trim() without discarding non-ASCII text.
function nativeTrim(value: string): string {
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}
/** Java 21 Character.isWhitespace, as used by the native String.isBlank name check.
 * Non-breaking spaces (U+00A0, U+2007, U+202F) are valid native name text.
 */
function javaWhitespace(code: number): boolean {
  return (
    (code >= 0x9 && code <= 0xd) ||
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
export function isNativeCommunityName(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    [...nativeTrim(raw)].some((character) => !javaWhitespace(character.codePointAt(0) ?? 0))
  );
}
/** Native non-breaking-only names stay unchanged in forms, with a navigable display label. */
export function communityDisplayName(name: string, slug: string): string {
  return name.trim() ? name : `c/${slug}`;
}
export function presentationChanges(
  base: CommunityPresentation,
  draft: PresentationValues,
): Partial<PresentationValues> {
  const changes: Partial<PresentationValues> = {};
  for (const field of PRESENTATION_FIELDS) {
    const value = nativeTrim(draft[field]);
    if (value !== base.values[field]) changes[field] = value;
  }
  return changes;
}
export function matchesPresentation(
  base: CommunityPresentation,
  changes: Partial<PresentationValues>,
  current: CommunityPresentation,
  applied: boolean,
): boolean {
  return (
    samePresentation(base, current) &&
    PRESENTATION_FIELDS.every(
      (field) =>
        changes[field] === undefined ||
        current.values[field] === (applied ? changes[field] : base.values[field]),
    )
  );
}
