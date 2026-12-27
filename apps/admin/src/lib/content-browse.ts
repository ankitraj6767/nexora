import { JUSTIFICATION_MIN, REASON_MAX } from './limits';
import { isoDate, isUuid } from './validate';

/**
 * The staff content browser's shapes and pure rules — `GET /api/v1/moderation/content/{type}`
 * (`ContentBrowseService`).
 *
 * Pure on purpose: the server action, the client component and the unit tests all use the same
 * validation, so a filter the form accepts is one the action sends and the server takes.
 */

/** `ContentBrowseService.BROWSABLE`, in tab order. Accounts and media assets are lookup-only. */
export const BROWSE_TYPES = [
  'POST',
  'COMMENT',
  'SHORT_VIDEO',
  'STORY',
  'PAGE',
  'COMMUNITY',
] as const;
export type BrowseType = (typeof BROWSE_TYPES)[number];

/**
 * Each type's states, from the owning module's port (`PostStaffListing.STATES` and so on). A state
 * outside its type's list is a `400` from the server, so the form only offers these.
 */
export const BROWSE_STATES: Record<BrowseType, readonly string[]> = {
  POST: ['PUBLISHED', 'PENDING_APPROVAL', 'SCHEDULED', 'DRAFT', 'AWAITING_MEDIA', 'DELETED'],
  COMMENT: ['PUBLISHED', 'HELD', 'HIDDEN', 'DELETED'],
  SHORT_VIDEO: ['ACTIVE', 'DELETED'],
  STORY: ['ACTIVE', 'EXPIRED', 'ARCHIVED', 'DELETED'],
  PAGE: ['PUBLISHED', 'DRAFT', 'UNPUBLISHED', 'DELETED'],
  COMMUNITY: ['ACTIVE', 'QUARANTINED', 'DELETED'],
};

/** Rows per page. The server's default; its ceiling is 100. */
export const BROWSE_PAGE_SIZE = 25;

/** A three-way filter: either way, or only rows with / without the fact. */
export type TriState = '' | 'yes' | 'no';

/**
 * The filter bar's values as the form holds them. Dates are `YYYY-MM-DD` from `<input type="date">`
 * and both ends are inclusive days in UTC; `browseQuery` turns them into the server's instants.
 */
export interface BrowseFilters {
  state: string;
  openCase: TriState;
  labelled: TriState;
  authorId: string;
  from: string;
  to: string;
}

export function checkedBrowseFilters(raw: unknown): BrowseFilters | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const tri = (v: unknown): v is TriState => v === '' || v === 'yes' || v === 'no';
  if (
    typeof r.state !== 'string' ||
    !tri(r.openCase) ||
    !tri(r.labelled) ||
    typeof r.authorId !== 'string' ||
    typeof r.from !== 'string' ||
    typeof r.to !== 'string'
  )
    return null;
  return {
    state: r.state,
    openCase: r.openCase,
    labelled: r.labelled,
    authorId: r.authorId,
    from: r.from,
    to: r.to,
  };
}
export function validBrowseCursor(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(raw);
}
export const EMPTY_FILTERS: BrowseFilters = {
  state: '',
  openCase: '',
  labelled: '',
  authorId: '',
  from: '',
  to: '',
};

/** `ContentBrowseService.TargetRef`. */
export interface TargetRef {
  type: string;
  id: string;
}

/** `ContentBrowseService.ContentRow`. Metadata only: the server sends no body, caption or name. */
export interface ContentBrowseRow {
  targetType: BrowseType;
  targetId: string;
  ownerId: string | null;
  ownerHandle: string | null;
  createdAt: string;
  state: string;
  audience: string | null;
  kind: string | null;
  slug: string | null;
  context: TargetRef | null;
  /** What reports, cases and labels are keyed on: the row itself, except a short video's companion post. */
  caseTarget: TargetRef;
  labels: string[];
  reportCount: number;
  openCase: { caseId: string; status: string; severity: number } | null;
}

/** `ContentBrowseService.ContentPage`. */
export interface ContentBrowsePage {
  targetType: BrowseType;
  items: ContentBrowseRow[];
  nextCursor: string | null;
  /** Rows the owning module returned for this page, matched or not. */
  scanned: number;
  /** A moderation-side filter used its scan budget before the page filled; more may follow. */
  scanLimited: boolean;
}

export function isBrowseType(value: string | undefined | null): value is BrowseType {
  return typeof value === 'string' && (BROWSE_TYPES as readonly string[]).includes(value);
}

/** The tab label for a type. Brief §29 calls communities "groups"; the console names both. */
export function browseTypeLabel(type: BrowseType): string {
  switch (type) {
    case 'POST':
      return 'Posts';
    case 'COMMENT':
      return 'Comments';
    case 'SHORT_VIDEO':
      return 'Short videos';
    case 'STORY':
      return 'Stories';
    case 'PAGE':
      return 'Pages';
    case 'COMMUNITY':
      return 'Groups';
  }
}

/** The permission a type's list needs: the route's, plus a page's or community's staff read. */
export function browsePermissionFor(type: BrowseType): string {
  switch (type) {
    case 'PAGE':
      return 'posts:post:read:case and pages:page:read';
    case 'COMMUNITY':
      return 'posts:post:read:case and communities:community:read';
    default:
      return 'posts:post:read:case';
  }
}

/** The day after a `YYYY-MM-DD`, as the same format. The server's `until` is exclusive. */
function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * The query string for one page, or the first problem with the filters.
 *
 * `field` names the filter at fault so the form can point at it. The cursor is passed through as is:
 * it is signed by the server and bound to this exact filter set, so a changed filter with an old cursor
 * is a `400 INVALID_CURSOR` — callers drop the cursor whenever a filter changes.
 */
export function browseQuery(
  type: BrowseType,
  filters: BrowseFilters,
  cursor: string | null,
  limit = BROWSE_PAGE_SIZE,
): { query: string } | { error: string; field: keyof BrowseFilters | 'type' } {
  if (!isBrowseType(type)) {
    return { error: 'Choose a content type to browse.', field: 'type' };
  }
  const search = new URLSearchParams();
  if (!checkedBrowseFilters(filters))
    return {
      error: 'The selected filters are invalid. Review them before browsing.',
      field: 'type',
    };
  if (cursor && !validBrowseCursor(cursor))
    return {
      error: 'The selected page cursor is invalid. Start again with the first page.',
      field: 'type',
    };
  if (filters.state !== '') {
    if (!BROWSE_STATES[type].includes(filters.state)) {
      return { error: 'Choose a state from the list for this type.', field: 'state' };
    }
    search.set('state', filters.state);
  }
  if (filters.openCase !== '') {
    search.set('hasOpenCase', String(filters.openCase === 'yes'));
  }
  if (filters.labelled !== '') {
    search.set('labelled', String(filters.labelled === 'yes'));
  }
  const author = filters.authorId.trim();
  if (author !== '') {
    if (!isUuid(author)) {
      return { error: 'The author id must be an account id (a UUID).', field: 'authorId' };
    }
    search.set('authorId', author);
  }
  let from: string | null = null;
  if (filters.from !== '') {
    from = isoDate(filters.from);
    if (!from) {
      return { error: 'The start date is not a valid date.', field: 'from' };
    }
    search.set('since', `${from}T00:00:00Z`);
  }
  if (filters.to !== '') {
    const to = isoDate(filters.to);
    if (!to) {
      return { error: 'The end date is not a valid date.', field: 'to' };
    }
    if (from !== null && to < from) {
      return { error: 'The end date must be on or after the start date.', field: 'to' };
    }
    search.set('until', `${nextDay(to)}T00:00:00Z`);
  }
  if (cursor) {
    search.set('cursor', cursor);
  }
  search.set('limit', String(Math.min(Math.max(Math.trunc(limit), 1), 100)));
  return { query: search.toString() };
}

/**
 * A justification folded for the `X-Nexora-Justification` header, or why it cannot be sent.
 *
 * The same rules as the snapshot read: one line (a header cannot carry a break), at least
 * `JUSTIFICATION_MIN` characters, at most `REASON_MAX`, printable ASCII only — `fetch` rejects anything
 * else before the request leaves, which would surface as "could not reach the API".
 */
export function foldJustification(raw: string): { value: string } | { error: string } {
  if (typeof raw !== 'string') return { error: 'Write a valid justification before browsing.' };
  const folded = raw.replace(/\s+/g, ' ').trim();
  if (folded.length < JUSTIFICATION_MIN) {
    return {
      error: `Write at least ${JUSTIFICATION_MIN} characters explaining why. This is recorded against your account.`,
    };
  }
  if (folded.length > REASON_MAX) {
    return { error: `The justification can be at most ${REASON_MAX} characters.` };
  }
  if (!/^[\x20-\x7E]+$/.test(folded)) {
    return {
      error:
        'Use plain ASCII characters in the justification. It is sent as a request header, which cannot carry other characters.',
    };
  }
  return { value: folded };
}

/** The content lookup for a row: the audited snapshot read, the cases about it and "open a case". */
export function lookupHref(row: Pick<ContentBrowseRow, 'targetType' | 'targetId'>): string {
  return `/content?${new URLSearchParams({ targetType: row.targetType, targetId: row.targetId })}`;
}

/**
 * Where "case" goes for a row: the newest open case when there is one, otherwise the lookup of the
 * row's case target — for a short video its companion post, which is what a case is opened on.
 */
export function caseHref(row: Pick<ContentBrowseRow, 'openCase' | 'caseTarget'>): string {
  if (row.openCase) {
    return `/cases/${encodeURIComponent(row.openCase.caseId)}`;
  }
  return `/content?${new URLSearchParams({ targetType: row.caseTarget.type, targetId: row.caseTarget.id })}`;
}

/**
 * The browser's URL parameters. Distinct from the lookup's `targetType` / `targetId` / `cursor`, so a
 * browse URL never selects a lookup target and the lookup's case pager never reads a browse filter.
 *
 * Only the tab and the filters go in the URL — never the justification (it would sit in history and access
 * logs) and never a cursor (it is bound to the filters and expires after an hour). A shared or reloaded
 * browse URL therefore restores the form, and nothing is read until a reason is written.
 */
export const BROWSE_PARAMS = {
  type: 'browse',
  state: 'state',
  openCase: 'openCase',
  labelled: 'labelled',
  authorId: 'author',
  from: 'from',
  to: 'to',
} as const;

/** Longer than any UUID; anything longer in the URL is junk and is dropped rather than echoed into the form. */
const AUTHOR_PARAM_MAX = 64;

function triOf(value: string | undefined): TriState {
  return value === 'yes' || value === 'no' ? value : '';
}

/**
 * The tab and filters a URL asks for, keeping only values the form could have produced: an unknown type
 * is shown using the first tab as an editable fallback, but any discarded invalid value blocks browsing
 * until the reviewer explicitly resets the filters. Invalid typed author IDs are retained for validation.
 */
export function browseFromParams(params: Record<string, string | undefined>): {
  type: BrowseType;
  filters: BrowseFilters;
  problem?: string;
} {
  const rawType = params[BROWSE_PARAMS.type];
  const type: BrowseType = isBrowseType(rawType) ? rawType : 'POST';
  const state = params[BROWSE_PARAMS.state] ?? '';
  const author = (params[BROWSE_PARAMS.authorId] ?? '').trim();
  const invalid =
    (rawType !== undefined && !isBrowseType(rawType)) ||
    (state !== '' && !BROWSE_STATES[type].includes(state)) ||
    [params[BROWSE_PARAMS.openCase], params[BROWSE_PARAMS.labelled]].some(
      (v) => v !== undefined && v !== '' && v !== 'yes' && v !== 'no',
    ) ||
    [params[BROWSE_PARAMS.from], params[BROWSE_PARAMS.to]].some(
      (v) => v !== undefined && v !== '' && isoDate(v) === null,
    ) ||
    author.length > AUTHOR_PARAM_MAX;
  return {
    ...(invalid
      ? {
          problem:
            'This URL contains invalid browse filters. Reset them explicitly before browsing.',
        }
      : {}),
    type,
    filters: {
      state: BROWSE_STATES[type].includes(state) ? state : '',
      openCase: triOf(params[BROWSE_PARAMS.openCase]),
      labelled: triOf(params[BROWSE_PARAMS.labelled]),
      authorId: author.length <= AUTHOR_PARAM_MAX ? author : '',
      from: isoDate(params[BROWSE_PARAMS.from]) ?? '',
      to: isoDate(params[BROWSE_PARAMS.to]) ?? '',
    },
  };
}

/** The `/content` URL for a tab and filter set: the inverse of `browseFromParams`, empty values omitted. */
export function browseHref(type: BrowseType, filters: BrowseFilters): string {
  const search = new URLSearchParams({ [BROWSE_PARAMS.type]: type });
  for (const key of Object.keys(BROWSE_PARAMS) as (keyof typeof BROWSE_PARAMS)[]) {
    if (key === 'type') {
      continue;
    }
    const value = filters[key].trim();
    if (value !== '') {
      search.set(BROWSE_PARAMS[key], value);
    }
  }
  return `/content?${search}`;
}

/** Whether any filter narrows the list, for the empty state's wording. */
export function hasFilters(filters: BrowseFilters): boolean {
  const values: string[] = [
    filters.state,
    filters.openCase,
    filters.labelled,
    filters.authorId,
    filters.from,
    filters.to,
  ];
  return values.some((value) => value.trim() !== '');
}
