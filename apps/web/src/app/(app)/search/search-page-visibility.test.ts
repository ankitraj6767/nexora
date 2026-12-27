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
async function render(params: { q: string; tab?: string; cursor?: string } = { q: 'fixture' }) {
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
