import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';

type Page = typeof import('./page').default;
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
function nodes(value: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!isValidElement<Record<string, unknown>>(value)) return [];
  return [value, ...Children.toArray(value.props.children as ReactNode).flatMap(nodes)];
}

function fixture(
  result: unknown,
  mine: unknown = { items: [], nextCursor: null, totalCount: null },
  locale?: 'en' | 'hi',
) {
  const read = vi.fn((url: string) => {
    if (url.startsWith('/api/v1/communities?'))
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    if (url.startsWith('/api/v1/communities/mine?'))
      return mine instanceof Error ? Promise.reject(mine) : Promise.resolve(mine);
    if (url.startsWith('/api/v1/communities/search?')) return Promise.resolve(result);
    throw new Error('Unexpected community directory read');
  });
  const dep: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: () => null },
    '@/lib/api': { api: read, ApiError },
    '@/i18n/server': {
      getT: () =>
        Promise.resolve(
          locale ? createTranslator(locale, locale === 'en' ? en : hi) : (key: string) => key,
        ),
    },
    './community-invite-count': { readCommunityInviteCount: () => Promise.resolve(null) },
    './CommunityInvitationLink': { CommunityInvitationLink: () => null },
    './CommunityCard': { CommunityCard: () => null },
  };
  const mod = {} as { default: Page };
  (
    compileFunction(source, ['exports', 'require']) as (
      m: typeof mod,
      r: (path: string) => unknown,
    ) => void
  )(mod, (path) => {
    if (!(path in dep)) throw Error('Unexpected route fixture dependency ' + path);
    return dep[path];
  });
  return { page: mod.default, read };
}
it('community directory carries selected category and exact empty continuation, not terminal copy', async () => {
  const f = fixture({ items: [], nextCursor: 'fixture-next' });
  const all = nodes(
    await f.page({
      searchParams: Promise.resolve({ cursor: 'fixture-current', category: 'Science & art' }),
    }),
  );
  expect(f.read.mock.calls[0]).toEqual([
    '/api/v1/communities?limit=20&cursor=fixture-current&category=Science+%26+art',
  ]);
  expect(
    all.filter(
      (n) =>
        n.props.href === '/communities?cursor=fixture-next&category=Science%20%26%20art' &&
        n.props.children === 'communities.more',
    ),
  ).toHaveLength(1);
  for (const key of [
    'communities.noMore',
    'communities.endReached',
    'communities.none',
    'communities.beFirst',
  ])
    expect(all.some((n) => n.props.children === key)).toBe(false);
});
it('community directory retains actual terminal empty state', async () => {
  const f = fixture({ items: [], nextCursor: null });
  const all = nodes(await f.page({ searchParams: Promise.resolve({ cursor: 'fixture-current' }) }));
  expect(all.some((n) => n.props.children === 'communities.noMore')).toBe(true);
  expect(all.some((n) => n.props.children === 'communities.more')).toBe(false);
});
it('community directory preserves current item and category continuation', async () => {
  const f = fixture({ items: [{ id: 'fixture-community' }], nextCursor: 'fixture-next' });
  const all = nodes(await f.page({ searchParams: Promise.resolve({ category: 'Science' }) }));
  expect(
    all.filter(
      (n) => (n.props.community as { id?: string } | undefined)?.id === 'fixture-community',
    ),
  ).toHaveLength(1);
  expect(
    all.filter((n) => n.props.href === '/communities?cursor=fixture-next&category=Science'),
  ).toHaveLength(1);
});

const ownCommunity = {
  id: '11111111-1111-4111-8111-111111111111',
  viewerRole: 'MEMBER',
  name: 'Own community',
  slug: 'own-community',
  visibility: 'PRIVATE',
  canRead: true,
};
it('exposes the real own native continuation even on a short page and preserves the current discovery category/cursor', async () => {
  const f = fixture(
    { items: [], nextCursor: null },
    { items: [ownCommunity], nextCursor: 'mine-next', totalCount: null },
  );
  const all = nodes(
    await f.page({
      searchParams: Promise.resolve({ cursor: 'discover-current', category: 'Science & art' }),
    }),
  );
  expect(
    all.filter(
      (n) =>
        n.props.href ===
          '/communities?cursor=discover-current&category=Science%20%26%20art&mineCursor=mine-next' &&
        n.props.children === 'communities.mineMore',
    ),
  ).toHaveLength(1);
});

const exactRead = { expectedStatus: 200, cache: 'no-store', rejectRedirect: true };
const minePage = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const otherCommunity = {
  ...ownCommunity,
  id: '22222222-2222-4222-8222-222222222222',
  viewerRole: 'MODERATOR',
  quarantined: true,
  canRead: false,
};
const category = 'Science & art';
const current = 'own +?/';
const nextOwn = 'next own +?/';
const base = '/communities?cursor=discover-current&category=Science%20%26%20art';
it('separate exact mine read preserves native order, private moderator projection and simultaneous discover continuation', async () => {
  const f = fixture(
    { items: [{ id: 'discover-visible' }], nextCursor: 'discover-next' },
    minePage([otherCommunity, ownCommunity], nextOwn),
  );
  const all = nodes(
    await f.page({
      searchParams: Promise.resolve({ cursor: 'discover-current', category, mineCursor: current }),
    }),
  );
  expect(f.read.mock.calls).toEqual([
    ['/api/v1/communities?limit=20&cursor=discover-current&category=Science+%26+art'],
    [
      '/api/v1/communities/mine?' +
        new URLSearchParams({ limit: '20', cursor: current }).toString(),
      exactRead,
    ],
  ]);
  expect(all.filter((n) => n.props.community).map((n) => n.props.community)).toEqual([
    otherCommunity,
    ownCommunity,
    { id: 'discover-visible' },
  ]);
  expect(
    all.some(
      (n) =>
        n.type === 'a' &&
        n.props.href === base + '&mineCursor=' + encodeURIComponent(nextOwn) &&
        n.props.children === 'communities.mineMore',
    ),
  ).toBe(true);
  expect(
    all.some(
      (n) =>
        n.type === 'a' && n.props.href === base && n.props.children === 'communities.mineLatest',
    ),
  ).toBe(true);
  expect(
    all.some(
      (n) =>
        n.props.href ===
          '/communities?cursor=discover-next&category=Science%20%26%20art&mineCursor=' +
            encodeURIComponent(current) && n.props.prefetch === false,
    ),
  ).toBe(true);
});
it.each([null, nextOwn])(
  'empty own page keeps truthful independent continuation: %s',
  async (next) => {
    const f = fixture({ items: [], nextCursor: 'discover-next' }, minePage([], next));
    const all = nodes(
      await f.page({
        searchParams: Promise.resolve({
          cursor: 'discover-current',
          category,
          mineCursor: current,
        }),
      }),
    );
    expect(all.some((n) => n.props.children === 'communities.minePageEmpty')).toBe(true);
    expect(all.some((n) => n.props.children === 'communities.mineEmpty')).toBe(false);
    expect(all.some((n) => n.props.children === 'communities.mineMore')).toBe(next !== null);
    expect(
      all.some((n) => n.props.children === 'communities.mineLatest' && n.props.href === base),
    ).toBe(true);
    expect(all.some((n) => n.props.children === 'communities.more')).toBe(true);
  },
);
it('actual first own terminal empty remains an ordinary current-list empty, without false cap or more', async () => {
  const f = fixture({ items: [], nextCursor: null }, minePage([]));
  const all = nodes(await f.page({ searchParams: Promise.resolve({}) }));
  expect(f.read.mock.calls[1]).toEqual(['/api/v1/communities/mine?limit=20', exactRead]);
  expect(all.some((n) => n.props.children === 'communities.mineEmpty')).toBe(true);
  expect(all.some((n) => n.props.children === 'communities.mineMore')).toBe(false);
});
it.each([{ bad: ['one', 'two'] }, { bad: '' }, { bad: '  ' }])(
  'invalid local own position never calls mine and preserves exact discovery in explicit first review',
  async ({ bad }) => {
    const f = fixture({ items: [], nextCursor: 'discover-next' }, minePage([ownCommunity]));
    const all = nodes(
      await f.page({
        searchParams: Promise.resolve({ cursor: 'discover-current', category, mineCursor: bad }),
      }),
    );
    expect(f.read.mock.calls).toEqual([
      ['/api/v1/communities?limit=20&cursor=discover-current&category=Science+%26+art'],
    ]);
    expect(all.some((n) => n.props.children === 'communities.mineCursorInvalid')).toBe(true);
    expect(
      all.some((n) => n.props.href === base && n.props.children === 'communities.mineLatest'),
    ).toBe(true);
    expect(all.some((n) => n.props.community === ownCommunity)).toBe(false);
  },
);
it.each([400, 503, 429, 404])(
  'native mine error keeps precise review semantics without automatic fallback %s',
  async (status) => {
    const error = new ApiError(
      status,
      { error: { code: status === 400 ? 'INVALID_CURSOR' : 'OTHER', message: 'fixture' } },
      'fixture',
    );
    const f = fixture({ items: [], nextCursor: 'discover-next' }, error);
    const all = nodes(
      await f.page({
        searchParams: Promise.resolve({
          cursor: 'discover-current',
          category,
          mineCursor: current,
        }),
      }),
    );
    expect(f.read.mock.calls).toHaveLength(2);
    if (status === 400) {
      expect(all.some((n) => n.props.children === 'communities.mineCursorInvalid')).toBe(true);
      expect(
        all.some((n) => n.props.href === base && n.props.children === 'communities.mineLatest'),
      ).toBe(true);
    } else if (status === 404) {
      expect(all.some((n) => n.props.children === 'communities.mineDenied')).toBe(true);
      expect(all.some((n) => n.props.children === 'common.retry')).toBe(false);
    } else {
      expect(all.some((n) => n.props.children === 'communities.mineUnavailable')).toBe(true);
      expect(
        all.some(
          (n) =>
            n.props.href === base + '&mineCursor=' + encodeURIComponent(current) &&
            n.props.children === 'common.retry',
        ),
      ).toBe(true);
    }
    expect(all.some((n) => n.props.children === 'communities.mineEmpty')).toBe(false);
  },
);
it.each([
  minePage([{ ...ownCommunity, viewerRole: undefined }]),
  minePage([{ ...ownCommunity, viewerRole: 'ADMIN' }]),
  minePage([ownCommunity, ownCommunity]),
  minePage([ownCommunity], current),
  { items: [], nextCursor: null, totalCount: 1 },
])('inconsistent own native page never displays rows or invents empty', async (mine) => {
  const f = fixture({ items: [], nextCursor: null }, mine);
  const all = nodes(await f.page({ searchParams: Promise.resolve({ mineCursor: current }) }));
  expect(all.some((n) => n.props.children === 'communities.mineUnavailable')).toBe(true);
  expect(all.some((n) => n.props.community)).toBe(false);
  expect(all.some((n) => n.props.children === 'communities.mineEmpty')).toBe(false);
});
it('community search is independent of any mine/discovery cursor and preserves existing bounded search', async () => {
  const f = fixture([{ id: 'search-result' }], minePage([ownCommunity], nextOwn));
  const all = nodes(
    await f.page({
      searchParams: Promise.resolve({
        q: 'science',
        cursor: 'discover-current',
        category,
        mineCursor: current,
      }),
    }),
  );
  expect(f.read.mock.calls).toEqual([['/api/v1/communities/search?q=science&limit=25']]);
  expect(all.filter((n) => n.props.community).map((n) => n.props.community)).toEqual([
    { id: 'search-result' },
  ]);
  expect(all.some((n) => n.props.children === 'communities.mineMore')).toBe(false);
});

it.each(['en', 'hi'] as const)(
  'renders localized own empty, continuation and first review in %s',
  async (locale) => {
    const dict = locale === 'en' ? en : hi;
    const f = fixture({ items: [], nextCursor: null }, minePage([], nextOwn), locale);
    const all = nodes(await f.page({ searchParams: Promise.resolve({ mineCursor: current }) }));
    for (const key of ['minePageEmpty', 'mineMore', 'mineLatest'] as const)
      expect(all.some((n) => n.props.children === dict.communities[key])).toBe(true);
  },
);

it('offers a visible discovery category as a first-page link while retaining the own position', async () => {
  const row = { id: 'public-community', category: 'Science & कला', visibility: 'PUBLIC' };
  const f = fixture({ items: [row], nextCursor: 'discover-next' });
  const all = nodes(
    await f.page({
      searchParams: Promise.resolve({ cursor: 'discover-current', mineCursor: 'mine-current' }),
    }),
  );
  expect(
    all.filter(
      (n) =>
        n.props.community === row &&
        n.props.categoryHref ===
          '/communities?category=' + encodeURIComponent(row.category) + '&mineCursor=mine-current',
    ),
  ).toHaveLength(1);
});

it('category navigation never decorates own/search cards or an active selected category', async () => {
  const row = { ...ownCommunity, category: 'Science & art', visibility: 'PUBLIC' };
  const filtered = fixture({ items: [row], nextCursor: 'next' }, minePage([row]));
  const shown = nodes(
    await filtered.page({
      searchParams: Promise.resolve({ category: row.category, mineCursor: current }),
    }),
  );
  expect(shown.filter((n) => n.props.community === row)).toHaveLength(2);
  expect(shown.filter((n) => n.props.categoryHref)).toHaveLength(0);
  expect(
    shown.some(
      (n) =>
        n.props.children === 'communities.clearCategory' &&
        n.props.href === '/communities?mineCursor=' + encodeURIComponent(current),
    ),
  ).toBe(true);
  expect(filtered.read.mock.calls[0]).toEqual([
    '/api/v1/communities?limit=20&category=Science+%26+art',
  ]);
  const search = fixture([row], minePage([row]));
  const results = nodes(
    await search.page({
      searchParams: Promise.resolve({ q: 'science', category: row.category, mineCursor: current }),
    }),
  );
  expect(results.filter((n) => n.props.categoryHref)).toHaveLength(0);
  expect(search.read.mock.calls).toEqual([['/api/v1/communities/search?q=science&limit=25']]);
});

it.each([null, 'next'])(
  'filtered empty is truthful and retains native continuation %s',
  async (nextCursor) => {
    const f = fixture({ items: [], nextCursor });
    const all = nodes(
      await f.page({ searchParams: Promise.resolve({ category: 'Science', mineCursor: current }) }),
    );
    expect(all.some((n) => n.props.children === 'communities.categoryPageEmpty')).toBe(true);
    for (const key of ['communities.none', 'communities.beFirst', 'communities.createCommunity'])
      expect(all.some((n) => n.props.children === key)).toBe(false);
    expect(all.some((n) => n.props.children === 'communities.more')).toBe(nextCursor !== null);
  },
);

it.each([400, 503])(
  'category failure preserves same query or explicitly restarts only stale discovery cursor %s',
  async (status) => {
    const err = new ApiError(
      status,
      {
        error: {
          code: status === 400 ? 'INVALID_CURSOR' : 'DEPENDENCY_UNAVAILABLE',
          message: 'fixture',
        },
      },
      'fixture',
    );
    const f = fixture(err);
    const all = nodes(
      await f.page({
        searchParams: Promise.resolve({
          category: 'Science',
          cursor: 'prior',
          mineCursor: current,
        }),
      }),
    );
    const href =
      '/communities?' +
      (status === 400 ? '' : 'cursor=prior&') +
      'category=Science&mineCursor=' +
      encodeURIComponent(current);
    expect(
      all.some(
        (n) =>
          n.props.href === href &&
          n.props.prefetch === false &&
          n.props.children === (status === 400 ? 'communities.backToTop' : 'common.retry'),
      ),
    ).toBe(true);
    expect(all.some((n) => n.props.children === 'communities.categoryCursorInvalid')).toBe(
      status === 400,
    );
  },
);

it.each([{ bad: ['one', 'two'] }, { bad: '' }, { bad: '   ' }])(
  'invalid category does not silently query unfiltered discovery %j',
  async ({ bad }) => {
    const f = fixture({ items: [], nextCursor: null }, minePage([ownCommunity], nextOwn));
    const all = nodes(
      await f.page({ searchParams: Promise.resolve({ category: bad, mineCursor: current }) }),
    );
    expect(f.read.mock.calls).toEqual([
      [
        '/api/v1/communities/mine?' +
          new URLSearchParams({ limit: '20', cursor: current }).toString(),
        exactRead,
      ],
    ]);
    expect(all.some((n) => n.props.children === 'communities.invalidCategory')).toBe(true);
    expect(
      all.some(
        (n) =>
          n.props.href === '/communities?mineCursor=' + encodeURIComponent(current) &&
          n.props.children === 'communities.clearCategory',
      ),
    ).toBe(true);
    expect(all.some((n) => n.props.community === ownCommunity)).toBe(true);
  },
);

it.each(['en', 'hi'] as const)(
  'actual rendered card category anchor is accessible and ordinary card remains plain in %s',
  async (locale) => {
    type Card = typeof import('./CommunityCard').CommunityCard;
    const output = ts.transpileModule(
      readFileSync(new URL('./CommunityCard.tsx', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
    ).outputText;
    const dict = locale === 'en' ? en : hi;
    const t = createTranslator(locale, dict);
    const deps: Record<string, unknown> = {
      'react/jsx-runtime': { Fragment, jsx, jsxs },
      'next/link': { default: () => null },
      '@/i18n/server': { getT: () => Promise.resolve(t) },
      '@/lib/communities': {
        roleLabel: () => undefined,
        viewerStanding: () => undefined,
        visibilityExplanation: () => '',
        visibilityLabel: () => '',
      },
      '../Avatar': { Avatar: () => null },
    };
    const mod = {} as { CommunityCard: Card };
    (
      compileFunction(output, ['exports', 'require']) as (
        m: typeof mod,
        r: (path: string) => unknown,
      ) => void
    )(mod, (path) => {
      if (!(path in deps)) throw Error('Unexpected card dependency');
      return deps[path];
    });
    const community = {
      ...ownCommunity,
      category: 'Science & कला',
      visibility: 'PUBLIC',
      memberCount: 2,
    } as Parameters<Card>[0]['community'];
    const href = '/communities?category=' + encodeURIComponent(community.category!);
    const linked = nodes(await mod.CommunityCard({ community, categoryHref: href }));
    const plain = nodes(await mod.CommunityCard({ community }));
    expect(
      linked.filter(
        (n) =>
          n.type === 'a' &&
          n.props.href === href &&
          n.props['aria-label'] ===
            t('communities.browseCategory', { category: 'Science & कला' }) &&
          n.props.children === 'Science & कला',
      ),
    ).toHaveLength(1);
    expect(plain.filter((n) => n.type === 'a' && n.props.href === href)).toHaveLength(0);
  },
);
