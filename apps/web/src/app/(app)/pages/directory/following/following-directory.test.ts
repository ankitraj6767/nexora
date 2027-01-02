import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import { canonicalInboxCursor } from '@/lib/inbox-navigation';

type Following = typeof import('./page').default;
type Discover = typeof import('../../page').default;
type ViewerKind = 'signed-in' | 'anonymous' | 'expired';
const destination = '/pages/directory/following';
const endpoint = '/api/v1/pages/following?limit=50';
const actor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const nativeScope = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
const actorRead = { path: '/api/v1/users/me', options: nativeScope };
const pageRead = { path: endpoint, options: nativeScope };
const envelope = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const allowedId = '11111111-1111-4111-8111-111111111111';
const notFollowedId = '22222222-2222-4222-8222-222222222222';
const unpublishedId = '33333333-3333-4333-8333-333333333333';
const allowed = {
  id: allowedId,
  name: 'Synthetic music page',
  category: 'Music',
  state: 'PUBLISHED',
  viewerFollows: true,
  contactEmail: 'contact@example.invalid',
  ownerUserId: 'synthetic-owner',
};
const notFollowed = {
  ...allowed,
  id: notFollowedId,
  name: 'No longer followed',
  viewerFollows: false,
};
const unpublished = {
  ...allowed,
  id: unpublishedId,
  name: 'Hidden in this directory',
  state: 'UNPUBLISHED',
  viewerRole: 'EDITOR',
};

function compile<Screen>(path: string) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  return compileFunction(outputText, ['exports', 'require']) as (
    exports: { default: Screen },
    require: (specifier: string) => unknown,
  ) => void;
}

const loadFollowing = compile<Following>('./page.tsx');
const loadDiscover = compile<Discover>('../../page.tsx');
function compileNamed<T>(path: string) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  return compileFunction(outputText, ['exports', 'require']) as (
    exports: T,
    require: (specifier: string) => unknown,
  ) => void;
}
const loadDirectory = compileNamed<typeof import('@/lib/managed-pages')>(
  '../../../../../lib/managed-pages.ts',
);
const loadNavigation = compileNamed<typeof import('../../OwnPageNavigation')>(
  '../../OwnPageNavigation.tsx',
);

function fixture(
  response: unknown,
  {
    locale = 'en',
    kind = 'signed-in',
    currentActor = actor,
  }: {
    locale?: 'en' | 'hi';
    kind?: ViewerKind;
    currentActor?: string;
  } = {},
) {
  const dictionary = locale === 'en' ? en : hi;
  const t = createTranslator(locale, dictionary, en);
  const links: { href: string; prefetch?: boolean }[] = [];
  const calls: { path: string; options: unknown }[] = [];
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs },
    'next/link': {
      default: ({
        href,
        prefetch,
        children,
        ...attrs
      }: {
        href: string;
        prefetch?: boolean;
        children: ReactNode;
        className?: string;
      }) => {
        links.push({ href, prefetch });
        return createElement('a', { href, ...attrs }, children);
      },
    },
    'next/navigation': {
      redirect: (to: string) => {
        throw new Error(to);
      },
    },
    '@/lib/api': {
      ApiError,
      api(path: string, options?: unknown) {
        calls.push({ path, options });
        if (path === '/api/v1/users/me') return Promise.resolve({ userId: currentActor });
        return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
      },
    },
    '@/lib/viewer': { getViewer: () => Promise.resolve({ kind, me: { userId: actor } }) },
    '../../managed/ManagedPagesScope': {
      ManagedPagesScope: ({ children }: { children: ReactNode }) => children,
    },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/lib/format': { compactCount: (count: number) => String(count) },
    '../Avatar': { Avatar: () => null },
  };
  function resolve(specifier: string) {
    if (!(specifier in dependencies)) throw new Error('Unexpected fixture import');
    return dependencies[specifier];
  }
  const directory = {} as typeof import('@/lib/managed-pages');
  loadDirectory(directory, (specifier) => {
    if (specifier === './api') return dependencies['@/lib/api'];
    if (specifier === './inbox-navigation') return { canonicalInboxCursor };
    throw new Error('Unexpected fixture directory import');
  });
  dependencies['@/lib/managed-pages'] = directory;
  const navigation = {} as typeof import('../../OwnPageNavigation');
  loadNavigation(navigation, resolve);
  dependencies['../../OwnPageNavigation'] = navigation;
  const following = {} as { default: Following };
  const discover = {} as { default: Discover };
  loadFollowing(following, resolve);
  loadDiscover(discover, resolve);
  return {
    calls,
    links,
    t,
    following: async (cursor?: string | string[]) =>
      renderToStaticMarkup(await following.default({ searchParams: Promise.resolve({ cursor }) })),
    discover: async (searchParams: Awaited<Parameters<Discover>[0]['searchParams']>) =>
      renderToStaticMarkup(await discover.default({ searchParams: Promise.resolve(searchParams) })),
  };
}

it.each(['en', 'hi'] as const)(
  'makes Following reachable from Discover without reading it in %s',
  async (locale) => {
    const screen = fixture({ items: [], nextCursor: null }, { locale });
    const html = await screen.discover({ cursor: 'discover-opaque+cursor' });
    expect(html).toContain(screen.t('pages.followingDirectory.title'));
    expect(screen.links).toContainEqual({ href: destination, prefetch: false });
    expect(screen.calls).toEqual([
      { path: '/api/v1/pages?limit=24&cursor=discover-opaque%2Bcursor', options: undefined },
    ]);
  },
);

it('does not change Discover search or forward its cursor into Following', async () => {
  const screen = fixture([]);
  await screen.discover({ q: '   band + choir ', cursor: 'discover-only' });
  expect(screen.calls).toEqual([
    { path: '/api/v1/pages/search?q=band%20%2B%20choir', options: undefined },
  ]);
  expect(screen.links).toContainEqual({ href: destination, prefetch: false });
});

it.each(['en', 'hi'] as const)(
  'renders only existing published follows, with native terminal page and no prefetch in %s',
  async (locale) => {
    const screen = fixture(envelope([allowed, unpublished]), { locale });
    const html = await screen.following();
    expect(html).toContain(screen.t('pages.followingDirectory.lead'));
    expect(html).toContain(allowed.name);
    expect(html).not.toContain(notFollowed.name);
    expect(html).not.toContain(unpublished.name);
    expect(html).not.toContain(allowed.contactEmail);
    expect(html).not.toContain(allowed.ownerUserId);
    expect(screen.links).toEqual([
      { href: '/pages', prefetch: false },
      { href: `/pages/${allowedId}`, prefetch: false },
    ]);
    expect(screen.calls).toEqual([actorRead, pageRead]);
    expect(html).not.toContain('<form');
  },
);

it('labels a genuinely empty result without suggesting it is a failed response', async () => {
  const screen = fixture(envelope([]));
  const html = await screen.following();
  expect(html).toContain(screen.t('pages.followingDirectory.empty'));
  expect(html).not.toContain('role="alert"');
  expect(html).not.toContain(`href="${destination}"`);
});

it.each([
  new ApiError(503, undefined, 'Synthetic outage'),
  new ApiError(504, undefined, 'Synthetic timeout'),
  new TypeError('Synthetic unavailable transport'),
])(
  'offers an explicit document GET for temporary failure without showing any prior rows',
  async (response) => {
    const screen = fixture(response);
    const html = await screen.following();
    expect(html).toContain('role="alert"');
    expect(html).toContain(`href="${destination}"`);
    expect(html).not.toContain(response.message);
    expect(html).not.toContain(allowed.name);
    expect(screen.links).not.toContainEqual({ href: destination, prefetch: false });
    expect(screen.calls).toEqual([actorRead, pageRead]);
  },
);

it.each([401, 403, 404])(
  'does not display previous cards, fallback or Retry on %i',
  async (status) => {
    const screen = fixture(new ApiError(status, undefined, 'Inert backend detail'));
    const html = await screen.following();
    expect(html).toContain('role="alert"');
    expect(html).not.toContain(allowed.name);
    expect(html).not.toContain('Inert backend detail');
    expect(html).not.toContain(`href="${destination}"`);
    expect(screen.calls).toEqual([actorRead, pageRead]);
  },
);

it.each([
  null,
  { items: false },
  { items: [], nextCursor: 'bad?cursor', totalCount: null },
  envelope([notFollowed]),
  envelope([{ ...unpublished, viewerRole: undefined }]),
  { items: [{ ...allowed, id: 'not-a-canonical-page-id' }] },
  { items: [{ ...allowed, state: 'UNKNOWN' }] },
])(
  'does not call malformed or inconsistent following responses an empty list',
  async (response) => {
    const screen = fixture(response);
    const html = await screen.following();
    expect(html).toContain('role="alert"');
    expect(html).not.toContain(screen.t('pages.followingDirectory.empty'));
    expect(html).not.toContain(allowed.name);
  },
);

it.each([
  ['anonymous', '/login'],
  ['expired', '/session/expired'],
] as const)('redirects %s before any directory read', async (kind, expectedPath) => {
  const screen = fixture({ items: [allowed] }, { kind });
  await expect(screen.following()).rejects.toThrow(expectedPath);
  expect(screen.calls).toEqual([]);
});

it('native short/empty continuation stays independent and never calls a filtered page exhausted', async () => {
  const first = fixture(envelope([unpublished], 'older_opaque'));
  const html = await first.following();
  expect(html).not.toContain(unpublished.name);
  expect(html).toContain(first.t('pages.ownDirectory.emptyContinuation'));
  expect(html).not.toContain(first.t('pages.followingDirectory.empty'));
  expect(html).toContain('href="' + destination + '?cursor=older_opaque"');
  expect(first.calls).toEqual([actorRead, pageRead]);
  const next = fixture(envelope([allowed]));
  const nextHtml = await next.following('older_opaque');
  expect(nextHtml).toContain(allowed.name);
  expect(nextHtml).toContain(next.t('pages.ownDirectory.first'));
  expect(nextHtml).toContain('href="' + destination + '"');
  expect(next.calls).toEqual([
    actorRead,
    { path: endpoint + '&cursor=older_opaque', options: nativeScope },
  ]);
});
it('invalid/current actor mismatched position never leaks previous directory or falls back', async () => {
  const invalid = fixture(envelope([allowed]));
  const html = await invalid.following(['older', 'duplicate']);
  expect(html).toContain(invalid.t('pages.ownDirectory.invalidCursor'));
  expect(html).not.toContain(allowed.name);
  expect(invalid.calls).toEqual([]);
  const denied = fixture(envelope([allowed]), { currentActor: allowedId });
  const deniedHtml = await denied.following();
  expect(deniedHtml).toContain(denied.t('pages.followingDirectory.denied'));
  expect(deniedHtml).not.toContain(allowed.name);
  expect(denied.calls).toEqual([actorRead]);
});

it('offers an ordinary native exact category filter and keeps a distinct empty continuation', async () => {
  const screen = fixture(envelope([], 'next+/?opaque'));
  const html = await screen.discover({ category: 'Science & कला+', cursor: 'current+opaque' });
  expect(screen.calls).toEqual([
    {
      path: '/api/v1/pages?limit=24&cursor=current%2Bopaque&category=Science+%26+%E0%A4%95%E0%A4%B2%E0%A4%BE%2B',
      options: undefined,
    },
  ]);
  expect(html).toContain('name="category"');
  expect(screen.links).toContainEqual({
    href: '/pages?cursor=next%2B%2F%3Fopaque&category=Science%20%26%20%E0%A4%95%E0%A4%B2%E0%A4%BE%2B',
    prefetch: false,
  });
  expect(html).not.toContain(screen.t('pages.noneYet'));
});

it.each(['en', 'hi'] as const)(
  'renders independent category/form/clear native navigation in %s',
  async (locale) => {
    const row = { ...allowed, category: 'Science & कला+' };
    const unfiltered = fixture(envelope([row]), { locale });
    const html = await unfiltered.discover({});
    expect(html).toContain(unfiltered.t('pages.categoryFilter'));
    expect(html).toContain(unfiltered.t('pages.browseCategory'));
    expect(html).toContain(
      unfiltered.t('pages.browseCategoryName', { category: row.category }).replace('&', '&amp;'),
    );
    expect(unfiltered.links).toContainEqual({
      href: '/pages?category=Science%20%26%20%E0%A4%95%E0%A4%B2%E0%A4%BE%2B',
      prefetch: false,
    });
    expect(unfiltered.links).toContainEqual({ href: `/pages/${allowedId}`, prefetch: undefined });
    expect(html.match(/<form[^>]*>/g)).toHaveLength(2);
    expect(html).toContain('name="q"');
    expect(html).toContain('name="category"');
    expect(html).not.toContain('name="cursor"');
    expect(unfiltered.calls).toEqual([{ path: '/api/v1/pages?limit=24', options: undefined }]);
    const selected = fixture(envelope([row]), { locale });
    const selectedHtml = await selected.discover({ category: '  Science & कला+  ' });
    expect(selected.calls).toEqual([
      {
        path: '/api/v1/pages?limit=24&category=Science+%26+%E0%A4%95%E0%A4%B2%E0%A4%BE%2B',
        options: undefined,
      },
    ]);
    expect(selected.links).toContainEqual({ href: '/pages', prefetch: false });
    expect(selectedHtml).toContain(
      selected.t('pages.selectedCategory', { category: row.category }).replace('&', '&amp;'),
    );
    expect(selectedHtml).not.toContain(
      selected.t('pages.browseCategoryName', { category: row.category }).replace('&', '&amp;'),
    );
  },
);

it.each([
  { q: ['a', 'b'] },
  { category: ['Science', 'Art'] },
  { cursor: ['a', 'b'] },
  { q: 'science', category: 'Science' },
  { category: ' ' },
  { category: 'x'.repeat(49) },
  { category: 'Science', cursor: ' ' },
])('rejects ambiguous/non-native directory parameters without a read: %j', async (params) => {
  const screen = fixture(envelope([allowed]));
  const html = await screen.discover(params);
  expect(screen.calls).toEqual([]);
  expect(html).toContain(screen.t('pages.categoryInvalid'));
  expect(html).not.toContain(allowed.name);
  expect(html).not.toContain(screen.t('pages.noneYet'));
});

it('preserves Java trim semantics and exact category casing with non-ASCII whitespace', async () => {
  const screen = fixture(envelope([]));
  const html = await screen.discover({ category: '  \u00a0Science\u00a0  ' });
  expect(screen.calls).toEqual([
    { path: '/api/v1/pages?limit=24&category=%C2%A0Science%C2%A0', options: undefined },
  ]);
  expect(html).toContain(screen.t('pages.categoryEmpty'));
  expect(html).not.toContain(screen.t('pages.noneYet'));
});

it('distinguishes unavailable category, native invalid cursor, and terminal empty', async () => {
  const transient = fixture(new ApiError(503, undefined, 'Inert synthetic error'));
  const html = await transient.discover({ category: 'Science', cursor: 'previous+/?opaque' });
  expect(html).toContain('Inert synthetic error');
  expect(html).toContain('href="/pages?cursor=previous%2B%2F%3Fopaque&amp;category=Science"');
  expect(html).not.toContain(transient.t('pages.categoryEmpty'));
  expect(transient.calls).toEqual([
    {
      path: '/api/v1/pages?limit=24&cursor=previous%2B%2F%3Fopaque&category=Science',
      options: undefined,
    },
  ]);
  const invalid = fixture(
    new ApiError(
      400,
      { error: { code: 'INVALID_CURSOR', message: 'Inert expired position' } },
      'invalid',
    ),
  );
  const invalidHtml = await invalid.discover({ category: 'Science', cursor: 'expired' });
  expect(invalidHtml).toContain(invalid.t('pages.categoryCursorInvalid'));
  expect(invalidHtml).toContain('href="/pages?category=Science"');
  expect(invalidHtml).not.toContain('href="/pages?cursor=expired');
  expect(invalid.calls).toHaveLength(1);
  const denied = fixture(new ApiError(403, undefined, 'Inert denied'));
  const deniedHtml = await denied.discover({ category: 'Science', cursor: 'current' });
  expect(deniedHtml).toContain('Inert denied');
  expect(deniedHtml).not.toContain(denied.t('common.retry'));
  expect(denied.calls).toHaveLength(1);
  const terminal = fixture(envelope([]));
  const terminalHtml = await terminal.discover({ category: 'Science' });
  expect(terminalHtml).toContain(terminal.t('pages.categoryEmpty'));
  expect(terminalHtml).not.toContain(terminal.t('pages.showMore'));
});

it('does not infer an empty directory from a malformed or repeated continuation', async () => {
  for (const receipt of [
    envelope([], 'current'),
    envelope([], ' '),
    { items: [], nextCursor: 2 },
  ]) {
    const screen = fixture(receipt);
    const html = await screen.discover({ category: 'Science', cursor: 'current' });
    expect(html).toContain(screen.t('pages.loadError'));
    expect(html).not.toContain(screen.t('pages.categoryEmpty'));
    expect(html).not.toContain(screen.t('pages.showMore'));
    expect(screen.calls).toHaveLength(1);
  }
});
