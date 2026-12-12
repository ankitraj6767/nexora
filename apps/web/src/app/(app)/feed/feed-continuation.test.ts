import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';

type Page = typeof import('./page').default;
type LinkProps = { children?: ReactNode; href: string; prefetch?: boolean };
type ViewerFixture = { kind: 'signed-in'; me: { userId: string } } | { kind: 'anonymous' } | null;

function Composer() {
  return null;
}

function findComposer(node: ReactNode): { key: string | null; owner?: string } | null {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = findComposer(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; draftOwner?: string }>(node)) return null;
  if (node.type === Composer) return { key: node.key, owner: node.props.draftOwner };
  return findComposer(node.props.children);
}
const cursor = 'sealed+position/&=2';
const before = 'current-position';
const post = { id: 'fixture-public-post', body: 'An older visible post' };

function compilePage(feed: unknown, error?: Error, viewer: ViewerFixture = null) {
  const requests: string[] = [];
  const links: LinkProps[] = [];
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({ children, href, prefetch }: LinkProps) => {
        links.push({ children, href, prefetch });
        return createElement('a', { href }, children);
      },
    },
    '@/lib/api': {
      ApiError,
      api: (path: string) => {
        if (path === '/api/v1/meta/config') return Promise.resolve(null);
        if (!path.startsWith('/api/v1/feed')) {
          return Promise.reject(new Error('Unexpected call: ' + path));
        }
        requests.push(path);
        if (error) return Promise.reject(error);
        return Promise.resolve(feed);
      },
    },
    '@/lib/viewer': { getViewer: () => Promise.resolve(viewer) },
    '@/i18n/server': { getT: () => Promise.resolve(createTranslator('en', en)) },
    '../Composer': { Composer },
    './RetryFeedButton': {
      RetryFeedButton: ({ label }: { label: string }) =>
        createElement('button', { type: 'button' }, label),
    },
    '@/lib/capabilities': { videoUploadAvailable: () => Promise.resolve(false) },
    '@/lib/meta': { getFeelings: () => Promise.resolve([]) },
    '../PostCard': { PostCard: ({ post }: { post: { body: string } }) => post.body },
    '@/app/_analytics/FeedImpressions': {
      FeedImpressions: ({ children }: { children: ReactNode }) => children,
    },
  };
  const { outputText } = ts.transpileModule(
    readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'page.tsx',
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    },
  );
  const compiled = {} as { default: Page };
  const load = compileFunction(outputText, ['exports', 'require']) as (
    exports: typeof compiled,
    require: (specifier: string) => unknown,
  ) => void;
  load(compiled, (specifier) => {
    if (!(specifier in dependencies)) throw new Error('Unexpected dependency: ' + specifier);
    return dependencies[specifier];
  });
  return { ...compiled, requests, links };
}

async function render(
  feed: unknown,
  params: { tab?: string; before?: string } = {},
  error?: Error,
) {
  const page = compilePage(feed, error);
  const html = renderToStaticMarkup(await page.default({ searchParams: Promise.resolve(params) }));
  return {
    html,
    requests: page.requests,
    older: page.links.filter((link) => link.children === en.common.showOlder),
    retryLinks: page.links.filter((link) => link.children === en.common.retry),
  };
}

it('offers the server continuation on an empty scanned page without fetching it', async () => {
  const result = await render({ items: [], nextCursor: cursor }, { tab: 'following', before });
  expect(result.requests).toEqual(['/api/v1/feed/following?limit=20&before=' + before]);
  expect(result.older).toEqual([
    {
      children: en.common.showOlder,
      href: '/feed?' + new URLSearchParams({ tab: 'following', before: cursor }).toString(),
      prefetch: false,
    },
  ]);
  expect(result.html).toContain('No posts on this page');
  expect(result.html).not.toContain(en.feed.emptyFollowing);
  expect(result.html).not.toContain(en.feed.caughtUp);
});

it.each([null, ''])('retains the first-page empty state for cursor %j', async (nextCursor) => {
  const result = await render({ items: [], nextCursor });
  expect(result.html).toContain(en.feed.emptyHome);
  expect(result.older).toEqual([]);
});

it('offers a server cursor even when the current cursor is an empty string', async () => {
  const result = await render({ items: [], nextCursor: cursor }, { before: '' });
  expect(result.html).toContain('No posts on this page');
  expect(result.older).toHaveLength(1);
});

it('keeps a non-empty continuation and shows caught-up only for an exhausted page with posts', async () => {
  const more = await render({ items: [post], nextCursor: cursor }, { tab: 'communities' });
  expect(more.html).toContain(post.body);
  expect(more.older).toHaveLength(1);
  expect(more.older[0]?.prefetch).toBe(false);
  expect(more.html).not.toContain(en.feed.caughtUp);
  const last = await render({ items: [post], nextCursor: null });
  expect(last.html).toContain(en.feed.caughtUp);
  expect(last.older).toEqual([]);
});

it('does not link back to an identical cursor or show empty feed copy on a load error', async () => {
  const stalled = await render({ items: [], nextCursor: before }, { before });
  expect(stalled.older).toEqual([]);
  expect(stalled.html).toContain('No posts on this page');
  const failed = await render(null, { tab: 'discover' }, new Error('Fixture failure'));
  expect(failed.html).toContain('role="alert"');
  expect(failed.html).toContain(en.common.retry);
  expect(failed.html).not.toContain(en.feed.emptyDiscover);
  expect(failed.older).toEqual([]);
});

it('offers a retry in place after a temporary failure on an older feed page', async () => {
  const failed = await render(null, { tab: 'following', before }, new Error('Temporary failure'));
  expect(failed.requests).toEqual(['/api/v1/feed/following?limit=20&before=' + before]);
  expect(failed.retryLinks).toEqual([]);
  expect(failed.html).toContain('<button type="button">' + en.common.retry + '</button>');
});

it('offers a route back to the newest page only for a known invalid before cursor', async () => {
  const failure = new ApiError(
    400,
    {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Invalid before',
        details: [{ field: 'before', code: 'INVALID_TYPE', message: 'Not a timestamp' }],
      },
    },
    'Unexpected response',
  );
  const failed = await render(null, { tab: 'following', before }, failure);
  expect(failed.retryLinks).toEqual([
    { children: en.common.retry, href: '/feed?tab=following', prefetch: false },
  ]);
});

it('uses the confirmed same-owner composer instance on an older feed without depending on home rechecks', async () => {
  const viewer = { kind: 'signed-in', me: { userId: 'fixture-owner' } } as const;
  const page = compilePage({ items: [], nextCursor: null }, undefined, viewer);
  const home = await page.default({ searchParams: Promise.resolve({}) });
  const following = await page.default({
    searchParams: Promise.resolve({ tab: 'following', before }),
  });
  const expected = { key: 'owner:fixture-owner', owner: 'fixture-owner' };
  expect(findComposer(home)).toEqual(expected);
  expect(findComposer(following)).toEqual(expected);
});

it('does not retain the owner composer instance or accept an owner value when the viewer is not confirmed', async () => {
  const page = compilePage({ items: [], nextCursor: null }, undefined, { kind: 'anonymous' });
  const unknown = await page.default({ searchParams: Promise.resolve({}) });
  expect(findComposer(unknown)).toEqual({ key: 'unknown-viewer', owner: undefined });
});
