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
async function render(params: searchParams.RawSearchParams = { q: 'fixture' }) {
  const target = {} as PageModule;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({ children, ...props }: { children?: ReactNode; href: string }) =>
        createElement('a', props, children),
    },
    '@/lib/api': apiModule,
    '@/lib/search-origin': searchOrigin,
    '@/lib/search-params': searchParams,
    '@/lib/format': format,
    '@/lib/communities': communities,
    '@/lib/hashtags': hashtags,
    '@/i18n/server': {
      getT: () => Promise.resolve(t),
      getFormatLocale: () => Promise.resolve('en'),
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
it.each(['people', 'creators'] as const)(
  'native %s verified/account-type filters keep q, origin and no cursor',
  async (tab) => {
    ordinarySearchResult();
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
    ordinarySearchResult();
    const html = await render({ q: 'fixture', tab, verified: 'false', kind: '' });
    const route = tab === 'people' ? 'users' : 'creators';
    expect(vi.mocked(apiModule.api).mock.calls[1]).toEqual([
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
  ordinarySearchResult({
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
  expect(vi.mocked(apiModule.api).mock.calls[1]).toEqual([
    '/api/v1/search/creators?q=fixture&limit=25&kind=creator',
    recent.ownSearchScope,
  ]);
  expect(html).toContain(t('search.moreExist'));
  expect(html).toContain('Fixture creator 24');
  expect(html).toContain('data-fixture-result-count="25"');
  expect(html).not.toContain('>' + t('search.moreResults') + '</a>');
});
