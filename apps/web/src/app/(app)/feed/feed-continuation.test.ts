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
import hi from '@/i18n/messages/hi.json';

type Page = typeof import('./page').default;
type LinkProps = { children?: ReactNode; href: string; prefetch?: boolean };
type ViewerFixture = { kind: 'signed-in'; me: { userId: string } } | { kind: 'anonymous' } | null;

function Composer() {
  return null;
}

function findComposer(
  node: ReactNode,
  includePage = false,
): { key: string | null; owner?: string; homeFirstPage?: unknown } | null {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = findComposer(child, includePage);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; draftOwner?: string; homeFirstPage?: unknown }>(node))
    return null;
  if (node.type === Composer)
    return {
      key: node.key,
      owner: node.props.draftOwner,
      ...(includePage ? { homeFirstPage: node.props.homeFirstPage } : {}),
    };
  return findComposer(node.props.children, includePage);
}
const cursor = 'sealed+position/&=2';
const before = 'current-position';
const post = { id: 'fixture-public-post', body: 'An older visible post' };

function compilePage(
  feed: unknown,
  error?: Error,
  viewer: ViewerFixture = null,
  meta: unknown = null,
  locale: 'en' | 'hi' = 'en',
) {
  const requests: string[] = [];
  const links: LinkProps[] = [];
  const metaOptions: unknown[] = [];
  const feedOptions: unknown[] = [];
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
      api: (path: string, options?: unknown) => {
        if (path === '/api/v1/meta/config') {
          metaOptions.push(options);
          return Promise.resolve(meta);
        }
        if (!path.startsWith('/api/v1/feed')) {
          return Promise.reject(new Error('Unexpected call: ' + path));
        }
        requests.push(path);
        feedOptions.push(options);
        if (error) return Promise.reject(error);
        return Promise.resolve(feed);
      },
    },
    '@/lib/viewer': { getViewer: () => Promise.resolve(viewer) },
    '@/i18n/server': {
      getT: () => Promise.resolve(createTranslator(locale, locale === 'en' ? en : hi, en)),
    },
    '../Composer': { Composer },
    './RetryFeedButton': {
      RetryFeedButton: ({ label }: { label: string }) =>
        createElement('button', { type: 'button' }, label),
    },
    '@/lib/capabilities': { videoUploadAvailable: () => Promise.resolve(false) },
    '@/lib/meta': { getFeelings: () => Promise.resolve([]) },
    '../PostCard': { PostCard: ({ post }: { post: { body: string } }) => post.body },
    '@/app/_analytics/FeedImpressions': {
      FeedImpressions: ({
        children,
        feedKind,
        rankerVersion,
      }: {
        children: ReactNode;
        feedKind?: string;
        rankerVersion?: number;
      }) =>
        createElement(
          'div',
          { 'data-fixture-feed-kind': feedKind, 'data-fixture-ranker-version': rankerVersion },
          children,
        ),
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
  return { ...compiled, requests, links, metaOptions, feedOptions };
}

async function render(
  feed: unknown,
  params: {
    tab?: string | string[];
    before?: string | string[];
    cursor?: string | string[];
    chronoCursor?: string | string[];
  } = {},
  error?: Error,
  meta: unknown = null,
  locale: 'en' | 'hi' = 'en',
) {
  const page = compilePage(feed, error, null, meta, locale);
  const html = renderToStaticMarkup(await page.default({ searchParams: Promise.resolve(params) }));
  return {
    html,
    requests: page.requests,
    metaOptions: page.metaOptions,
    feedOptions: page.feedOptions,
    restartLinks: page.links.filter((link) => link.children === en.feed.rankedRestart),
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
  const more = await render(chronological('COMMUNITIES', [chronoPost], cursor), {
    tab: 'communities',
  });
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

const rankedCursor = 'A'.repeat(43);
const rankedNext = 'B'.repeat(43);
const optIn = { capabilities: { rankedHomeContinuation: true } };
const optOut = { capabilities: { rankedHomeContinuation: false } };
const ranked = (items: unknown[], nextCursor: string | null, continuation: string) => ({
  kind: 'HOME',
  items,
  nextCursor,
  followedSharePercent: 0,
  rankingVersion: 1,
  continuation,
});

it.each([null, {}, optOut, { capabilities: { rankedHomeContinuation: 'true' } }])(
  'legacy first page for absent/false/nonboolean capability %j',
  async (meta) => {
    const result = await render({ items: [], nextCursor: cursor }, {}, undefined, meta);
    expect(result.requests).toEqual(['/api/v1/feed?limit=20']);
    expect(result.older[0]?.href).toBe(
      '/feed?' + new URLSearchParams({ before: cursor }).toString(),
    );
    expect(result.metaOptions).toEqual([{ cache: 'no-store' }]);
  },
);

it('explicit true selects stable HOME first with exact empty continuation, no automatic second read', async () => {
  const result = await render(ranked([], rankedNext, 'MORE'), {}, undefined, optIn);
  expect(result.requests).toEqual(['/api/v1/feed/home/page?limit=20']);
  expect(result.feedOptions).toEqual([{ expectedStatus: 200, rejectRedirect: true }]);
  expect(result.older).toEqual([
    { children: en.common.showOlder, href: '/feed?cursor=' + rankedNext, prefetch: false },
  ]);
  expect(result.html).toContain(en.feed.emptyPage);
  expect(result.html).not.toContain(en.feed.emptyHome);
  expect(result.html).not.toContain(en.feed.caughtUp);
});

it.each([optIn, optOut, null])(
  'ongoing stable HOME never falls back under capability change %j',
  async (meta) => {
    const result = await render(
      ranked([post], rankedNext, 'MORE'),
      { cursor: rankedCursor },
      undefined,
      meta,
    );
    expect(result.requests).toEqual(['/api/v1/feed/home/page?limit=20&cursor=' + rankedCursor]);
    expect(result.older[0]?.href).toBe('/feed?cursor=' + rankedNext);
    expect(result.html).toContain(post.body);
  },
);

it('opt-in leaves legacy bookmarked before and every other tab on timestamp native paths', async () => {
  const legacy = await render({ items: [], nextCursor: cursor }, { before }, undefined, optIn);
  expect(legacy.requests).toEqual(['/api/v1/feed?limit=20&before=' + before]);
  expect(legacy.older[0]?.href).toBe('/feed?' + new URLSearchParams({ before: cursor }).toString());
  for (const tab of ['following', 'friends', 'communities', 'discover']) {
    const page = await render({ items: [], nextCursor: cursor }, { tab, before }, undefined, optIn);
    expect(page.requests).toEqual(['/api/v1/feed/' + tab + '?limit=20&before=' + before]);
  }
});

it.each([
  { cursor: '   ' },
  { cursor: '' },
  { cursor: [rankedCursor, rankedNext] },
  { cursor: rankedCursor, before },
  { cursor: rankedCursor, tab: 'following' },
  { cursor: rankedCursor, tab: ['home', 'home'] },
])('rejects malformed/mixed mode %j without any feed request', async (params) => {
  const result = await render(null, params, undefined, optIn);
  expect(result.requests).toEqual([]);
  expect(result.restartLinks).toHaveLength(1);
  expect(result.older).toEqual([]);
  expect(result.html).toContain(en.feed.rankedReview);
});

it.each(['EXHAUSTED', 'RETAINED_LIMIT'])(
  'renders only the exact native terminal semantics %s',
  async (continuation) => {
    const page = await render(
      ranked([post], null, continuation),
      { cursor: rankedCursor },
      undefined,
      optIn,
    );
    expect(page.older).toEqual([]);
    if (continuation === 'RETAINED_LIMIT') {
      expect(page.html).toContain(en.feed.rankedRetainedLimit);
      expect(page.html).not.toContain(en.feed.caughtUp);
      expect(page.restartLinks[0]?.href).toBe('/feed');
    } else {
      expect(page.html).toContain(en.feed.caughtUp);
      expect(page.html).not.toContain(en.feed.rankedRetainedLimit);
    }
  },
);
it('empty retained terminal remains explicitly bounded, never empty HOME or caught-up', async () => {
  const page = await render(ranked([], null, 'RETAINED_LIMIT'), {}, undefined, optIn);
  expect(page.html).toContain(en.feed.rankedRetainedLimit);
  expect(page.html).not.toContain(en.feed.emptyHome);
  expect(page.html).not.toContain(en.feed.caughtUp);
});
it.each([
  ranked([], rankedCursor, 'MORE'),
  ranked([], null, 'MORE'),
  ranked([], rankedNext, 'EXHAUSTED'),
  ranked([], null, 'UNKNOWN'),
  { ...ranked([], rankedNext, 'MORE'), kind: 'FOLLOWING' },
  { ...ranked([], rankedNext, 'MORE'), rankingVersion: -1 },
  ranked([post, post], rankedNext, 'MORE'),
])(
  'invalid native ranked envelope stays explicit review, never fallback or terminal %j',
  async (response) => {
    const result = await render(response, { cursor: rankedCursor }, undefined, optIn);
    expect(result.requests).toEqual(['/api/v1/feed/home/page?limit=20&cursor=' + rankedCursor]);
    expect(result.restartLinks[0]?.href).toBe('/feed');
    expect(result.older).toEqual([]);
    expect(result.html).not.toContain(en.feed.caughtUp);
  },
);
it('invalid native token gets explicit first page restart', async () => {
  const invalid = new ApiError(
    400,
    { error: { code: 'INVALID_CURSOR', message: 'Invalid cursor' } },
    'Fixture error',
  );
  const result = await render(null, { cursor: rankedCursor }, invalid, optIn);
  expect(result.requests).toHaveLength(1);
  expect(result.restartLinks[0]?.href).toBe('/feed');
});
it.each([
  [503, 'DEPENDENCY_UNAVAILABLE'],
  [429, 'RATE_LIMITED'],
  [404, 'NOT_FOUND'],
] as const)(
  'stable endpoint error %s preserves exact current route for manual read retry, no old fallback',
  async (status, code) => {
    const err = new ApiError(status, { error: { code, message: 'Unavailable' } }, 'Fixture error');
    const result = await render(null, { cursor: rankedCursor }, err, optOut);
    expect(result.requests).toEqual(['/api/v1/feed/home/page?limit=20&cursor=' + rankedCursor]);
    expect(result.restartLinks).toEqual([]);
    expect(result.html).toContain('<button type="button">' + en.common.retry + '</button>');
    expect(result.older).toEqual([]);
  },
);

it('first stable HOME retains exact own composer attribution but opaque continuation does not', async () => {
  const viewer = { kind: 'signed-in', me: { userId: 'fixture-owner' } } as const;
  const native = compilePage(ranked([post], rankedNext, 'MORE'), undefined, viewer, optIn);
  const first = await native.default({ searchParams: Promise.resolve({}) });
  const later = await native.default({ searchParams: Promise.resolve({ cursor: rankedCursor }) });
  expect(findComposer(first, true)).toEqual({
    key: 'owner:fixture-owner',
    owner: 'fixture-owner',
    homeFirstPage: { viewerId: 'fixture-owner', ids: [post.id] },
  });
  expect(findComposer(later, true)).toEqual({
    key: 'owner:fixture-owner',
    owner: 'fixture-owner',
    homeFirstPage: null,
  });
});

it('transports future exact opaque cursors with reserved characters unchanged through URLSearchParams', async () => {
  const current = 'future+token/&=? #';
  const future = 'opaque+/&=next? #';
  const result = await render(
    ranked([post], future, 'MORE'),
    { cursor: current },
    undefined,
    optOut,
  );
  expect(result.requests).toEqual([
    '/api/v1/feed/home/page?' + new URLSearchParams({ limit: '20', cursor: current }).toString(),
  ]);
  expect(result.older).toEqual([
    {
      children: en.common.showOlder,
      href: '/feed?' + new URLSearchParams({ cursor: future }).toString(),
      prefetch: false,
    },
  ]);
  expect(result.restartLinks).toEqual([]);
});

const chronological = (
  kind: 'FOLLOWING' | 'FRIENDS' | 'COMMUNITIES',
  items: unknown[],
  nextCursor: string | null,
) => ({
  kind,
  items,
  nextCursor,
  rankingVersion: 0,
  followedSharePercent: kind === 'FOLLOWING' ? 100 : 0,
});
const chronoScope = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
const chronoPost = { ...post, id: '11111111-1111-4111-8111-111111111111' };
const chronoHref = (tab: string, position?: string) =>
  '/feed?' +
  new URLSearchParams(
    position === undefined ? { tab } : { tab, chronoCursor: position },
  ).toString();
const escapeHref = (href: string) => href.replaceAll('&', '&amp;');

it.each([
  ['following', 'FOLLOWING', '/api/v1/feed/following/page'],
  ['friends', 'FRIENDS', '/api/v1/feed/friends/page'],
] as const)(
  'fresh %s uses exact native signed page, no timestamp fallback',
  async (tab, kind, path) => {
    const next = 'opaque+/?next=';
    const result = await render(
      chronological(kind, [chronoPost], next),
      { tab },
      undefined,
      optOut,
    );
    expect(result.requests).toEqual([`${path}?limit=20`]);
    expect(result.feedOptions).toEqual([chronoScope]);
    expect(result.html).toContain(chronoPost.body);
    expect(result.html).toContain(`data-fixture-feed-kind="${kind}"`);
    expect(result.html).toContain('data-fixture-ranker-version="0"');
    expect(result.older).toEqual([
      { children: en.common.showOlder, href: chronoHref(tab, next), prefetch: false },
    ]);
    expect(result.html).not.toContain(en.feed.caughtUp);
  },
);

it.each([
  ['following', 'FOLLOWING', '/api/v1/feed/following/page'],
  ['friends', 'FRIENDS', '/api/v1/feed/friends/page'],
] as const)(
  'opaque %s empty continuation retains exact route and current position, no extra request',
  async (tab, kind, path) => {
    const current = 'current+/?token=';
    const next = 'next+/?token=';
    const result = await render(
      chronological(kind, [], next),
      { tab, chronoCursor: current },
      undefined,
      optIn,
    );
    expect(result.requests).toEqual([
      `${path}?` + new URLSearchParams({ limit: '20', cursor: current }).toString(),
    ]);
    expect(result.feedOptions).toEqual([chronoScope]);
    expect(result.html).toContain(en.feed.emptyPage);
    expect(result.html).not.toContain(en.feed.emptyHome);
    expect(result.html).not.toContain(en.feed.caughtUp);
    expect(result.older).toEqual([
      { children: en.common.showOlder, href: chronoHref(tab, next), prefetch: false },
    ]);
  },
);

it('explicit old before remains legacy on Following and Friends, including a deliberately empty bookmark', async () => {
  for (const [tab, path] of [
    ['following', '/api/v1/feed/following'],
    ['friends', '/api/v1/feed/friends'],
  ] as const) {
    const result = await render({ items: [post], nextCursor: cursor }, { tab, before: '' });
    expect(result.requests).toEqual([`${path}?limit=20`]);
    expect(result.older[0]).toEqual({
      children: en.common.showOlder,
      href: '/feed?' + new URLSearchParams({ tab, before: cursor }).toString(),
      prefetch: false,
    });
  }
});

it.each([
  { tab: 'home', chronoCursor: 'current' },
  { tab: 'discover', chronoCursor: 'current' },
  { tab: 'communities', chronoCursor: 'current', before: 'legacy' },
  { tab: 'communities', chronoCursor: 'current', cursor: 'home' },
  { tab: 'communities', chronoCursor: ['one', 'two'] },
  { tab: 'friends', chronoCursor: 'current', before: 'legacy' },
  { tab: 'following', chronoCursor: 'current', cursor: 'home' },
  { tab: 'following', chronoCursor: ['one', 'two'] },
  { tab: ['following', 'friends'], chronoCursor: 'current' },
  { tab: 'following', chronoCursor: ' ' },
  { tab: 'following', chronoCursor: '' },
  { tab: 'friends', before: ['one', 'two'] },
])(
  'rejects mixed/duplicate/wrong-tab chronological browser state without a native feed read %j',
  async (params) => {
    const result = await render(null, params);
    expect(result.requests).toEqual([]);
    expect(result.older).toEqual([]);
    expect(result.html).toContain(en.feed.chronologicalReview);
    expect(result.html).not.toContain(en.feed.caughtUp);
  },
);

it.each([
  ['following', '/api/v1/feed/following/page'],
  ['friends', '/api/v1/feed/friends/page'],
] as const)(
  'native invalid %s cursor exposes exact first-tab restart via document link',
  async (tab, path) => {
    const current = 'expired+opaque';
    const error = new ApiError(
      400,
      { error: { code: 'INVALID_CURSOR', message: 'expired synthetic' } },
      'expired',
    );
    const result = await render(null, { tab, chronoCursor: current }, error);
    expect(result.requests).toEqual([
      `${path}?` + new URLSearchParams({ limit: '20', cursor: current }).toString(),
    ]);
    expect(result.html).toContain(en.feed.chronologicalReview);
    expect(result.html).toContain(
      `href="${chronoHref(tab)}" class="nx-btn-secondary mt-16">${en.feed.rankedRestart}</a>`,
    );
    expect(result.restartLinks).toEqual([]); // plain document link, not Next/RSC prefetch
    expect(result.html).not.toContain('chronoCursor=');
    expect(result.older).toEqual([]);
  },
);

it.each([429, 503])(
  'native chronological unavailable %i keeps manual exact same-cursor document GET',
  async (status) => {
    const current = 'current+/?opaque';
    const error = new ApiError(status, undefined, 'Synthetic unavailable');
    const result = await render(null, { tab: 'following', chronoCursor: current }, error);
    expect(result.requests).toEqual([
      '/api/v1/feed/following/page?' +
        new URLSearchParams({ limit: '20', cursor: current }).toString(),
    ]);
    expect(result.html).toContain(
      `href="${escapeHref(chronoHref('following', current))}" class="nx-btn-secondary mt-16">${en.common.retry}</a>`,
    );
    expect(result.retryLinks).toEqual([]);
    expect(result.older).toEqual([]);
    expect(result.html).not.toContain(en.feed.caughtUp);
  },
);

it('backend-first new route failure never falls back to legacy, even when first-page unavailable', async () => {
  const result = await render(
    null,
    { tab: 'friends' },
    new ApiError(404, undefined, 'Synthetic unavailable old route'),
  );
  expect(result.requests).toEqual(['/api/v1/feed/friends/page?limit=20']);
  expect(result.html).toContain(
    `href="${chronoHref('friends')}" class="nx-btn-secondary mt-16">${en.common.retry}</a>`,
  );
  expect(result.older).toEqual([]);
});

it.each([
  chronological('FRIENDS', [chronoPost], null),
  { ...chronological('FOLLOWING', [chronoPost], null), rankingVersion: 1 },
  { ...chronological('FOLLOWING', [chronoPost], null), followedSharePercent: 101 },
  { kind: 'FOLLOWING', items: [chronoPost], followedSharePercent: 100, rankingVersion: 0 },
  chronological('FOLLOWING', [chronoPost], ' '),
  chronological('FOLLOWING', [chronoPost], 'current'),
  chronological('FOLLOWING', [chronoPost, chronoPost], null),
  chronological('FOLLOWING', [{ ...chronoPost, id: 'not-native-uuid' }], null),
  chronological(
    'FOLLOWING',
    [
      { ...chronoPost, id: 'a1111111-1111-4111-8111-111111111111' },
      { ...chronoPost, id: 'A1111111-1111-4111-8111-111111111111' },
    ],
    null,
  ),
  chronological(
    'FOLLOWING',
    Array.from({ length: 21 }, (_, i) => ({ ...chronoPost, id: `row-${i}` })),
    null,
  ),
])(
  'malformed or mismatched native chronological receipt remains unavailable without partial rows %j',
  async (receipt) => {
    const result = await render(receipt, { tab: 'following', chronoCursor: 'current' });
    expect(result.requests).toEqual(['/api/v1/feed/following/page?limit=20&cursor=current']);
    expect(result.html).toContain(en.feed.loadError);
    expect(result.html).not.toContain(chronoPost.body);
    expect(result.html).not.toContain(en.feed.caughtUp);
    expect(result.older).toEqual([]);
  },
);

it('native exhausted last page and first empty state remain distinct; no false continuation', async () => {
  const first = await render(chronological('FOLLOWING', [], null), { tab: 'following' });
  expect(first.html).toContain(en.feed.emptyFollowing);
  expect(first.older).toEqual([]);
  const last = await render(chronological('FOLLOWING', [chronoPost], null), {
    tab: 'following',
    chronoCursor: 'current',
  });
  expect(last.html).toContain(en.feed.caughtUp);
  expect(last.older).toEqual([]);
});

it('new chronological restart copy is localized in Hindi and owner/composer state remains current', async () => {
  const result = await render(
    null,
    { tab: 'friends', chronoCursor: 'expired' },
    new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'expired' } }, 'expired'),
    null,
    'hi',
  );
  expect(result.html).toContain(hi.feed.chronologicalReview);
  expect(result.html).toContain(
    `href="${chronoHref('friends')}" class="nx-btn-secondary mt-16">${hi.feed.rankedRestart}</a>`,
  );
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const screen = compilePage(
    chronological('FRIENDS', [chronoPost], null),
    undefined,
    { kind: 'signed-in', me: { userId: ownerId } },
    optIn,
  );
  const element = await screen.default({ searchParams: Promise.resolve({ tab: 'friends' }) });
  expect(findComposer(element, true)).toEqual({
    key: `owner:${ownerId}`,
    owner: ownerId,
    homeFirstPage: null,
  });
  expect(screen.requests).toEqual(['/api/v1/feed/friends/page?limit=20']);
});

it('fresh Communities opens the actual current native signed feed rather than legacy timestamp route', async () => {
  const receipt = {
    kind: 'COMMUNITIES',
    items: [chronoPost],
    nextCursor: 'new+/?opaque',
    rankingVersion: 0,
    followedSharePercent: 0,
  };
  const result = await render(receipt, { tab: 'communities' }, undefined, optOut);
  expect(result.requests).toEqual(['/api/v1/feed/communities/page?limit=20']);
  expect(result.feedOptions).toEqual([chronoScope]);
  expect(result.older).toEqual([
    {
      children: en.common.showOlder,
      href: chronoHref('communities', receipt.nextCursor),
      prefetch: false,
    },
  ]);
  expect(result.html).toContain(chronoPost.body);
  expect(result.html).toContain('data-fixture-feed-kind="COMMUNITIES"');
  expect(result.html).toContain('data-fixture-ranker-version="0"');
});

it('Communities native empty continuation preserves exact opaque cursor and does not imply no communities', async () => {
  const current = 'current+/?token=',
    next = 'next+/?token=';
  const result = await render(
    chronological('COMMUNITIES', [], next),
    { tab: 'communities', chronoCursor: current },
    undefined,
    optIn,
  );
  expect(result.requests).toEqual([
    '/api/v1/feed/communities/page?' +
      new URLSearchParams({ limit: '20', cursor: current }).toString(),
  ]);
  expect(result.feedOptions).toEqual([chronoScope]);
  expect(result.older).toEqual([
    { children: en.common.showOlder, href: chronoHref('communities', next), prefetch: false },
  ]);
  expect(result.html).toContain(en.feed.emptyPage);
  expect(result.html).not.toContain(en.feed.emptyCommunities);
  expect(result.html).not.toContain(en.feed.caughtUp);
  expect(result.html).not.toContain('href="/communities"');
});

it('Communities first terminal empty retains the existing Discover Communities link, never on an older page', async () => {
  const first = await render(chronological('COMMUNITIES', [], null), { tab: 'communities' });
  expect(first.requests).toEqual(['/api/v1/feed/communities/page?limit=20']);
  expect(first.html).toContain(en.feed.emptyCommunities);
  expect(first.html).toContain('href="/communities"');
  expect(first.older).toEqual([]);
  const older = await render(chronological('COMMUNITIES', [], null), {
    tab: 'communities',
    chronoCursor: 'current',
  });
  expect(older.html).toContain(en.feed.emptyPage);
  expect(older.html).not.toContain(en.feed.emptyCommunities);
  expect(older.html).not.toContain('href="/communities"');
  expect(older.older).toEqual([]);
});

it('explicit Communities timestamp bookmark stays on legacy endpoint and continues legacy before', async () => {
  for (const prior of ['', 'legacy+/?token']) {
    const result = await render(
      { items: [post], nextCursor: cursor },
      { tab: 'communities', before: prior },
    );
    expect(result.requests).toEqual([
      '/api/v1/feed/communities?limit=20' + (prior ? '&before=' + encodeURIComponent(prior) : ''),
    ]);
    expect(result.older).toEqual([
      {
        children: en.common.showOlder,
        href: '/feed?' + new URLSearchParams({ tab: 'communities', before: cursor }).toString(),
        prefetch: false,
      },
    ]);
  }
});

it('native Communities invalid position offers document first-page restart without generic HOME or legacy fallback', async () => {
  const current = 'expired+/?opaque';
  const failure = new ApiError(
    400,
    { error: { code: 'INVALID_CURSOR', message: 'Synthetic expired' } },
    'expired',
  );
  const result = await render(
    null,
    { tab: 'communities', chronoCursor: current },
    failure,
    undefined,
    'hi',
  );
  expect(result.requests).toEqual([
    '/api/v1/feed/communities/page?' +
      new URLSearchParams({ limit: '20', cursor: current }).toString(),
  ]);
  expect(result.html).toContain(hi.feed.chronologicalReview);
  expect(result.html).toContain(
    `href="${chronoHref('communities')}" class="nx-btn-secondary mt-16">${hi.feed.rankedRestart}</a>`,
  );
  expect(result.html).not.toContain('chronoCursor=');
  expect(result.older).toEqual([]);
  expect(result.restartLinks).toEqual([]);
});

it.each([429, 503])(
  'native Communities unavailable %i exposes manual same-cursor document retry and never fallback',
  async (status) => {
    const current = 'current+/?opaque';
    const result = await render(
      null,
      { tab: 'communities', chronoCursor: current },
      new ApiError(status, undefined, 'Synthetic unavailable'),
    );
    expect(result.requests).toEqual([
      '/api/v1/feed/communities/page?' +
        new URLSearchParams({ limit: '20', cursor: current }).toString(),
    ]);
    expect(result.html).toContain(
      `href="${escapeHref(chronoHref('communities', current))}" class="nx-btn-secondary mt-16">${en.common.retry}</a>`,
    );
    expect(result.retryLinks).toEqual([]);
    expect(result.older).toEqual([]);
    expect(result.html).not.toContain(en.feed.emptyCommunities);
  },
);

it('native Communities first-page missing/unavailable route cannot downgrade to legacy', async () => {
  const result = await render(
    null,
    { tab: 'communities' },
    new ApiError(404, undefined, 'Synthetic prior backend'),
  );
  expect(result.requests).toEqual(['/api/v1/feed/communities/page?limit=20']);
  expect(result.html).toContain(
    `href="${chronoHref('communities')}" class="nx-btn-secondary mt-16">${en.common.retry}</a>`,
  );
  expect(result.older).toEqual([]);
});

it.each([
  chronological('FOLLOWING', [chronoPost], null),
  chronological('FRIENDS', [chronoPost], null),
  { ...chronological('COMMUNITIES', [chronoPost], null), followedSharePercent: 1 },
  { ...chronological('COMMUNITIES', [chronoPost], null), rankingVersion: 1 },
  { kind: 'COMMUNITIES', items: [chronoPost], followedSharePercent: 0, rankingVersion: 0 },
  chronological('COMMUNITIES', [chronoPost], 'current'),
  chronological('COMMUNITIES', [chronoPost, chronoPost], null),
])(
  'inconsistent Communities native receipt never renders partial rows or end state %j',
  async (receipt) => {
    const result = await render(receipt, { tab: 'communities', chronoCursor: 'current' });
    expect(result.requests).toEqual(['/api/v1/feed/communities/page?limit=20&cursor=current']);
    expect(result.html).toContain(en.feed.loadError);
    expect(result.html).not.toContain(chronoPost.body);
    expect(result.html).not.toContain(en.feed.caughtUp);
    expect(result.older).toEqual([]);
  },
);

it('Communities signed feed preserves owner-scoped composer and does not claim Home publication settlement', async () => {
  const owner = '11111111-1111-4111-8111-111111111111';
  const screen = compilePage(
    chronological('COMMUNITIES', [chronoPost], null),
    undefined,
    { kind: 'signed-in', me: { userId: owner } },
    optIn,
  );
  const element = await screen.default({ searchParams: Promise.resolve({ tab: 'communities' }) });
  expect(findComposer(element, true)).toEqual({
    key: `owner:${owner}`,
    owner,
    homeFirstPage: null,
  });
  expect(screen.requests).toEqual(['/api/v1/feed/communities/page?limit=20']);
});
