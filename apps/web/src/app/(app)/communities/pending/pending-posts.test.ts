import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { absoluteTime } from '@/lib/format';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';

type Pending = typeof import('./page').default;
type Directory = typeof import('../page').default;
type Viewer = 'signed-in' | 'anonymous' | 'expired';
const endpoint = '/api/v1/posts/mine/pending?limit=25';
const path = '/communities/pending';
const ownerId = '11111111-1111-4111-8111-111111111111';
const inertMediaUrl = 'https://fixture.invalid/no-fetch';
const authorized = {
  id: '22222222-2222-4222-8222-222222222222',
  authorId: ownerId,
  communityId: '44444444-4444-4444-8444-444444444444',
  state: 'PENDING_APPROVAL',
  isOwn: true,
  pendingApproval: true,
  pendingReviewUnavailable: false,
  body: 'Text of synthetic post <span>not markup</span>',
  createdAt: '2026-10-02T01:02:03Z',
  media: [{ url: inertMediaUrl }],
};

function compile<Screen>(file: string) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  return compileFunction(outputText, ['exports', 'require']) as (
    exports: { default: Screen },
    require: (specifier: string) => unknown,
  ) => void;
}

const loadPending = compile<Pending>('./page.tsx');
const loadDirectory = compile<Directory>('../page.tsx');
const countSource = ts.transpileModule(
  readFileSync(new URL('../community-invite-count.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText;
const loadCount = compileFunction(countSource, ['exports', 'require']) as (
  exports: typeof import('../community-invite-count'),
  require: (specifier: string) => unknown,
) => void;

function fixture(
  response: unknown,
  {
    locale = 'en',
    kind = 'signed-in',
    owner = ownerId,
  }: {
    locale?: 'en' | 'hi';
    kind?: Viewer;
    owner?: string;
  } = {},
) {
  const t = createTranslator(locale, locale === 'en' ? en : hi, en);
  const links: { href: string; prefetch?: boolean }[] = [];
  const calls: { url: string; options: unknown }[] = [];
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs },
    'next/link': {
      default: ({
        children,
        href,
        prefetch,
        className,
      }: {
        children: ReactNode;
        href: string;
        prefetch?: boolean;
        className?: string;
      }) => {
        links.push({ href, prefetch });
        return createElement('a', { href, className }, children);
      },
    },
    'next/navigation': {
      redirect: (to: string) => {
        throw new Error(to);
      },
    },
    '@/lib/api': {
      ApiError,
      api(url: string, options?: unknown) {
        calls.push({ url, options });
        if (url.startsWith('/api/v1/communities/search')) return Promise.resolve([]);
        if (url === '/api/v1/communities/invites/count') return Promise.resolve({ pending: 0 });
        return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
      },
    },
    '@/lib/format': { absoluteTime },
    '@/lib/viewer': { getViewer: () => Promise.resolve({ kind, me: { userId: owner } }) },
    '@/i18n/server': {
      getT: () => Promise.resolve(t),
      getFormatLocale: () => Promise.resolve(locale),
    },
    './CommunityCard': { CommunityCard: () => null },
    './CommunityInvitationLink': { CommunityInvitationLink: () => null },
  };
  function require(specifier: string) {
    if (!(specifier in dependencies)) throw new Error('Unrecognized synthetic dependency');
    return dependencies[specifier];
  }
  const count = {} as typeof import('../community-invite-count');
  loadCount(count, require);
  dependencies['./community-invite-count'] = count;
  const pending = {} as { default: Pending };
  const directory = {} as { default: Directory };
  loadPending(pending, require);
  loadDirectory(directory, require);
  return {
    links,
    calls,
    t,
    page: async () => renderToStaticMarkup(await pending.default()),
    directoryHeader: async () => {
      const frame = (await directory.default({
        searchParams: Promise.resolve({ q: 'music' }),
      })) as ReactElement<{ children: ReactNode[] }>;
      const header = frame.props.children[0] as ReactElement;
      const renderHeader = header.type as () => Promise<ReactElement>;
      return renderToStaticMarkup(await renderHeader());
    },
  };
}

it.each(['en', 'hi'] as const)(
  'offers an explicit ordinary Communities entry without queue prefetch in %s',
  async (locale) => {
    const screen = fixture([authorized], { locale });
    const html = await screen.directoryHeader();
    expect(html).toContain(screen.t('communities.pendingPosts.title'));
    expect(screen.links).toContainEqual({ href: path, prefetch: false });
    expect(screen.links).toContainEqual({ href: '/communities/new', prefetch: undefined });
    expect(screen.calls).toEqual([
      { url: '/api/v1/communities/search?q=music&limit=25', options: undefined },
      { url: '/api/v1/communities/invites/count', options: { expectedStatus: 200 } },
    ]);
  },
);

it.each(['en', 'hi'] as const)(
  'renders only readable own pending fields and proper status in %s',
  async (locale) => {
    const inaccessibleToReview = {
      ...authorized,
      id: '55555555-5555-4555-8555-555555555555',
      body: undefined,
      pendingReviewUnavailable: true,
    };
    const screen = fixture([authorized, inaccessibleToReview], { locale });
    const html = await screen.page();
    expect(html).toContain('&lt;span&gt;not markup&lt;/span&gt;');
    expect(html).toContain(screen.t('post.pendingApproval'));
    expect(html).toContain(screen.t('post.pendingReviewUnavailable').replaceAll("'", '&#x27;'));
    expect(html).toContain(screen.t('communities.pendingPosts.noText'));
    expect(html).toContain(authorized.createdAt);
    expect(html).not.toContain(authorized.id);
    expect(html).not.toContain(authorized.communityId);
    expect(html).not.toContain(inertMediaUrl);
    expect(html).not.toContain('<form');
    expect(screen.calls).toEqual([{ url: endpoint, options: { noRetry: true } }]);
  },
);

it.each([
  { authorId: '33333333-3333-4333-8333-333333333333' },
  { isOwn: false },
  { state: 'PUBLISHED' },
  { pendingApproval: false },
  { communityId: undefined },
  { createdAt: 'not-a-date' },
  { pendingReviewUnavailable: 'unknown' },
])('does not show a conflicting row or mislabel it as an empty pending list', async (override) => {
  const screen = fixture([authorized, { ...authorized, ...override }]);
  const html = await screen.page();
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('not markup');
  expect(html).not.toContain(screen.t('communities.pendingPosts.empty'));
  expect(html).not.toContain(`href="${path}"`);
});

it('accepts a true zero without inferring what happened to any missing submission', async () => {
  const screen = fixture([]);
  const html = await screen.page();
  expect(html).toContain(screen.t('communities.pendingPosts.empty'));
  expect(html).not.toContain('role="alert"');
});

it.each([401, 403, 404])('keeps denial %i neutral and offers no Retry', async (status) => {
  const screen = fixture(new ApiError(status, undefined, 'Inert denied reason'));
  const html = await screen.page();
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('Inert denied reason');
  expect(html).not.toContain(`href="${path}"`);
  expect(screen.calls).toEqual([{ url: endpoint, options: { noRetry: true } }]);
});

it.each([503, 504])(
  'only offers an explicit same-address native retry for temporary status %i',
  async (status) => {
    const screen = fixture(new ApiError(status, undefined, 'Inert transport reason'));
    const html = await screen.page();
    expect(html).toContain(`href="${path}"`);
    expect(html).not.toContain('Inert transport reason');
    expect(screen.calls).toEqual([{ url: endpoint, options: { noRetry: true } }]);
    expect(screen.links).not.toContainEqual({ href: path, prefetch: false });
  },
);

it.each([
  ['anonymous', '/login'],
  ['expired', '/session/expired'],
] as const)('routes %s before any pending content read', async (kind, expected) => {
  const screen = fixture([authorized], { kind });
  await expect(screen.page()).rejects.toThrow(expected);
  expect(screen.calls).toEqual([]);
});

it('does not request pending content for unresolved current identity', async () => {
  const screen = fixture([authorized], { owner: '' });
  expect(await screen.page()).toContain('role="alert"');
  expect(screen.calls).toEqual([]);
});
