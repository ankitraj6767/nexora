import {
  BROWSE_PAGE_SIZE,
  BROWSE_STATES,
  browseQuery,
  validBrowseCursor,
  type BrowseType,
  type BrowseFilters,
  type ContentBrowsePage,
  type ContentBrowseRow,
  type TargetRef,
} from '@/lib/content-browse';
import { isUuid } from '@/lib/validate';

const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647;
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
const audiences = new Set(['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM']);
const communityVisibilities = new Set(['PUBLIC', 'RESTRICTED', 'PRIVATE']);
const postKinds = new Set([
  'TEXT',
  'IMAGE',
  'GALLERY',
  'VIDEO',
  'GIF',
  'POLL',
  'LINK',
  'REPOST',
  'QUOTE',
  'SHORT_VIDEO',
]);
const storyKinds = new Set(['PHOTO', 'VIDEO', 'TEXT']);
const labels = new Set(['SENSITIVE', 'AGE_RESTRICTED', 'GEO_BLOCKED', 'REMOVED', 'PENDING_REVIEW']);
const openStatuses = new Set(['OPEN', 'IN_REVIEW', 'REOPENED']);
const handle = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_.]{1,32}$/.test(v);
const slug = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(v);
function ref(raw: unknown): TargetRef | null {
  const r = object(raw);
  return r && typeof r.type === 'string' && uuid(r.id) ? { type: r.type, id: r.id } : null;
}
export function checkedContentBrowsePage(
  raw: unknown,
  type: BrowseType,
  f: BrowseFilters,
  cursor: string | null,
): ContentBrowsePage | null {
  const built = browseQuery(type, f, cursor);
  if ('error' in built) return null;
  const q = new URLSearchParams(built.query),
    page = object(raw);
  const moderationFiltered = f.openCase !== '' || f.labelled !== '';
  const budget = moderationFiltered ? 500 : BROWSE_PAGE_SIZE + 1;
  if (
    page?.targetType !== type ||
    !Array.isArray(page.items) ||
    page.items.length > BROWSE_PAGE_SIZE ||
    !count(page.scanned) ||
    page.scanned < page.items.length ||
    page.scanned > budget ||
    typeof page.scanLimited !== 'boolean' ||
    (page.nextCursor != null &&
      (!validBrowseCursor(page.nextCursor) || page.nextCursor === cursor)) ||
    (page.scanLimited &&
      (!moderationFiltered || page.scanned !== 500 || page.nextCursor == null)) ||
    (!page.scanLimited &&
      page.nextCursor != null &&
      (page.items.length !== BROWSE_PAGE_SIZE || page.scanned <= BROWSE_PAGE_SIZE)) ||
    (!moderationFiltered && page.scanned !== page.items.length + (page.nextCursor != null ? 1 : 0))
  )
    return null;
  const items: ContentBrowseRow[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  const since = instant(q.get('since')),
    until = instant(q.get('until'));
  for (const value of page.items as unknown[]) {
    const r = object(value),
      at = instant(r?.createdAt),
      context = ref(r?.context),
      caseTarget = ref(r?.caseTarget);
    if (
      r?.targetType !== type ||
      !uuid(r.targetId) ||
      seen.has(r.targetId.toLowerCase()) ||
      (r.ownerId != null && !uuid(r.ownerId)) ||
      (r.ownerHandle != null && (!handle(r.ownerHandle) || !uuid(r.ownerId))) ||
      !at ||
      typeof r.createdAt !== 'string' ||
      typeof r.state !== 'string' ||
      !BROWSE_STATES[type].includes(r.state) ||
      (f.state !== '' && r.state !== f.state) ||
      (f.authorId.trim() !== '' && (!uuid(r.ownerId) || !same(r.ownerId, f.authorId.trim()))) ||
      (since !== null && at < since) ||
      (until !== null && at >= until) ||
      (r.context != null && !context) ||
      !caseTarget ||
      !Array.isArray(r.labels) ||
      r.labels.length > labels.size ||
      r.labels.some((l: unknown) => typeof l !== 'string' || !labels.has(l)) ||
      new Set(r.labels).size !== r.labels.length ||
      !count(r.reportCount)
    )
      return null;
    // Exact native per-type context and case target relationships. Only existing metadata may leave the action.
    if (type === 'POST') {
      if (
        typeof r.audience !== 'string' ||
        !audiences.has(r.audience) ||
        typeof r.kind !== 'string' ||
        !postKinds.has(r.kind) ||
        r.slug != null ||
        (context !== null && !['PAGE', 'COMMUNITY'].includes(context.type))
      )
        return null;
    } else if (type === 'COMMENT') {
      if (
        r.audience != null ||
        typeof r.kind !== 'string' ||
        !['TOP_LEVEL', 'REPLY'].includes(r.kind) ||
        r.slug != null ||
        context?.type !== 'POST'
      )
        return null;
    } else if (type === 'SHORT_VIDEO') {
      if (
        typeof r.audience !== 'string' ||
        !audiences.has(r.audience) ||
        r.kind != null ||
        r.slug != null ||
        (context !== null && context.type !== 'POST')
      )
        return null;
    } else if (type === 'STORY') {
      if (
        typeof r.audience !== 'string' ||
        !audiences.has(r.audience) ||
        typeof r.kind !== 'string' ||
        !storyKinds.has(r.kind) ||
        r.slug != null ||
        context !== null
      )
        return null;
    } else if (type === 'PAGE') {
      if (
        r.audience != null ||
        (r.kind != null && r.kind !== 'VERIFIED') ||
        !slug(r.slug) ||
        context !== null
      )
        return null;
    } else if (
      typeof r.audience !== 'string' ||
      !communityVisibilities.has(r.audience) ||
      r.kind != null ||
      !slug(r.slug) ||
      context !== null
    )
      return null;
    const expected =
      type === 'SHORT_VIDEO' && context !== null ? context : { type, id: r.targetId };
    if (caseTarget.type !== expected.type || !same(caseTarget.id, expected.id)) return null;
    const c = object(r.openCase);
    let openCase: ContentBrowseRow['openCase'] = null;
    if (r.openCase != null) {
      if (
        !c ||
        !uuid(c.caseId) ||
        typeof c.status !== 'string' ||
        !openStatuses.has(c.status) ||
        !count(c.severity) ||
        c.severity < 1 ||
        c.severity > 5
      )
        return null;
      openCase = { caseId: c.caseId, status: c.status, severity: c.severity };
    }
    if (
      (f.openCase !== '' && (f.openCase === 'yes') !== (openCase !== null)) ||
      (f.labelled !== '' && (f.labelled === 'yes') !== r.labels.length > 0)
    )
      return null;
    const key = at + r.targetId.toLowerCase();
    if (prior !== null && key >= prior) return null;
    prior = key;
    seen.add(r.targetId.toLowerCase());
    items.push({
      targetType: type,
      targetId: r.targetId,
      ownerId: uuid(r.ownerId) ? r.ownerId : null,
      ownerHandle: handle(r.ownerHandle) ? r.ownerHandle : null,
      createdAt: r.createdAt,
      state: r.state,
      audience: typeof r.audience === 'string' ? r.audience : null,
      kind: typeof r.kind === 'string' ? r.kind : null,
      slug: slug(r.slug) ? r.slug : null,
      context,
      caseTarget,
      labels: r.labels as string[],
      reportCount: r.reportCount,
      openCase,
    });
  }
  return {
    targetType: type,
    items,
    nextCursor: validBrowseCursor(page.nextCursor) ? page.nextCursor : null,
    scanned: page.scanned,
    scanLimited: page.scanLimited,
  };
}
