import { describe, expect, it } from 'vitest';
import {
  BROWSE_PARAMS,
  BROWSE_STATES,
  BROWSE_TYPES,
  EMPTY_FILTERS,
  browseFromParams,
  browseHref,
  browsePermissionFor,
  browseQuery,
  browseTypeLabel,
  caseHref,
  foldJustification,
  hasFilters,
  isBrowseType,
  lookupHref,
  type BrowseFilters,
  type BrowseType,
} from './content-browse';

const AUTHOR = '0190a5e2-7c1d-7b3a-9f10-2b3c4d5e6f70';
const REASON = 'Sweeping new posts for the spam wave in ticket 5120.';

function params(result: ReturnType<typeof browseQuery>): URLSearchParams {
  if (!('query' in result)) {
    throw new Error(`expected a query, got ${result.error}`);
  }
  return new URLSearchParams(result.query);
}

function withFilters(overrides: Partial<BrowseFilters>): BrowseFilters {
  return { ...EMPTY_FILTERS, ...overrides };
}

describe('browse types', () => {
  it('lists the six browsable types in tab order, each with states and a label', () => {
    expect(BROWSE_TYPES).toEqual(['POST', 'COMMENT', 'SHORT_VIDEO', 'STORY', 'PAGE', 'COMMUNITY']);
    for (const type of BROWSE_TYPES) {
      expect(BROWSE_STATES[type].length).toBeGreaterThan(0);
      expect(BROWSE_STATES[type]).toContain('DELETED');
      expect(browseTypeLabel(type)).not.toBe('');
    }
    expect(browseTypeLabel('COMMUNITY')).toBe('Groups');
  });

  it('accepts only browsable types; lookup-only and message types are not', () => {
    expect(isBrowseType('POST')).toBe(true);
    for (const value of ['PROFILE', 'MEDIA', 'MESSAGE', 'post', '', null, undefined]) {
      expect(isBrowseType(value)).toBe(false);
    }
  });

  it('names the extra staff read for pages and communities', () => {
    expect(browsePermissionFor('POST')).toBe('posts:post:read:case');
    expect(browsePermissionFor('PAGE')).toContain('pages:page:read');
    expect(browsePermissionFor('COMMUNITY')).toContain('communities:community:read');
  });
});

describe('browseQuery', () => {
  it('sends only the limit when nothing is filtered', () => {
    const query = params(browseQuery('POST', EMPTY_FILTERS, null));
    expect([...query.keys()]).toEqual(['limit']);
    expect(query.get('limit')).toBe('25');
  });

  it('maps every filter to the server parameter', () => {
    const query = params(
      browseQuery(
        'COMMENT',
        withFilters({
          state: 'HELD',
          openCase: 'yes',
          labelled: 'no',
          authorId: ` ${AUTHOR} `,
          from: '2026-03-01',
          to: '2026-03-31',
        }),
        'opaque-cursor',
        10,
      ),
    );
    expect(query.get('state')).toBe('HELD');
    expect(query.get('hasOpenCase')).toBe('true');
    expect(query.get('labelled')).toBe('false');
    expect(query.get('authorId')).toBe(AUTHOR);
    expect(query.get('since')).toBe('2026-03-01T00:00:00Z');
    // The "to" day is inclusive in the form and the server's `until` is exclusive: the next midnight.
    expect(query.get('until')).toBe('2026-04-01T00:00:00Z');
    expect(query.get('cursor')).toBe('opaque-cursor');
    expect(query.get('limit')).toBe('10');
  });

  it('rolls the end date over month and year boundaries, leap day included', () => {
    expect(params(browseQuery('POST', withFilters({ to: '2028-02-28' }), null)).get('until')).toBe(
      '2028-02-29T00:00:00Z',
    );
    expect(params(browseQuery('POST', withFilters({ to: '2026-12-31' }), null)).get('until')).toBe(
      '2027-01-01T00:00:00Z',
    );
  });

  it('allows a single-day range', () => {
    const query = params(
      browseQuery('STORY', withFilters({ from: '2026-05-05', to: '2026-05-05' }), null),
    );
    expect(query.get('since')).toBe('2026-05-05T00:00:00Z');
    expect(query.get('until')).toBe('2026-05-06T00:00:00Z');
  });

  it('refuses a state from another type, naming the field', () => {
    expect(browseQuery('STORY', withFilters({ state: 'PUBLISHED' }), null)).toMatchObject({
      field: 'state',
    });
    expect(browseQuery('POST', withFilters({ state: 'QUARANTINED' }), null)).toMatchObject({
      field: 'state',
    });
  });

  it('refuses a malformed author id and impossible or inverted dates', () => {
    expect(browseQuery('POST', withFilters({ authorId: 'sam' }), null)).toMatchObject({
      field: 'authorId',
    });
    expect(browseQuery('POST', withFilters({ from: '2026-02-30' }), null)).toMatchObject({
      field: 'from',
    });
    expect(browseQuery('POST', withFilters({ to: 'yesterday' }), null)).toMatchObject({
      field: 'to',
    });
    expect(
      browseQuery('POST', withFilters({ from: '2026-03-02', to: '2026-03-01' }), null),
    ).toMatchObject({ field: 'to' });
  });

  it('refuses a type it does not know', () => {
    expect(browseQuery('PROFILE' as BrowseType, EMPTY_FILTERS, null)).toMatchObject({
      field: 'type',
    });
  });

  it('clamps the limit to the server range', () => {
    expect(params(browseQuery('POST', EMPTY_FILTERS, null, 0)).get('limit')).toBe('1');
    expect(params(browseQuery('POST', EMPTY_FILTERS, null, 500)).get('limit')).toBe('100');
  });

  it('drops an empty cursor', () => {
    expect(params(browseQuery('POST', EMPTY_FILTERS, '')).has('cursor')).toBe(false);
  });
});

describe('foldJustification', () => {
  it('folds whitespace to one line', () => {
    expect(foldJustification(`  ${REASON.replace(' ', '\n\t ')}  `)).toEqual({ value: REASON });
  });

  it('refuses short, long and non-ASCII reasons', () => {
    expect(foldJustification('too short')).toHaveProperty('error');
    expect(foldJustification('x'.repeat(501))).toHaveProperty('error');
    expect(foldJustification(`${REASON} — with a dash`)).toHaveProperty('error');
  });

  it('accepts exactly the minimum length', () => {
    expect(foldJustification('a'.repeat(20))).toEqual({ value: 'a'.repeat(20) });
  });
});

describe('row links', () => {
  const row = {
    targetType: 'SHORT_VIDEO' as const,
    targetId: '0190a5e2-0000-7000-8000-000000000001',
    caseTarget: { type: 'POST', id: '0190a5e2-0000-7000-8000-000000000002' },
    openCase: null,
  };

  it('opens the lookup on the row itself', () => {
    expect(lookupHref(row)).toBe(
      '/content?targetType=SHORT_VIDEO&targetId=0190a5e2-0000-7000-8000-000000000001',
    );
  });

  it('sends "case" to the open case, or to the case target (a video goes to its post)', () => {
    expect(caseHref(row)).toBe(
      '/content?targetType=POST&targetId=0190a5e2-0000-7000-8000-000000000002',
    );
    expect(caseHref({ ...row, openCase: { caseId: 'c-1', status: 'OPEN', severity: 3 } })).toBe(
      '/cases/c-1',
    );
  });
});

describe('URL state', () => {
  const full = withFilters({
    state: 'QUARANTINED',
    openCase: 'yes',
    labelled: 'no',
    authorId: AUTHOR,
    from: '2026-03-01',
    to: '2026-03-31',
  });
  it('round-trips a tab and every filter through the URL', () => {
    const href = browseHref('COMMUNITY', full);
    expect(href.startsWith('/content?')).toBe(true);
    const search = new URLSearchParams(href.slice('/content?'.length));
    expect(browseFromParams(Object.fromEntries(search))).toEqual({
      type: 'COMMUNITY',
      filters: full,
    });
  });
  it('never uses the lookup parameters, and omits empty filters', () => {
    const search = new URLSearchParams(browseHref('POST', EMPTY_FILTERS).split('?')[1]);
    expect([...search.keys()]).toEqual([BROWSE_PARAMS.type]);
    for (const name of Object.values(BROWSE_PARAMS)) {
      expect(['targetType', 'targetId', 'cursor']).not.toContain(name);
    }
  });
  it('uses an editable first-tab fallback but blocks invalid URL filters until explicit reset', () => {
    expect(
      browseFromParams({
        browse: 'MESSAGE',
        state: 'HELD',
        openCase: 'maybe',
        labelled: 'true',
        from: '2026-02-30',
        to: 'tomorrow',
        author: 'x'.repeat(65),
      }),
    ).toEqual({
      type: 'POST',
      filters: EMPTY_FILTERS,
      problem: 'This URL contains invalid browse filters. Reset them explicitly before browsing.',
    });
  });
  it('drops a state from another type but keeps a malformed author id for the form to flag', () => {
    const { type, filters, problem } = browseFromParams({
      browse: 'STORY',
      state: 'PUBLISHED',
      author: 'sam',
    });
    expect(type).toBe('STORY');
    expect(problem).toContain('Reset them explicitly');
    expect(filters.state).toBe('');
    expect(filters.authorId).toBe('sam');
    expect(browseQuery(type, filters, null)).toMatchObject({ field: 'authorId' });
  });
});
describe('hasFilters', () => {
  it('is false for the empty set and for whitespace, true for any value', () => {
    expect(hasFilters(EMPTY_FILTERS)).toBe(false);
    expect(hasFilters(withFilters({ authorId: '   ' }))).toBe(false);
    expect(hasFilters(withFilters({ labelled: 'no' }))).toBe(true);
  });
});
