import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import { canonicalInboxBefore, canonicalInboxCursor } from '@/lib/inbox-navigation';
import { savedCollectionName } from '@/lib/saved-collection-name';

type Page = typeof import('./page').default;
const collection = 'Read later & learn + एक';
const incoming = 'incoming_Signed-Fixture';
const nextCursor = 'outgoing_Signed-Fixture';
const viewerId = '11111111-1111-4111-8111-111111111111';
const currentReads = ['/api/v1/users/me', '/api/v1/bookmarks/collections'];
const fixturePost = (id: string, body: string) => ({
  id,
  body,
  authorId: '22222222-2222-4222-8222-222222222222',
  kind: 'TEXT',
  audience: 'PUBLIC',
  replySettings: 'EVERYONE',
  allowReshare: true,
  entities: [],
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  canReply: true,
  isOwn: false,
  pendingApproval: false,
  viewerBookmarked: true,
  createdAt: '2026-12-27T00:00:00Z',
});
const knownPost = fixturePost('33333333-3333-4333-8333-333333333333', 'A synthetic visible post');
const path = '/api/v1/bookmarks';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { default: Page },
  require: (scope: string) => unknown,
) => void;

const helperSource = ts.transpileModule(
  readFileSync(new URL('../../../lib/saved-page.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText;
const loadHelper = compileFunction(helperSource, ['exports', 'require']) as (
  out: typeof import('@/lib/saved-page'),
  req: (name: string) => unknown,
) => void;
type FixturePage = { items: (typeof knownPost)[]; nextCursor: string | null; totalCount: null };
type FixtureRequest = Awaited<Parameters<Page>[0]['searchParams']>;

function fixture({
  locale = 'en',
  requested,
  page,
  collectionsFailure,
  collectionRows = [{ name: collection, count: 4, isDefault: false }],
  currentActor = viewerId,
}: {
  locale?: 'en' | 'hi';
  requested?: FixtureRequest;
  page: FixturePage | Error | ((query: URLSearchParams) => FixturePage);
  collectionsFailure?: Error;
  collectionRows?: { name?: string | null; count: number; isDefault?: boolean }[];
  currentActor?: string;
}) {
  const dict = locale === 'en' ? en : hi;
  const t = createTranslator(locale, dict, en);
  const calls: string[] = [];
  const links: { href: string; prefetch: boolean | undefined }[] = [];
  const removed: string[] = [];
  const rowFilters: (string | undefined)[] = [];
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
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
        'aria-current'?: string;
        className?: string;
      }) => {
        links.push({ href, prefetch });
        return createElement('a', { href, ...attrs }, children);
      },
    },
    '@/lib/api': {
      ApiError,
      api(request: string) {
        calls.push(request);
        if (request === '/api/v1/users/me') return Promise.resolve({ userId: currentActor });
        if (request === path + '/collections') {
          return collectionsFailure
            ? Promise.reject(collectionsFailure)
            : Promise.resolve(collectionRows);
        }
        if (request.startsWith(path + '?')) {
          if (page instanceof Error) return Promise.reject(page);
          return Promise.resolve(
            typeof page === 'function' ? page(new URLSearchParams(request.split('?')[1])) : page,
          );
        }
        throw new Error('Unexpected fixture request');
      },
    },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/lib/viewer': {
      getViewer: () =>
        Promise.resolve({
          kind: 'signed-in',
          me: { userId: viewerId },
        }),
    },
    '../PostCard': {
      PostCard: ({ post }: { post: typeof knownPost }) => createElement('p', null, post.body),
    },
    './SavedPostFilingScope': {
      SavedPostFilingScope: ({
        children,
        postId,
        collection,
      }: {
        children: ReactNode;
        postId: string;
        collection?: string;
      }) => {
        removed.push(postId);
        rowFilters.push(collection);
        return createElement(
          Fragment,
          null,
          children,
          createElement('button', null, 'Synthetic remove control'),
        );
      },
    },
    './SavedCollectionRenameScope': {
      SavedCollectionRenameScope: ({ children }: { children: ReactNode }) => children,
    },
    './SavedOwnerScope': { SavedOwnerScope: ({ children }: { children: ReactNode }) => children },
  };
  const helper = {} as typeof import('@/lib/saved-page');
  loadHelper(helper, (name) => {
    if (name === './api') return dependencies['@/lib/api'];
    if (name === './inbox-navigation') return { canonicalInboxBefore, canonicalInboxCursor };
    if (name === './saved-collection-name') return { savedCollectionName };
    throw Error('Unexpected Saved helper dependency');
  });
  dependencies['@/lib/saved-page'] = helper;
  const exports = {} as { default: Page };
  load(exports, (scope) => {
    if (!(scope in dependencies)) throw Error('Unexpected Saved screen dependency');
    return dependencies[scope];
  });
  return {
    dict,
    calls,
    links,
    removed,
    rowFilters,
    async render() {
      return renderToStaticMarkup(
        await exports.default({ searchParams: Promise.resolve(requested ?? {}) }),
      );
    },
  };
}

for (const locale of ['en', 'hi'] as const) {
  it(`keeps an exact private continuation for a page with no visible rows (${locale})`, async () => {
    const f = fixture({
      locale,
      requested: { collection, cursor: incoming },
      page: { items: [], nextCursor, totalCount: null },
    });
    const html = await f.render();
    expect(html).toContain(f.dict.feed.emptyPage);
    expect(html).toContain(f.dict.saved.showOlder);
    expect(html).not.toContain(f.dict.saved.emptyTitle);
    expect(html).not.toContain(f.dict.saved.end);
    const expected = new URLSearchParams({ collection, cursor: nextCursor }).toString();
    expect(f.links).toContainEqual({ href: '/saved?' + expected, prefetch: false });
    expect(f.calls).toEqual([
      ...currentReads,
      path + '?' + new URLSearchParams({ limit: '20', collection, cursor: incoming }).toString(),
    ]);
    expect(f.removed).toEqual([]);
  });
}

it('shows the ordinary onboarding empty state only without an authoritative continuation', async () => {
  const f = fixture({ page: { items: [], nextCursor: null, totalCount: null } });
  const html = await f.render();
  expect(html).toContain(f.dict.saved.emptyTitle);
  expect(html).toContain(f.dict.saved.backToFeed);
  expect(html).not.toContain(f.dict.saved.showOlder);
  expect(f.links.some((x) => x.href.includes('cursor='))).toBe(false);
});

it('keeps continuation and existing controls on a page with visible posts', async () => {
  const f = fixture({ page: { items: [knownPost], nextCursor, totalCount: null } });
  const html = await f.render();
  expect(html).toContain(knownPost.body);
  expect(f.removed).toEqual([knownPost.id]);
  expect(f.rowFilters).toEqual([undefined]);
  expect(f.links).toContainEqual({
    href: '/saved?' + new URLSearchParams({ cursor: nextCursor }).toString(),
    prefetch: undefined,
  });
});

it('keeps the existing end marker with visible posts and no continuation', async () => {
  const f = fixture({ page: { items: [knownPost], nextCursor: null, totalCount: null } });
  expect(await f.render()).toContain(f.dict.saved.end);
  expect(f.links.some((x) => x.href.includes('cursor='))).toBe(false);
});

for (const [code, status] of [
  ['INVALID_CURSOR', 400],
  ['FORBIDDEN', 403],
] as const) {
  it(`does not treat ${code} as a visible saved page or render a cursor link`, async () => {
    const f = fixture({
      requested: { collection, cursor: incoming },
      page: new ApiError(
        status,
        { error: { code, message: 'Synthetic read refusal' } },
        'Synthetic read refusal',
      ),
    });
    const html = await f.render();
    expect(html).toContain(
      code === 'INVALID_CURSOR' ? f.dict.saved.firstPage : f.dict.saved.reviewAll,
    );
    expect(html).toContain(
      code === 'INVALID_CURSOR' ? f.dict.saved.invalidCursor : f.dict.saved.loadError,
    );
    expect(html).not.toContain('Synthetic read refusal');
    if (code === 'INVALID_CURSOR')
      expect(html).toContain(`<a href="/saved?${new URLSearchParams({ collection })}"`);
    expect(html).not.toContain(f.dict.feed.emptyPage);
    expect(html).not.toContain(f.dict.saved.emptyTitle);
    expect(f.links.some((x) => x.href.includes('cursor='))).toBe(false);
    expect(f.removed).toEqual([]);
  });
}

function savedReadError(status: number) {
  return new ApiError(status, undefined, 'Synthetic saved read unavailable');
}

const retryCursor = 'ey-Signed_Fixture83';
const retrySearch = new URLSearchParams({ collection, cursor: retryCursor });
const retryUrl = `/saved?${retrySearch}`.replace('&', '&amp;');

for (const [locale, status] of [
  ['en', 503],
  ['hi', 504],
] as const) {
  it(`reloads the same verified collection and cursor after a transient list failure (${locale})`, async () => {
    const f = fixture({
      locale,
      requested: { collection, cursor: retryCursor },
      page: savedReadError(status),
    });
    const html = await f.render();
    expect(html).toContain(`<a href="${retryUrl}"`);
    expect(html).toContain(f.dict.common.retry);
    expect(f.links).toEqual([]);
    expect(html).not.toContain('/saved?collection=' + encodeURIComponent(collection));
    expect(html).not.toContain(f.dict.saved.collections);
    expect(html).not.toContain(knownPost.body);
    expect(f.removed).toEqual([]);
    expect(f.calls).toEqual([
      ...currentReads,
      path + '?' + new URLSearchParams({ limit: '20', collection, cursor: retryCursor }).toString(),
    ]);
  });
}

it('retries an all-collections cursor exactly without adding a collection filter', async () => {
  const f = fixture({ requested: { cursor: retryCursor }, page: savedReadError(503) });
  expect(await f.render()).toContain(`<a href="/saved?cursor=${retryCursor}"`);
  expect(f.links).toEqual([]);
});

it.each([
  { collection: 'Unknown collection', cursor: retryCursor },
  { collection, cursor: 'not a canonical cursor' },
  { collection, cursor: 'x'.repeat(513) },
])('does not construct a scoped retry for unconfirmed or malformed input', async (requested) => {
  const f = fixture({ requested, page: savedReadError(503) });
  const html = await f.render();
  expect(f.links).toEqual([]);
  if (requested.collection === collection) {
    expect(html).toContain(`<a href="/saved?${new URLSearchParams({ collection })}"`);
    expect(html).toContain(f.dict.saved.invalidCursor);
  } else {
    expect(html).toContain('<a href="/saved"');
    expect(html).toContain(f.dict.saved.reviewAll);
  }
  expect(f.calls).toEqual(currentReads);
  expect(html).not.toContain(knownPost.body);
});

it.each([401, 403, 404, 500])(
  'offers explicit broader review rather than silently retrying a different scope for status %s',
  async (status) => {
    const f = fixture({
      requested: { collection, cursor: retryCursor },
      page: savedReadError(status),
    });
    const html = await f.render();
    expect(html).not.toContain(retryUrl);
    expect(html).toContain('<a href="/saved"');
    expect(f.links).toEqual([]);
  },
);

it('fails closed when the independent collection confirmation also fails', async () => {
  const f = fixture({
    requested: { collection, cursor: retryCursor },
    page: savedReadError(503),
    collectionsFailure: savedReadError(403),
  });
  const html = await f.render();
  expect(html).not.toContain(retryUrl);
  expect(html).not.toContain(knownPost.body);
  expect(html).toContain('<a href="/saved"');
  expect(f.links).toEqual([]);
  expect(f.removed).toEqual([]);
});

const unsorted = fixturePost(
  '44444444-4444-4444-8444-444444444444',
  'Synthetic unsorted-only card',
);
const named = fixturePost('55555555-5555-4555-8555-555555555555', 'Synthetic named-only card');
const collections = [
  { name: null, count: 12, isDefault: true },
  { name: collection, count: 4, isDefault: false },
];
const project = (query: URLSearchParams): FixturePage => {
  const selected = query.get('collection');
  const items =
    selected === '' ? [unsorted] : selected === collection ? [named] : [unsorted, named];
  return { items, nextCursor: selected === '' ? 'fixtureUnsortedNext' : null, totalCount: null };
};

it.each(['en', 'hi'] as const)(
  'requests explicit Unsorted instead of silently broadening to All (%s)',
  async (locale) => {
    const f = fixture({
      locale,
      requested: { collection: '', cursor: incoming },
      collectionRows: collections,
      page: project,
    });
    const html = await f.render();
    expect(f.calls).toEqual([
      ...currentReads,
      path +
        '?' +
        new URLSearchParams({ limit: '20', collection: '', cursor: incoming }).toString(),
    ]);
    expect(html).toContain(unsorted.body);
    expect(html).not.toContain(named.body);
    expect(f.removed).toEqual([unsorted.id]);
    expect(f.rowFilters).toEqual(['']);
    expect(html).toMatch(/href="\/saved\?collection=" aria-current="page"/);
    expect(html).not.toContain('href="/saved" aria-current="page"');
    expect(html).toContain(f.dict.saved.unsorted);
    expect(f.links).toContainEqual({
      href: '/saved?collection=&cursor=fixtureUnsortedNext',
      prefetch: false,
    });
    expect(f.links).toContainEqual({ href: '/saved', prefetch: false });
  },
);

it('retains All and named-only filtering as before, with an explicit Unsorted route', async () => {
  const global = fixture({ page: project, collectionRows: collections });
  const allHtml = await global.render();
  expect(allHtml).toContain(unsorted.body);
  expect(allHtml).toContain(named.body);
  expect(allHtml).toContain('href="/saved" aria-current="page"');
  expect(global.links).toContainEqual({ href: '/saved?collection=', prefetch: false });
  const label = fixture({ requested: { collection }, page: project, collectionRows: collections });
  const namedHtml = await label.render();
  expect(namedHtml).toContain(named.body);
  expect(label.rowFilters).toEqual([collection]);
  expect(global.rowFilters).toEqual([undefined, undefined]);
  expect(namedHtml).not.toContain(unsorted.body);
  expect(namedHtml).toContain(
    `href="/saved?collection=${encodeURIComponent(collection)}" aria-current="page"`,
  );
});

it('handles a genuinely empty Unsorted result without declaring all bookmarks empty or making up a count', async () => {
  const f = fixture({
    collectionRows: [],
    requested: { collection: '' },
    page: { items: [], nextCursor: null, totalCount: null },
  });
  const html = await f.render();
  expect(html).toContain(f.dict.saved.emptyUnsorted);
  expect(html).not.toContain(f.dict.saved.emptyTitle);
  expect(html).not.toContain('class="text-text-subtle"> 0');
  expect(f.removed).toEqual([]);
});

it('retries transient reads or invalid cursor through the same Unsorted scope only', async () => {
  const transient = fixture({
    requested: { collection: '', cursor: retryCursor },
    page: savedReadError(503),
    collectionRows: collections,
  });
  const transientHtml = await transient.render();
  expect(transientHtml).toContain(`href="/saved?collection=&amp;cursor=${retryCursor}"`);
  expect(transient.links).toEqual([]);
  expect(transientHtml).not.toContain(unsorted.body);
  expect(transientHtml).not.toContain(transient.dict.saved.collections);

  const error = new ApiError(
    400,
    { error: { code: 'INVALID_CURSOR', message: 'Synthetic invalid cursor' } },
    'Synthetic invalid cursor',
  );
  const invalid = fixture({
    requested: { collection: '', cursor: retryCursor },
    page: error,
    collectionRows: collections,
  });
  const invalidHtml = await invalid.render();
  expect(invalidHtml).not.toContain(retryCursor);
  expect(invalidHtml).toContain('<a href="/saved?collection="');
  expect(invalidHtml).toContain(invalid.dict.saved.firstPage);
  expect(invalid.links).toEqual([]);
  expect(invalid.removed).toEqual([]);
});

it('never shows an All recovery or content on definitive Unsorted denial', async () => {
  const f = fixture({
    requested: { collection: '' },
    page: savedReadError(403),
    collectionRows: collections,
  });
  const html = await f.render();
  expect(f.links).toEqual([]);
  expect(f.removed).toEqual([]);
  expect(html).toContain(f.dict.saved.loadError);
  expect(html).not.toContain(f.dict.saved.collections);
});

it.each([{ collection: ['', collection] }, { collection: '', cursor: [incoming, incoming] }])(
  'does not reinterpret an ambiguous repeated selection as a broader saved read',
  async (requested) => {
    const f = fixture({ requested, page: project, collectionRows: collections });
    const html = await f.render();
    expect(f.calls).toEqual([]);
    expect(f.links).toEqual([]);
    expect(f.removed).toEqual([]);
    expect(html).toContain(f.dict.saved.loadError);
    expect(html).not.toContain(named.body);
  },
);

it('a stale explicitly false bookmark row is absent from both card and actions; the native empty continuation remains', async () => {
  const f = fixture({
    page: { items: [{ ...knownPost, viewerBookmarked: false }], nextCursor, totalCount: null },
  });
  const html = await f.render();
  expect(html).not.toContain(knownPost.body);
  expect(f.removed).toEqual([]);
  expect(html).toContain(f.dict.feed.emptyPage);
  expect(html).toContain(f.dict.saved.showOlder);
  expect(html).not.toContain(f.dict.saved.end);
});
it('a missing/invalid current bookmark field is unavailable, never a confirmed empty or stale row', async () => {
  const malformed = { ...knownPost, viewerBookmarked: undefined } as unknown as typeof knownPost;
  const f = fixture({ page: { items: [malformed], nextCursor: null, totalCount: null } });
  const html = await f.render();
  expect(html).toContain(f.dict.saved.loadError);
  expect(html).not.toContain(f.dict.saved.emptyTitle);
  expect(html).not.toContain(knownPost.body);
  expect(f.removed).toEqual([]);
});
it('different or unavailable current owner never reads collections or private pages', async () => {
  const f = fixture({
    currentActor: '66666666-6666-4666-8666-666666666666',
    page: { items: [knownPost], nextCursor: null, totalCount: null },
  });
  const html = await f.render();
  expect(f.calls).toEqual(['/api/v1/users/me']);
  expect(html).toContain(f.dict.saved.loadError);
  expect(html).not.toContain(knownPost.body);
  expect(f.removed).toEqual([]);
  expect(f.links).toEqual([]);
});
it('native collection count explicitly names saved bookmarks, not a visible result total', async () => {
  const f = fixture({
    collectionRows: collections,
    page: { items: [knownPost], nextCursor: null, totalCount: null },
  });
  const html = await f.render();
  expect(html).toContain(f.dict.saved.collectionCountHint);
  expect(html).toContain('12 saved');
  expect(html).toContain('4 saved');
  expect(html).toContain(f.dict.saved.end);
});
