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

type Following = typeof import('./page').default;
type Discover = typeof import('../../page').default;
type ViewerKind = 'signed-in' | 'anonymous' | 'expired';
const destination = '/pages/directory/following';
const endpoint = '/api/v1/pages/following?limit=50';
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

function fixture(
  response: unknown,
  {
    locale = 'en',
    kind = 'signed-in',
  }: {
    locale?: 'en' | 'hi';
    kind?: ViewerKind;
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
        return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
      },
    },
    '@/lib/viewer': { getViewer: () => Promise.resolve({ kind }) },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/lib/format': { compactCount: (count: number) => String(count) },
    '../Avatar': { Avatar: () => null },
  };
  function resolve(specifier: string) {
    if (!(specifier in dependencies)) throw new Error('Unexpected fixture import');
    return dependencies[specifier];
  }
  const following = {} as { default: Following };
  const discover = {} as { default: Discover };
  loadFollowing(following, resolve);
  loadDiscover(discover, resolve);
  return {
    calls,
    links,
    t,
    following: async () => renderToStaticMarkup(await following.default()),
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
  'renders only existing published follows, with no continuation or prefetch in %s',
  async (locale) => {
    const screen = fixture(
      { items: [allowed, notFollowed, unpublished], nextCursor: null },
      { locale },
    );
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
    expect(screen.calls).toEqual([{ path: endpoint, options: { noRetry: true } }]);
    expect(html).not.toContain('<form');
  },
);

it('labels a genuinely empty result without suggesting it is a failed response', async () => {
  const screen = fixture({ items: [] });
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
    expect(screen.calls).toHaveLength(1);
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
    expect(screen.calls).toEqual([{ path: endpoint, options: { noRetry: true } }]);
  },
);

it.each([
  null,
  { items: false },
  { items: [], nextCursor: 'unsupported-unexpected-cursor' },
  { items: [{ ...allowed, id: 'not-a-canonical-page-id' }] },
  { items: [{ ...allowed, state: 'UNKNOWN' }] },
])(
  'does not call malformed or non-terminal following responses an empty list',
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
