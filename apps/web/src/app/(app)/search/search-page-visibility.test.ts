import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as apiModule from '@/lib/api';
import * as searchOrigin from '@/lib/search-origin';
import * as searchParams from '@/lib/search-params';
import * as format from '@/lib/format';
import * as communities from '@/lib/communities';
import * as hashtags from '@/lib/hashtags';
import { isUuid } from '@/lib/analytics/catalogue';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import * as recent from './search-recent';
import * as hitVisibility from './search-hit-visibility';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const target = '22222222-2222-4222-8222-222222222222';
const raw = {
  id: target,
  type: 'COMMUNITY',
  title: 'Stale private label',
  snippet: 'Stale private detail',
  matchedTerms: [],
  verified: false,
  popularity: 2,
};
const result = { results: [raw], hasMore: false, degraded: false };
const t = createTranslator('en', en);
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type PageModule = typeof import('./page');
async function render(
  params: searchParams.RawSearchParams = { q: 'fixture' },
  locale: 'en' | 'hi' = 'en',
) {
  const local = createTranslator(locale, locale === 'en' ? en : hi, en);
  const target = {} as PageModule;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({
        children,
        prefetch,
        ...props
      }: {
        children?: ReactNode;
        href: string;
        prefetch?: boolean;
      }) =>
        createElement(
          'a',
          {
            ...props,
            'data-fixture-next-link': 'true',
            'data-fixture-prefetch': prefetch === false ? 'false' : undefined,
          },
          children,
        ),
    },
    '@/lib/api': apiModule,
    '@/lib/search-origin': searchOrigin,
    '@/lib/search-params': searchParams,
    '@/lib/format': format,
    '@/lib/communities': communities,
    '@/lib/hashtags': hashtags,
    '@/i18n/server': {
      getT: () => Promise.resolve(local),
      getFormatLocale: () => Promise.resolve(locale),
    },
    '../Avatar': { Avatar: () => null },
    './SearchBox': { SearchBox: () => null },
    './ClearHistory': { RecentHistory: () => null },
    './search-recent': recent,
    './search-hit-visibility': hitVisibility,
    '@/app/_analytics/TrackEvent': {
      SearchResultClicks: ({ children }: { children?: ReactNode }) =>
        createElement(Fragment, null, children),
      TrackEvent: ({ properties }: { properties: { resultCount: number } }) =>
        jsx('span', { 'data-fixture-result-count': properties.resultCount }),
    },
    '@/lib/analytics/catalogue': { isUuid },
    '../events/EventCard': { EventCard: () => null },
  };
  (
    compileFunction(source, ['exports', 'require']) as (
      out: PageModule,
      req: (name: string) => unknown,
    ) => void
  )(target, (name) => {
    if (!(name in deps)) throw Error('Unexpected synthetic search page dependency');
    return deps[name];
  });
  return renderToStaticMarkup(await target.default({ searchParams: Promise.resolve(params) }));
}
beforeEach(() => vi.resetAllMocks());
it.each([403, 404])(
  'withheld community native gate %i removes title, ID, link and analytics row before visible count',
  async (status) => {
    vi.mocked(apiModule.api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new apiModule.ApiError(status, undefined, 'fixture'));
    const html = await render();
    expect(vi.mocked(apiModule.api).mock.calls).toEqual([
      ['/api/v1/users/me', recent.ownSearchScope],
      ['/api/v1/search?q=fixture&limit=25', recent.ownSearchScope],
      ['/api/v1/communities/' + target, recent.ownSearchScope],
    ]);
    expect(html).not.toContain('Stale private');
    expect(html).not.toContain(target);
    expect(html).not.toContain('data-track-id');
    expect(html).toContain('data-fixture-result-count="0"');
    expect(html).toContain(t('search.noResults', { query: 'fixture' }));
    expect(html).not.toContain(t('search.partial'));
  },
);
it('current dependency failure is partial and not false empty, opaque cursor unchanged', async () => {
  vi.mocked(apiModule.api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({ ...result, hasMore: true, nextCursor: 'opaque-native-cursor' })
    .mockRejectedValueOnce(new apiModule.ApiError(503, undefined, 'fixture'));
  const html = await render({ q: 'fixture', tab: 'posts' });
  expect(html).not.toContain('Stale private');
  expect(html).not.toContain(target);
  expect(html).toContain(t('search.partial'));
  expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
  expect(html).toContain('cursor=opaque-native-cursor');
});
it('missing current owner cannot run any native search or fake analytics/empty', async () => {
  vi.mocked(apiModule.api).mockRejectedValueOnce(new Error('unavailable'));
  const html = await render();
  expect(apiModule.api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', recent.ownSearchScope);
  expect(html).toContain(t('search.failed'));
  expect(html).not.toContain('data-fixture-result-count');
  expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
});

it('a wholly withheld first window preserves opaque continuation without false end', async () => {
  vi.mocked(apiModule.api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce({ ...result, hasMore: true, nextCursor: 'opaque-native-cursor' })
    .mockRejectedValueOnce(new apiModule.ApiError(404, undefined, 'fixture'));
  const html = await render({ q: 'fixture', tab: 'posts' });
  expect(html).not.toContain(target);
  expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
  expect(html).not.toContain(t('common.endOfList'));
  expect(html).toContain('cursor=opaque-native-cursor');
  expect(html).not.toContain(t('search.partial'));
});

const emptyHits = { results: [], hasMore: false, degraded: false };
function ordinarySearchResult(value: unknown = emptyHits) {
  vi.mocked(apiModule.api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(value);
}
const metaRead = [
  '/api/v1/meta/config',
  { anonymous: true, cache: 'no-store', expectedStatus: 200, noRetry: true, rejectRedirect: true },
] as const;
function ordinaryPeopleSearchResult(value: unknown = emptyHits, config: unknown = {}) {
  vi.mocked(apiModule.api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(value);
}
it.each(['people', 'creators'] as const)(
  'native %s verified/account-type filters keep q, origin and no cursor',
  async (tab) => {
    ordinaryPeopleSearchResult();
    const html = await render({
      q: 'fixture & query',
      tab,
      from: 'onboarding-people',
      verified: 'true',
      kind: 'business',
      cursor: 'stale-post-cursor',
    });
    const route = tab === 'people' ? 'users' : 'creators';
    expect(vi.mocked(apiModule.api).mock.calls).toEqual([
      ['/api/v1/users/me', recent.ownSearchScope],
      metaRead,
      [
        '/api/v1/search/' +
          route +
          '?' +
          new URLSearchParams({
            q: 'fixture & query',
            limit: '25',
            verified: 'true',
            kind: 'business',
          }).toString(),
        recent.ownSearchScope,
      ],
    ]);
    expect(html).toContain(t('search.filterAccountKind'));
    expect(html).toContain(t('search.verifiedOnly'));
    expect(html).toContain('name="verified"');
    expect(html).toContain('checked=""');
    expect(html).toContain('value="business" selected=""');
    expect(html).toContain('name="q" value="fixture &amp; query"');
    expect(html).toContain('name="from" value="onboarding-people"');
    expect(html).not.toContain('stale-post-cursor');
    const other = tab === 'people' ? 'creators' : 'people';
    const compatible = searchOrigin
      .searchPath(
        new URLSearchParams({
          q: 'fixture & query',
          tab: other,
          verified: 'true',
          kind: 'business',
        }),
        'onboarding-people',
      )
      .replaceAll('&', '&amp;');
    const clear = searchOrigin
      .searchPath(new URLSearchParams({ q: 'fixture & query', tab }), 'onboarding-people')
      .replaceAll('&', '&amp;');
    expect(html).toContain('href="' + compatible + '"');
    expect(html).toContain('href="' + clear + '"');
    expect(html).toContain(
      t('search.noResults', { query: 'fixture & query' }).replaceAll('&', '&amp;'),
    );
    expect(html).not.toContain('>' + t('search.moreResults') + '</a>');
  },
);
it.each(['people', 'creators'] as const)(
  'default %s is native unrestricted kind/verified (not unverified-only)',
  async (tab) => {
    ordinaryPeopleSearchResult();
    const html = await render({ q: 'fixture', tab, verified: 'false', kind: '' });
    const route = tab === 'people' ? 'users' : 'creators';
    expect(vi.mocked(apiModule.api).mock.calls[1]).toEqual(metaRead);
    expect(vi.mocked(apiModule.api).mock.calls[2]).toEqual([
      '/api/v1/search/' + route + '?q=fixture&limit=25',
      recent.ownSearchScope,
    ]);
    expect(html).toContain(
      t(tab === 'people' ? 'search.kindAnyPeople' : 'search.kindAnyProfessional'),
    );
    expect(html).not.toContain('checked=""');
    expect(html).not.toContain(t('search.clearFilters'));
  },
);
it.each([
  { verified: 'unverified' },
  { kind: 'personal' },
  { kind: 'creator,business' },
  { verified: 'true', kind: 'unknown' },
])('invalid people filter explicitly clears without native read %j', async (filters) => {
  const html = await render({ q: 'fixture', tab: 'people', ...filters });
  expect(apiModule.api).not.toHaveBeenCalled();
  expect(html).toContain(t('search.invalidPeopleFilters'));
  expect(html).toContain(t('search.clearFilters'));
  expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
  expect(html).toContain('href="/search?q=fixture&amp;tab=people"');
});
it.each([{ verified: ['true', 'false'] }, { kind: ['creator', 'business'] }])(
  'repeated account filters rejected by existing URL parser %j',
  async (filters) => {
    const html = await render({ q: 'fixture', tab: 'creators', ...filters });
    expect(apiModule.api).not.toHaveBeenCalled();
    expect(html).toContain(t('search.repeatedSettings'));
  },
);
it('switching to a post/video/event/other tab never carries people filters into native query or controls', async () => {
  for (const tab of ['posts', 'videos', 'events', 'tags', 'top']) {
    vi.resetAllMocks();
    ordinarySearchResult(tab === 'events' ? { items: [], nextCursor: null } : emptyHits);
    const html = await render({
      q: 'fixture',
      tab,
      kind: 'creator',
      verified: 'true',
      since: '2026-12-01',
      sort: 'recent',
    });
    const native = vi.mocked(apiModule.api).mock.calls[1]?.[0];
    expect(native).not.toContain('kind=');
    expect(native).not.toContain('verified=');
    expect(html).not.toContain(t('search.filterAccountKind'));
    expect(html).toContain('href="/search?q=fixture&amp;tab=people"');
    expect(html).toContain('href="/search?q=fixture&amp;tab=creators"');
    if (tab === 'posts' || tab === 'videos') {
      expect(native).toContain('since=2026-12-01');
      expect(native).toContain('sort=recent');
    }
  }
});
it('native canonical people filter accepts current case-folded account kind and retains native bounded more hint', async () => {
  ordinaryPeopleSearchResult({
    ...emptyHits,
    hasMore: true,
    results: Array.from({ length: 25 }, (_, i) => ({
      id: '22222222-2222-4222-8222-' + String(i).padStart(12, '0'),
      type: 'USER',
      handle: 'fixture' + i,
      title: 'Fixture creator ' + i,
      accountKind: 'CREATOR',
      verified: true,
      popularity: 0,
      matchedTerms: [],
    })),
  });
  const html = await render({ q: 'fixture', tab: 'creators', kind: ' CREATOR ' });
  expect(vi.mocked(apiModule.api).mock.calls[1]).toEqual(metaRead);
  expect(vi.mocked(apiModule.api).mock.calls[2]).toEqual([
    '/api/v1/search/creators?q=fixture&limit=25&kind=creator',
    recent.ownSearchScope,
  ]);
  expect(html).toContain(t('search.moreExist'));
  expect(html).toContain('Fixture creator 24');
  expect(html).toContain('data-fixture-result-count="25"');
  expect(html).not.toContain('>' + t('search.moreResults') + '</a>');
});

const snapshotHit = {
  id: target,
  type: 'USER',
  handle: 'fixture_person',
  title: 'Fixture Person',
  verified: true,
  popularity: 1,
  matchedTerms: ['fixture'],
  accountKind: 'CREATOR',
};
const optIn = { capabilities: { peopleSearchContinuation: true } };
const snapshot = (results: unknown[], nextCursor: string | null, continuation: string) => ({
  results,
  nextCursor,
  continuation,
});
const encodedHref = (params: Record<string, string>, origin?: 'onboarding-people') =>
  searchOrigin.searchPath(new URLSearchParams(params), origin).replaceAll('&', '&amp;');

it.each(['people', 'creators'] as const)(
  'starts exact native %s snapshot only on explicit true and retains opaque next, origin and filters',
  async (tab) => {
    const token = 'opaque+/?future-token=';
    ordinaryPeopleSearchResult(snapshot([snapshotHit], token, 'MORE'), optIn);
    const html = await render({
      q: 'fixture & query',
      tab,
      verified: 'true',
      kind: 'creator',
      from: 'onboarding-people',
      cursor: 'legacy-other-position',
    });
    const path = tab === 'people' ? '/api/v1/search/users/page' : '/api/v1/search/creators/page';
    expect(apiModule.api).toHaveBeenCalledTimes(3);
    expect(vi.mocked(apiModule.api).mock.calls).toEqual([
      ['/api/v1/users/me', recent.ownSearchScope],
      metaRead,
      [
        `${path}?` +
          new URLSearchParams({
            q: 'fixture & query',
            limit: '25',
            verified: 'true',
            kind: 'creator',
          }).toString(),
        recent.ownSearchScope,
      ],
    ]);
    expect(html).toContain(snapshotHit.title);
    expect(html).toContain('data-fixture-result-count="1"');
    expect(html).toContain(
      'href="' +
        encodedHref(
          { q: 'fixture & query', tab, verified: 'true', kind: 'creator', peopleCursor: token },
          'onboarding-people',
        ) +
        '"',
    );
    const nextHref = encodedHref(
      { q: 'fixture & query', tab, verified: 'true', kind: 'creator', peopleCursor: token },
      'onboarding-people',
    );
    const exactAnchor = html
      .match(/<a[^>]*>/g)
      ?.find((tag) => tag.includes('href="' + nextHref + '"'));
    expect(exactAnchor).toBeDefined();
    expect(exactAnchor).not.toContain('data-fixture-next-link');
    expect(html).not.toContain('legacy-other-position');
    expect(html).not.toContain(t('search.moreExist'));
  },
);

it.each([{}, { capabilities: {} }, { capabilities: { peopleSearchContinuation: false } }])(
  'keeps legacy bounded results only on explicit absent/off capability %j',
  async (config) => {
    ordinaryPeopleSearchResult(
      { ...emptyHits, hasMore: true, nextCursor: 'never-an-advanced-cursor' },
      config,
    );
    const html = await render({ q: 'fixture', tab: 'people' });
    expect(vi.mocked(apiModule.api).mock.calls).toEqual([
      ['/api/v1/users/me', recent.ownSearchScope],
      metaRead,
      ['/api/v1/search/users?q=fixture&limit=25', recent.ownSearchScope],
    ]);
    expect(html).toContain(t('search.moreExist'));
    expect(html).not.toContain('peopleCursor=');
  },
);

it.each([
  null,
  [],
  { capabilities: null },
  { capabilities: [] },
  { capabilities: 'invalid' },
  { capabilities: { peopleSearchContinuation: null } },
  { capabilities: { peopleSearchContinuation: 'true' } },
  { capabilities: { peopleSearchContinuation: 1 } },
])('fails closed on malformed capability without any result read %j', async (config) => {
  vi.mocked(apiModule.api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(config);
  const html = await render({ q: 'fixture', tab: 'people' });
  expect(vi.mocked(apiModule.api).mock.calls).toEqual([
    ['/api/v1/users/me', recent.ownSearchScope],
    metaRead,
  ]);
  expect(html).toContain(t('search.failed'));
  expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
  expect(html).not.toContain('data-fixture-result-count');
});

it('unavailable meta on first read never downgrades to legacy', async () => {
  vi.mocked(apiModule.api)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(new Error('Unavailable synthetic meta'));
  const html = await render({ q: 'fixture', tab: 'creators' });
  expect(vi.mocked(apiModule.api).mock.calls).toEqual([
    ['/api/v1/users/me', recent.ownSearchScope],
    metaRead,
  ]);
  expect(html).toContain(t('search.failed'));
  expect(html).toContain(t('common.retry'));
  expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
});

it.each(['en', 'hi'] as const)(
  'empty current snapshot with MORE still offers exact continuation in %s, no new analytics or capability read',
  async (locale) => {
    const current = 'already-started+/?token';
    const next = 'next+/?token';
    vi.mocked(apiModule.api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(snapshot([], next, 'MORE'));
    const html = await render(
      {
        q: 'fixture',
        tab: 'creators',
        kind: 'creator',
        verified: 'true',
        peopleCursor: current,
        from: 'onboarding-people',
      },
      locale,
    );
    const local = createTranslator(locale, locale === 'en' ? en : hi, en);
    expect(vi.mocked(apiModule.api).mock.calls).toEqual([
      ['/api/v1/users/me', recent.ownSearchScope],
      [
        '/api/v1/search/creators/page?' +
          new URLSearchParams({
            q: 'fixture',
            limit: '25',
            verified: 'true',
            kind: 'creator',
            cursor: current,
          }).toString(),
        recent.ownSearchScope,
      ],
    ]);
    expect(html).toContain(local('search.peoplePageEmpty'));
    expect(html).toContain(
      'href="' +
        encodedHref(
          { q: 'fixture', tab: 'creators', verified: 'true', kind: 'creator', peopleCursor: next },
          'onboarding-people',
        ) +
        '"',
    );
    expect(html).toContain(
      'href="' +
        encodedHref(
          { q: 'fixture', tab: 'creators', verified: 'true', kind: 'creator' },
          'onboarding-people',
        ) +
        '"',
    );
    expect(html).not.toContain(local('search.noResults', { query: 'fixture' }));
    expect(html).not.toContain(local('common.endOfList'));
    expect(html).not.toContain('data-fixture-result-count');
    expect(html).not.toContain('name="peopleCursor"');
  },
);

it.each([{ results: [] }, { results: [snapshotHit] }])(
  'retained limit is never a false empty or exhaustion: %j',
  async ({ results }) => {
    ordinaryPeopleSearchResult(snapshot(results, null, 'RETAINED_LIMIT'), optIn);
    const html = await render({ q: 'fixture', tab: 'people' });
    expect(html).toContain(t('search.peopleRetainedLimit'));
    expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
    expect(html).not.toContain(t('common.endOfList'));
    expect(html).not.toContain('peopleCursor=');
  },
);

it('genuine native exhausted empty first page keeps existing empty result copy', async () => {
  ordinaryPeopleSearchResult(snapshot([], null, 'EXHAUSTED'), optIn);
  const html = await render({ q: 'fixture', tab: 'people' });
  expect(html).toContain(t('search.noResults', { query: 'fixture' }));
  expect(html).not.toContain(t('search.peopleRetainedLimit'));
  expect(html).not.toContain('peopleCursor=');
});

it.each([
  { tab: 'posts', peopleCursor: 'current' },
  { tab: 'people', peopleCursor: ' ' },
  { tab: 'people', peopleCursor: 'current', cursor: 'other' },
  { q: '', tab: 'creators', peopleCursor: 'current' },
  { tab: 'people', peopleCursor: ['a', 'b'] },
])('does not issue a read for invalid/repeated/mixed continuation %j', async (params) => {
  const html = await render({ q: 'fixture', ...params });
  expect(apiModule.api).not.toHaveBeenCalled();
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('peopleCursor=');
});

it('native invalid cursor offers exact same-filter first-page restart only, no fallback', async () => {
  const current = 'expired+/?token';
  vi.mocked(apiModule.api)
    .mockResolvedValueOnce({ userId: owner })
    .mockRejectedValueOnce(
      new apiModule.ApiError(
        400,
        { error: { code: 'INVALID_CURSOR', message: 'expired fixture' } },
        'expired',
      ),
    );
  const html = await render({
    q: 'fixture',
    tab: 'people',
    kind: 'business',
    verified: 'true',
    peopleCursor: current,
  });
  expect(vi.mocked(apiModule.api).mock.calls).toEqual([
    ['/api/v1/users/me', recent.ownSearchScope],
    [
      '/api/v1/search/users/page?' +
        new URLSearchParams({
          q: 'fixture',
          limit: '25',
          verified: 'true',
          kind: 'business',
          cursor: current,
        }).toString(),
      recent.ownSearchScope,
    ],
  ]);
  expect(html).toContain(t('search.peopleCursorInvalid'));
  expect(html).toContain(
    'href="' +
      encodedHref({ q: 'fixture', tab: 'people', verified: 'true', kind: 'business' }) +
      '"',
  );
  expect(html).not.toContain(t('common.retry'));
  expect(html).not.toContain('peopleCursor=');
});

it.each([429, 503])(
  'native unavailable/cap %i keeps explicit same-cursor retry only, no fallback',
  async (status) => {
    const current = 'current+/?token';
    vi.mocked(apiModule.api)
      .mockResolvedValueOnce({ userId: owner })
      .mockRejectedValueOnce(
        new apiModule.ApiError(status, undefined, 'Synthetic current read unavailable'),
      );
    const html = await render({
      q: 'fixture',
      tab: 'creators',
      verified: 'true',
      peopleCursor: current,
    });
    expect(apiModule.api).toHaveBeenCalledTimes(2);
    expect(vi.mocked(apiModule.api).mock.calls[1]?.[0]).toBe(
      '/api/v1/search/creators/page?' +
        new URLSearchParams({
          q: 'fixture',
          limit: '25',
          verified: 'true',
          cursor: current,
        }).toString(),
    );
    expect(html).toContain(t('common.retry'));
    expect(html).toContain(
      'href="' +
        encodedHref({ q: 'fixture', tab: 'creators', verified: 'true', peopleCursor: current }) +
        '"',
    );
    const retry = html.match(/<a[^>]*>/g)?.find((tag) =>
      tag.includes(
        'href="' +
          encodedHref({
            q: 'fixture',
            tab: 'creators',
            verified: 'true',
            peopleCursor: current,
          }) +
          '"',
      ),
    );
    expect(retry).toBeDefined();
    expect(retry).not.toContain('data-fixture-next-link');
    expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
    expect(html).not.toContain('data-fixture-result-count');
  },
);

it.each([
  { results: [] },
  snapshot([], null, 'MORE'),
  snapshot([], 'next', 'EXHAUSTED'),
  snapshot([], 'current', 'MORE'),
  snapshot([snapshotHit, snapshotHit], null, 'EXHAUSTED'),
  snapshot([{ ...snapshotHit, type: 'POST' }], null, 'EXHAUSTED'),
  snapshot([{ ...snapshotHit, handle: null }], null, 'EXHAUSTED'),
  snapshot([{ ...snapshotHit, handle: 'Invalid Handle' }], null, 'EXHAUSTED'),
])(
  'malformed exact native page stays unavailable with no rows or fabricated terminal %j',
  async (result) => {
    vi.mocked(apiModule.api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(result);
    const html = await render({ q: 'fixture', tab: 'people', peopleCursor: 'current' });
    expect(apiModule.api).toHaveBeenCalledTimes(2);
    expect(html).toContain(t('search.failed'));
    expect(html).not.toContain(snapshotHit.title);
    expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
    expect(html).not.toContain(t('common.endOfList'));
    expect(html).not.toContain('data-fixture-result-count');
  },
);

it('exact true first-page native failure does not fall back to legacy and offers explicit first-page retry', async () => {
  vi.mocked(apiModule.api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(optIn)
    .mockRejectedValueOnce(
      new apiModule.ApiError(503, undefined, 'Synthetic initial page unavailable'),
    );
  const html = await render({ q: 'fixture', tab: 'people', kind: 'business' });
  expect(vi.mocked(apiModule.api).mock.calls).toEqual([
    ['/api/v1/users/me', recent.ownSearchScope],
    metaRead,
    ['/api/v1/search/users/page?q=fixture&limit=25&kind=business', recent.ownSearchScope],
  ]);
  expect(html).toContain(t('common.retry'));
  expect(html).toContain(
    'href="' + encodedHref({ q: 'fixture', tab: 'people', kind: 'business' }) + '"',
  );
  expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
});

it('no current owner means no People capability, first-page query or established continuation read', async () => {
  for (const params of [
    { q: 'fixture', tab: 'people' },
    { q: 'fixture', tab: 'creators', peopleCursor: 'current' },
  ]) {
    vi.resetAllMocks();
    vi.mocked(apiModule.api).mockResolvedValueOnce({ userId: null });
    const html = await render(params);
    expect(apiModule.api).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/users/me',
      recent.ownSearchScope,
    );
    expect(html).toContain(t('search.failed'));
    expect(html).not.toContain('data-fixture-result-count');
  }
});

it.each([
  { params: { tab: 'people', verified: 'true' }, hit: { ...snapshotHit, verified: false } },
  { params: { tab: 'people', kind: 'business' }, hit: snapshotHit },
  {
    params: { tab: 'creators', kind: 'creator' },
    hit: { ...snapshotHit, accountKind: 'BUSINESS' },
  },
  { params: { tab: 'creators' }, hit: { ...snapshotHit, accountKind: null } },
])(
  'rejects entire mismatched exact filter-scoped native receipt, not postfiltering %j',
  async ({ params, hit }) => {
    const other = {
      ...snapshotHit,
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Otherwise legitimate row',
      accountKind: params.kind === 'business' ? 'BUSINESS' : 'CREATOR',
    };
    ordinaryPeopleSearchResult(snapshot([other, hit], null, 'EXHAUSTED'), optIn);
    const html = await render({ q: 'fixture', ...params });
    expect(apiModule.api).toHaveBeenCalledTimes(3);
    expect(html).toContain(t('search.failed'));
    expect(html).not.toContain(other.title);
    expect(html).not.toContain(snapshotHit.title);
    expect(html).not.toContain('data-fixture-result-count');
    expect(html).not.toContain(t('search.noResults', { query: 'fixture' }));
  },
);

it('accepts native personal account only for unrestricted People and business for unrestricted Creators', async () => {
  for (const [tab, accountKind] of [
    ['people', null],
    ['creators', 'BUSINESS'],
  ] as const) {
    vi.resetAllMocks();
    ordinaryPeopleSearchResult(
      snapshot([{ ...snapshotHit, accountKind }], null, 'EXHAUSTED'),
      optIn,
    );
    const html = await render({ q: 'fixture', tab });
    expect(html).toContain(snapshotHit.title);
    expect(html).toContain('data-fixture-result-count="1"');
    expect(html).not.toContain(t('search.failed'));
  }
});
