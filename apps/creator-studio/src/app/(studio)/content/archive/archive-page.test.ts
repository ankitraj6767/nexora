import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import * as format from '@/lib/format';
import * as engagementReceipt from '@/lib/engagement-receipt';
import { ownAuthorId } from '../post-receipt';
import * as receipt from './archive-receipt';
import { checkedPublishablePages } from '../publishable-pages';

type Archive = typeof import('./page').default;
type Content = typeof import('../page').default;
type Ui = typeof import('@/components/ui');
type LinkProps = { href: string; prefetch?: boolean; children?: ReactNode };

function component<T>(source: URL, deps: Record<string, unknown>): T {
  const result = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const load = compileFunction(result, ['exports', 'require']) as (
    result: Record<string, unknown>,
    require: (specifier: string) => unknown,
  ) => void;
  const exports = {};
  load(exports, (specifier) => {
    if (specifier === 'react/jsx-runtime') return { Fragment, jsx, jsxs };
    if (!(specifier in deps)) throw new Error('Unexpected fixture dependency: ' + specifier);
    return deps[specifier];
  });
  return exports as T;
}

const ui = component<Ui>(new URL('../../../../components/ui.tsx', import.meta.url), {
  '@/lib/format': format,
});
const current = 'shared.synthetic.+=/;&';
const next = 'older.synthetic.%+=/;&';
const archive = '/content/archive';
const endpoint = '/api/v1/posts/archived';
const noScope = 'A synthetic gateway sign-in handoff';
const owner = '00000000-0000-4000-8000-000000000001';
const archivedId = '00000000-0000-4000-8000-000000000002';
const baseArchived = {
  id: archivedId,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  createdAt: '2025-01-01T00:00:00Z',
  archivedAt: '2026-12-01T10:00:00Z',
};
const readOptions = { expectedStatus: 200, cache: 'no-store' };
function expectedReads(cursor?: string) {
  return [
    { url: '/api/v1/users/me', options: readOptions },
    { url: path(cursor), options: readOptions },
  ];
}
function publishableFixture(actor: string | null) {
  const pages = checkedPublishablePages({ pages: [] });
  return Promise.resolve(
    actor === owner && pages !== null ? { status: 'ready', pages } : { status: 'unavailable' },
  );
}

function path(cursor?: string) {
  const args = new URLSearchParams({ limit: '20' });
  if (cursor) args.set('cursor', cursor);
  return endpoint + '?' + args.toString();
}

function fixture(reply: unknown) {
  const reads: { url: string; options: unknown }[] = [];
  const links: LinkProps[] = [];
  const link = {
    default: (props: LinkProps) => {
      links.push(props);
      return createElement('a', { href: props.href }, props.children);
    },
  };
  const api = (url: string, options: unknown) => {
    reads.push({ url, options });
    if (url === '/api/v1/users/me') return Promise.resolve({ userId: owner, isSelf: true });
    if (reply === null) return Promise.reject(new ApiError(403, undefined, 'Denied'));
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  };
  const archiveRead = component<typeof import('./archive-list-read')>(
    new URL('./archive-list-read.ts', import.meta.url),
    {
      '@/lib/api': {
        api,
        ApiError,
        redirectUnauthenticated: () => {
          throw Error(noScope);
        },
      },
      '../post-receipt': { ownAuthorId },
      './archive-receipt': receipt,
    },
  );
  const rowComponent = component<typeof import('./ArchivedPostRow')>(
    new URL('./ArchivedPostRow.tsx', import.meta.url),
    {
      react: { useState: () => [false, () => undefined] },
      'next/link': link,
      './ArchiveControls': { ArchiveControls: () => createElement('button', null, 'Restore') },
    },
  );
  const { default: Route } = component<{ default: Archive }>(
    new URL('./page.tsx', import.meta.url),
    {
      'next/link': link,
      '@/components/ui': ui,
      './archive-list-read': archiveRead,
      './ArchivedPostRow': rowComponent,
    },
  );
  return {
    reads,
    links,
    async render(cursor?: string | string[]) {
      return renderToStaticMarkup(await Route({ searchParams: Promise.resolve({ cursor }) }));
    },
  };
}

it('offers the existing Content screen an explicit private archive link without reading the archive', async () => {
  const links: LinkProps[] = [];
  const reads: string[] = [];
  const { default: Route } = component<{ default: Content }>(
    new URL('../page.tsx', import.meta.url),
    {
      'next/link': {
        default: (props: LinkProps) => {
          links.push(props);
          return createElement('a', { href: props.href }, props.children);
        },
      },
      '@/components/ui': ui,
      '@/components/EngagementPanel': { EngagementPanel: () => null },
      '@/lib/engagement-receipt': {
        ...engagementReceipt,
        readEngagementSeries: () => Promise.resolve({ status: 'denied' }),
      },
      './own-post-list': { readOwnContent: () => Promise.resolve({ status: 'ready', rows: [] }) },
      './post-receipt': { ownAuthorId },
      './publishable-pages': {
        readPublishablePages: (actor: string | null) => {
          reads.push('/api/v1/creators/me/dashboard?days=1');
          return publishableFixture(actor);
        },
      },
      '@/lib/format': format,
      '@/lib/api': {
        api: (endpoint: string) => {
          reads.push(endpoint);
          return Promise.resolve(
            endpoint.endsWith('/meta/config')
              ? { postBodyMaxChars: 300, mediaPerPostMax: 10 }
              : { userId: owner, isSelf: true, canSchedulePosts: true },
          );
        },
      },
      './Composer': { Composer: () => null },
      './PostRow': { CreatorPostRow: () => null },
    },
  );
  const html = renderToStaticMarkup(await Route({ searchParams: Promise.resolve({}) }));
  expect(html).toContain('<h1 class="text-2xl">Content</h1>');
  expect(links).toContainEqual(
    expect.objectContaining({ href: archive, prefetch: false, children: 'Archived posts' }),
  );
  expect(links).toContainEqual(
    expect.objectContaining({ href: '/content/scheduled', children: 'Scheduled posts' }),
  );
  expect(reads.some((request) => request.startsWith(endpoint))).toBe(false);
  expect(html).toContain('<form action="/content/stories" method="get">');
  expect(html).toContain('<button type="submit" class="nx-btn-secondary">Story history</button>');
  expect(reads.some((request) => request.startsWith('/api/v1/stories/archive'))).toBe(false);
});

it('renders only the existing scoped response caption and archive date, and treats the cursor as opaque', async () => {
  const f = fixture({
    items: [
      {
        ...baseArchived,
        body: 'Own & <private> archived caption',
        archivedAt: '2026-12-01T10:00:00Z',
        createdAt: '2025-01-01T00:00:00Z',
        media: [{ url: 'https://fixture.invalid/never-show' }],
        authorHandle: 'fixture-handle-not-for-this-view',
      },
    ],
    nextCursor: next,
  });
  const html = await f.render(current);
  expect(f.reads).toEqual(expectedReads(current));
  expect(html).toContain('<h1 class="text-2xl">Archived posts</h1>');
  expect(html).toContain('Own &amp; &lt;private&gt; archived caption');
  expect(html).toContain('dateTime="2026-12-01T10:00:00Z"');
  expect(html).not.toContain('2025-01-01');
  expect(html).not.toContain('fixture.invalid');
  expect(html).not.toContain('fixture-handle');
  expect(html).not.toContain(archivedId);
  expect(html).not.toMatch(/<form|<video|<img|Restore|Delete/);
  expect(f.links).toContainEqual(
    expect.objectContaining({
      href: archive + '?' + new URLSearchParams({ cursor: next }).toString(),
      prefetch: false,
    }),
  );
  expect(f.links.every((x) => x.prefetch === false)).toBe(true);
});

it('does not request another page automatically when the authorized page has zero visible rows', async () => {
  const f = fixture({ items: [], nextCursor: next });
  expect(await f.render(current)).toContain('No archived posts on this page');
  expect(f.reads).toHaveLength(2);
  expect(f.links).toContainEqual(
    expect.objectContaining({ children: 'Older archived posts', prefetch: false }),
  );
});

it('accepts an omitted or null authoritative cursor and shows truthful first-page empty states', async () => {
  for (const reply of [{ items: [] }, { items: [], nextCursor: null }]) {
    const empty = fixture(reply);
    expect(await empty.render()).toContain('Nothing archived yet');
    expect(empty.links.some((x) => x.href.includes('?'))).toBe(false);
  }
  const nonCaption = fixture({ items: [baseArchived], nextCursor: null });
  const html = await nonCaption.render(current);
  expect(html).toContain('No caption');
  expect(html).toContain('dateTime="2026-12-01T10:00:00Z"');
});

it('never treats an explicit malformed or self cursor as genuine empty or a terminal nonempty page', async () => {
  for (const nextCursor of ['', '  ', 12, false, [next], current]) {
    const stalled = fixture({ items: [], nextCursor });
    const html = await stalled.render(nextCursor === current ? current : undefined);
    expect(html).toContain('We could not load your archived posts.');
    expect(html).not.toContain('Nothing archived yet');
    expect(html).not.toContain('No archived posts on this page');
    expect(stalled.links.some((link) => link.children === 'Older archived posts')).toBe(false);
  }
  const stale = fixture({
    items: [{ id: 'fixture-one', body: 'Synthetic unclear result' }],
    nextCursor: current,
  });
  const html = await stale.render(current);
  expect(html).toContain('We could not load your archived posts.');
  expect(html).not.toContain('Synthetic unclear result');
});

it('shows denied as unavailable, not as an empty archive or an invitation to retry', async () => {
  const denied = fixture(null);
  const html = await denied.render(current);
  expect(html).toContain('does not currently have access');
  expect(html).not.toContain('Nothing archived');
  expect(denied.links).toHaveLength(1);
  expect(html).not.toContain('<form');
  expect(denied.reads).toEqual(expectedReads(current));
});

it('rejects an API-declared invalid cursor with explicit first page, and rejects a repeated cursor before GET', async () => {
  const invalid = fixture(
    new ApiError(
      400,
      { error: { code: 'INVALID_CURSOR', message: 'Synthetic invalid cursor' } },
      'Synthetic invalid cursor',
    ),
  );
  expect(await invalid.render(current)).toContain('This archive page is no longer available');
  expect(invalid.links).toContainEqual(
    expect.objectContaining({ href: archive, children: 'Back to the first page', prefetch: false }),
  );
  expect(invalid.reads).toHaveLength(2);
  const duplicate = fixture(undefined);
  expect(await duplicate.render([current, next])).toContain(
    'This archive page is no longer available',
  );
  expect(duplicate.reads).toEqual([]);
});

it('offers explicit exact-page retry for failure and malformed response, preserves gateway handoff', async () => {
  for (const reply of [
    new TypeError('Synthetic transport failure'),
    new ApiError(503, undefined, 'Synthetic temporary issue'),
    undefined,
    { items: null },
    { items: [null] },
    { items: [{ id: 'fixture-malformed', body: { unexpected: true } }] },
  ]) {
    const f = fixture(reply);
    const html = await f.render(current);
    expect(html).toContain('We could not load your archived posts.');
    expect(html).not.toContain('Nothing archived yet');
    expect(html).toMatch(/<form action="\/content\/archive" method="get">/);
    expect(html).toMatch(/<input type="hidden" name="cursor" value="[^"]*shared\.synthetic\./);
    expect(html).toMatch(/<button type="submit"[^>]*>Try again<\/button>/);
    expect(f.links.some((link) => link.children === 'Try again')).toBe(false);
    expect(f.reads).toHaveLength(2);
  }
  const first = fixture(new TypeError('Synthetic first-page outage'));
  const firstHtml = await first.render();
  expect(firstHtml).toContain('<form action="/content/archive" method="get">');
  expect(firstHtml).not.toContain('name="cursor"');
  const signIn = fixture(new Error(noScope));
  await expect(signIn.render()).rejects.toThrow(noScope);
});

it.each([
  { status: 'denied' },
  { status: 'unavailable' },
  { status: 'ready', series: { days: [] } },
])(
  'Content daily engagement renders each confirmed/denied/unknown state, archive link remains %j',
  async (engagement) => {
    const { default: Route } = component<{ default: Content }>(
      new URL('../page.tsx', import.meta.url),
      {
        'next/link': {
          default: ({ href, children }: LinkProps) => createElement('a', { href }, children),
        },
        '@/components/ui': ui,
        '@/components/EngagementPanel': {
          EngagementPanel: () => createElement('p', null, 'Verified details chart'),
        },
        '@/lib/engagement-receipt': {
          ...engagementReceipt,
          readEngagementSeries: () => Promise.resolve(engagement),
        },
        './own-post-list': { readOwnContent: () => Promise.resolve({ status: 'ready', rows: [] }) },
        './post-receipt': { ownAuthorId },
        './publishable-pages': { readPublishablePages: publishableFixture },
        '@/lib/format': format,
        '@/lib/api': {
          api: (path: string) =>
            Promise.resolve(
              path.endsWith('/meta/config')
                ? { postBodyMaxChars: 300, mediaPerPostMax: 10 }
                : { userId: owner, isSelf: true, canSchedulePosts: true },
            ),
        },
        './Composer': { Composer: () => null },
        './PostRow': { CreatorPostRow: () => null },
      },
    );
    const html = renderToStaticMarkup(await Route({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Archived posts');
    if (engagement.status === 'ready') expect(html).toContain('Verified details chart');
    else {
      expect(html).not.toContain('Verified details chart');
      expect(html).toContain(
        engagement.status === 'denied'
          ? 'Daily engagement insights are not available to this account.'
          : 'Daily engagement could not be confirmed right now.',
      );
    }
  },
);

it('offers restore only for exact current personal archived snapshot while never rendering media URLs or raw IDs', async () => {
  const f = fixture({
    items: [
      {
        ...baseArchived,
        authorId: owner,
        kind: 'IMAGE',
        body: 'Synthetic private archived media caption',
        audience: 'PRIVATE',
        media: [
          { id: '00000000-0000-4000-8000-000000000003', url: 'https://example.invalid/signed' },
        ],
      },
    ],
    nextCursor: null,
  });
  const html = await f.render();
  expect(html).toContain('Restore');
  expect(html).toContain('Synthetic private archived media caption');
  expect(html).not.toContain('example.invalid');
  expect(html).not.toContain(archivedId);
  expect(f.reads).toEqual(expectedReads());
});
