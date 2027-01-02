import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createRequire } from 'node:module';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { postByline } from '@/lib/byline';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import type { PostView } from '@/lib/types';
type Component = typeof import('./ProfileTimelineRows').ProfileTimelineRows;
const transpiled = ts.transpileModule(
  readFileSync(new URL('./ProfileTimelineRows.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
).outputText;
const compiled = {} as { ProfileTimelineRows: Component };
const dependencies: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': createRequire(import.meta.url)('next/link') as unknown,
  '@/app/(app)/PostCard': {
    PostCard: ({ post }: { post: PostView }) =>
      createElement(
        'article',
        null,
        post.id,
        post.state ? createElement('span', null, postByline(post).name) : null,
      ),
  },
};
(
  compileFunction(transpiled, ['exports', 'require']) as (
    mod: typeof compiled,
    require: (path: string) => unknown,
  ) => void
)(compiled, (path) => {
  if (!(path in dependencies)) throw Error('Unexpected profile row dependency: ' + path);
  return dependencies[path];
});
const { ProfileTimelineRows } = compiled;

const base = {
  available: true,
  posts: [],
  anonymous: false,
  handle: 'fixture',
  isSelf: false,
  paged: true,
};

it.each(['media', 'tagged'] as const)(
  'continues an empty current %s page without a false terminal claim',
  (tab) => {
    const t = createTranslator('en', en);
    const olderHref = '/u/fixture?tab=' + tab + '&cursor=fixture-next';
    const html = renderToStaticMarkup(
      createElement(ProfileTimelineRows, { ...base, tab, olderHref, t }),
    );
    expect(html).toContain('href="' + olderHref.replace('&', '&amp;') + '"');
    expect(html).toContain(t('feed.emptyPage'));
    expect(html).toContain(t('common.showOlder'));
    expect(html).not.toContain(t('common.endOfList'));
    expect(html).not.toContain(t(tab === 'media' ? 'profile.emptyMedia' : 'profile.emptyTagged'));
  },
);

it.each(['media', 'tagged'] as const)(
  'reports the genuine empty %s page only when no cursor exists',
  (tab) => {
    const t = createTranslator('hi', hi);
    const html = renderToStaticMarkup(createElement(ProfileTimelineRows, { ...base, tab, t }));
    expect(html).toContain(t(tab === 'media' ? 'profile.emptyMedia' : 'profile.emptyTagged'));
    expect(html).not.toContain(t('common.showOlder'));
  },
);

it('retains ordinary rows, older link and terminal page behavior', () => {
  const t = createTranslator('en', en);
  const posts = [{ id: 'fixture-post' }] as PostView[];
  const next = renderToStaticMarkup(
    createElement(ProfileTimelineRows, {
      ...base,
      posts,
      tab: 'posts',
      olderHref: '/u/fixture?before=fixture-old',
      t,
    }),
  );
  expect(next).toContain('<article>fixture-post</article>');
  expect(next).toContain('href="/u/fixture?before=fixture-old"');
  const done = renderToStaticMarkup(
    createElement(ProfileTimelineRows, { ...base, posts, tab: 'media', t }),
  );
  expect(done).toContain('<article>fixture-post</article>');
  expect(done).toContain(t('common.endOfList'));
  expect(done).not.toContain(t('common.showOlder'));
});

it('does not report an unavailable read as empty', () => {
  const t = createTranslator('en', en);
  const html = renderToStaticMarkup(
    createElement(ProfileTimelineRows, { ...base, available: false, tab: 'tagged', t }),
  );
  expect(html).toBe('');
});

const userId = '11111111-1111-4111-8111-111111111111';
const profilePath = '/api/v1/users/fixture';
const signedPath = '/api/v1/posts/by/' + userId + '/page?limit=20';
const legacyPath = '/api/v1/posts/by/' + userId + '?limit=20';
const profilePageCode = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
).outputText;
function profileFixture({
  params = {},
  receipt = { items: [], nextCursor: null, totalCount: null, empty: true },
  legacy = [],
  owner = false,
  viewerId = userId,
  status,
  locale = 'en',
  denied = false,
}: {
  params?: Record<string, string | string[] | undefined>;
  receipt?: unknown;
  legacy?: unknown;
  owner?: boolean;
  viewerId?: string;
  status?: number;
  locale?: 'en' | 'hi';
  denied?: boolean;
} = {}) {
  const t = createTranslator(locale, locale === 'en' ? en : hi),
    inert = () => null;
  const api = vi.fn((path: string, _options?: unknown): Promise<unknown> => {
    if (path === profilePath && denied)
      return Promise.reject(new ApiError(404, undefined, 'Synthetic absent'));
    if (path === profilePath)
      return Promise.resolve({
        userId,
        handle: 'fixture',
        displayName: 'Synthetic profile',
        isSelf: owner,
      });
    if (path.startsWith(signedPath) && status)
      return Promise.reject(
        new ApiError(
          status,
          status === 400
            ? { error: { code: 'INVALID_CURSOR', message: 'Synthetic expired' } }
            : undefined,
          'Synthetic failure',
        ),
      );
    if (path.startsWith(signedPath)) return Promise.resolve(receipt);
    if (path.startsWith(legacyPath)) return Promise.resolve(legacy);
    if (path.endsWith('/highlights')) return Promise.resolve([]);
    if (path.includes('/media?') || path.includes('/tagged/')) return Promise.resolve(receipt);
    return Promise.reject(Error('Unexpected synthetic profile read ' + path));
  });
  const modules: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': createRequire(import.meta.url)('next/link') as unknown,
    'next/navigation': {
      notFound: () => {
        throw Error('Synthetic absent');
      },
    },
    '@nexora/design-tokens': { brand: { name: 'Synthetic brand' } },
    '@/lib/api': { api, ApiError },
    '@/lib/profile-links': {},
    '@/lib/format': {},
    '@/lib/viewer': {
      getViewer: () =>
        Promise.resolve(
          owner ? { kind: 'signed-in', me: { userId: viewerId } } : { kind: 'anonymous' },
        ),
    },
    '@/lib/seo': { profileIndexable: () => false },
    '@/i18n/server': {
      getT: () => Promise.resolve(t),
      getFormatLocale: () => Promise.resolve('en-IN'),
    },
    '@/app/JsonLd': { JsonLd: inert },
    '@/app/(app)/Avatar': { Avatar: inert },
    './ProfileTimelineRows': { ProfileTimelineRows },
    '@/lib/graph-relationship': { friendRequestProjection: () => null },
    '@/lib/viewer-metadata': {},
    './ProfileActions': { ProfileActions: inert },
    './ProfileCommunities': { ProfileCommunities: inert },
    './ProfileReels': { ProfileReels: inert },
    '@/app/_analytics/TrackEvent': { TrackProfileViewed: inert },
    '@/app/(app)/report-actions': { reportReasons: () => Promise.resolve([]) },
    '@/app/_stories/HighlightsRow': { HighlightsRow: inert },
  };
  const actual = {} as { default: typeof import('./page').default };
  const loadProfile = compileFunction(profilePageCode, ['exports', 'require']) as (
    result: typeof actual,
    find: (path: string) => unknown,
  ) => void;
  loadProfile(actual, (path: string) => {
    if (!(path in modules)) throw Error('Unexpected fixture module ' + path);
    return modules[path];
  });
  return {
    api,
    t,
    async render() {
      return renderToStaticMarkup(
        await actual.default({
          params: Promise.resolve({ handle: 'fixture' }),
          searchParams: Promise.resolve(params),
        }),
      );
    },
  };
}
it('fresh profile Posts reads the exact native signed endpoint', async () => {
  const f = profileFixture();
  await f.render();
  expect(f.api.mock.calls.map(([p]) => p)).toContain(signedPath);
});

const newRow = {
  id: '22222222-2222-4222-8222-222222222222',
  authorId: userId,
  authorHandle: 'fixture',
  authorDisplayName: 'Synthetic author',
  state: 'PUBLISHED',
  pendingApproval: false,
  isOwn: false,
  audience: 'PUBLIC',
  createdAt: '2026-11-01T00:30:00.123456Z',
};
const oldRow = {
  ...newRow,
  id: '33333333-3333-4333-8333-333333333333',
  createdAt: '2026-11-01T00:30:00.123455Z',
};
const envelope = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
  empty: items.length === 0,
});
const signedOptions = (anonymous: boolean) => ({
  anonymous,
  expectedStatus: 200,
  noRetry: true,
  rejectRedirect: true,
});
it('native short page preserves opaque next and full microsecond row order', async () => {
  const token = 'next+/?=';
  const f = profileFixture({ receipt: envelope([newRow, oldRow], token) });
  const html = await f.render();
  expect(html.indexOf(newRow.id)).toBeGreaterThan(-1);
  expect(html.indexOf(newRow.id)).toBeLessThan(html.indexOf(oldRow.id));
  expect(html).toContain(`href="/u/fixture?postsCursor=${encodeURIComponent(token)}"`);
  expect(f.api.mock.calls).toContainEqual([signedPath, signedOptions(true)]);
  expect(f.api.mock.calls.filter(([p]) => p.startsWith(legacyPath))).toHaveLength(0);
});
it('explicit legacy before bookmark remains separate, older timestamp paging is unchanged', async () => {
  const before = '2026-12-01T00:00:00Z';
  const legacy = Array.from({ length: 20 }, (_, i) => ({
    ...newRow,
    id: 'legacy-' + i,
    createdAt: '2026-11-01T00:30:00Z',
  }));
  const f = profileFixture({ params: { before }, legacy });
  const html = await f.render();
  expect(f.api.mock.calls).toContainEqual([
    legacyPath + '&before=' + encodeURIComponent(before),
    { anonymous: true },
  ]);
  expect(f.api.mock.calls.filter(([p]) => p.startsWith(signedPath))).toHaveLength(0);
  expect(html).toContain('legacy-19');
  expect(html).toContain('href="/u/fixture?before=2026-11-01T00%3A30%3A00Z"');
});
it('native older empty terminal renders page-local empty and latest, not no posts globally', async () => {
  const f = profileFixture({ params: { postsCursor: 'current' } });
  const html = await f.render();
  expect(html).toContain(f.t('feed.emptyPage'));
  expect(html).toContain(f.t('common.endOfList'));
  expect(html).toContain(f.t('profile.publicPage.postsLatest'));
  expect(html).not.toContain(f.t('profile.publicPage.emptyOther'));
  expect(html).not.toContain(f.t('common.showOlder'));
});
it.each([
  { postsCursor: ['one', 'two'] },
  { postsCursor: '' },
  { postsCursor: ' ' },
  { postsCursor: 'one', before: '2026-12-01T00:00:00Z' },
  { postsCursor: 'one', cursor: 'other-tab' },
  { before: ['one', 'two'] },
  { before: 'bad' },
])('invalid local Posts position %j does not probe either timeline', async (params) => {
  const f = profileFixture({ params });
  const html = await f.render();
  expect(f.api.mock.calls).toEqual([[profilePath, { anonymous: true }]]);
  expect(html).toContain(f.t('profile.publicPage.postsCursorInvalid'));
  expect(html).toContain(f.t('profile.publicPage.postsLatest'));
  expect(html).not.toContain(f.t('profile.publicPage.emptyOther'));
});
it.each([400, 429, 503, 404])(
  'selected native failure %i keeps exact current retry or explicitly restarts invalid cursor only',
  async (status) => {
    const f = profileFixture({ params: { postsCursor: 'current+/?=' }, status, locale: 'hi' });
    const html = await f.render();
    expect(f.api.mock.calls).toEqual([
      [profilePath, { anonymous: true }],
      [signedPath + '&cursor=current%2B%2F%3F%3D', signedOptions(true)],
    ]);
    expect(html).toContain(
      status === 400 ? f.t('profile.publicPage.postsCursorInvalid') : f.t('profile.loadError'),
    );
    expect(html).toContain(
      `<a href="/u/fixture${status === 400 ? '' : '?postsCursor=current%2B%2F%3F%3D'}" class="nx-btn-secondary mt-16">${f.t(status === 400 ? 'profile.publicPage.postsLatest' : 'common.retry')}</a>`,
    );
    expect(html).not.toContain(f.t('profile.publicPage.emptyOther'));
  },
);
it('own native post permits exact private and Page byline operator withholding, even visually blank Page name', async () => {
  const ownerRow = { ...newRow, isOwn: true, audience: 'PRIVATE' };
  const pageRow = {
    ...oldRow,
    isOwn: true,
    authorId: null,
    authorHandle: null,
    authorDisplayName: null,
    authorPage: {
      pageId: '44444444-4444-4444-8444-444444444444',
      slug: 'synthetic-page',
      name: ' ',
      verified: false,
    },
  };
  const withheld = {
    ...pageRow,
    id: '55555555-5555-4555-8555-555555555555',
    createdAt: '2026-11-01T00:30:00.123454Z',
    authorPage: null,
  };
  const f = profileFixture({
    owner: true,
    receipt: envelope([ownerRow, pageRow, withheld], 'next'),
  });
  const html = await f.render();
  for (const row of [ownerRow, pageRow, withheld]) expect(html).toContain(row.id);
  expect(html.match(/<span>Someone<\/span>/g)).toHaveLength(2);
  expect(html).toContain('href="/u/fixture?postsCursor=next"');
  expect(f.api.mock.calls).toContainEqual([signedPath, signedOptions(false)]);
});
it.each([
  { receipt: [newRow] },
  { receipt: envelope([], 'cursor') },
  { receipt: { ...envelope([newRow]), empty: true } },
  { receipt: { ...envelope([newRow]), totalCount: 1 } },
  { receipt: envelope([newRow], 'current') },
  { receipt: envelope([newRow, newRow]) },
  { receipt: envelope([{ ...newRow, authorId: '33333333-3333-4333-8333-333333333333' }]) },
  { receipt: envelope([{ ...newRow, isOwn: true }]) },
  { receipt: envelope([{ ...newRow, audience: 'FRIENDS' }]) },
  { receipt: envelope([{ ...newRow, state: 'PENDING_APPROVAL' }]) },
  { receipt: envelope([{ ...newRow, createdAt: '2026-11-01T00:30:00.123456001Z' }]) },
  { receipt: envelope([oldRow, newRow]) },
  { receipt: envelope([{ ...newRow, authorId: null, authorPage: null }]) },
  {
    receipt: envelope([
      {
        ...newRow,
        authorId: null,
        authorHandle: null,
        authorDisplayName: null,
        authorPage: { slug: 'synthetic-page', name: 'partial' },
      },
    ]),
  },
  {
    receipt: envelope([
      {
        ...newRow,
        authorPage: {
          pageId: '44444444-4444-4444-8444-444444444444',
          slug: 'synthetic-page',
          name: 'Page',
          verified: false,
        },
      },
    ]),
  },
])(
  'malformed native profile page rejects all rows, no inferred byline or end %j',
  async ({ receipt }) => {
    const f = profileFixture({ params: { postsCursor: 'current' }, receipt });
    const html = await f.render();
    expect(html).toContain(f.t('profile.loadError'));
    expect(html).not.toContain(newRow.id);
    expect(html).not.toContain(oldRow.id);
    expect(html).not.toContain(f.t('common.endOfList'));
    expect(html).not.toContain(f.t('common.showOlder'));
    expect(f.api.mock.calls).toEqual([
      [profilePath, { anonymous: true }],
      [signedPath + '&cursor=current', signedOptions(true)],
    ]);
  },
);
it.each(['media', 'tagged'])(
  'existing %s tab retains exact native generic cursor and never reads profile Posts',
  async (tab) => {
    const f = profileFixture({
      params: { tab, cursor: 'other+/?', postsCursor: 'stale-posts' },
      receipt: envelope([], 'next'),
    });
    const html = await f.render();
    const path =
      tab === 'media'
        ? '/api/v1/posts/by/' + userId + '/media?limit=20&cursor=other%2B%2F%3F'
        : '/api/v1/posts/tagged/' + userId + '?limit=20&cursor=other%2B%2F%3F';
    expect(f.api.mock.calls).toEqual([
      [profilePath, { anonymous: true }],
      [path, { anonymous: true }],
    ]);
    expect(html).toContain(`href="/u/fixture?tab=${tab}&amp;cursor=next"`);
  },
);
it('existing hidden profile never probes signed Posts even for selected cursor', async () => {
  const f = profileFixture({ params: { postsCursor: 'selected' }, denied: true });
  await expect(f.render()).rejects.toThrow('Synthetic absent');
  expect(f.api.mock.calls).toEqual([[profilePath, { anonymous: true }]]);
});

it('own profile has an explicit Creator insights entry without prefetch or series reads', async () => {
  const f = profileFixture({ owner: true });
  const html = await f.render();
  expect(html).toContain('href="/profile/insights"');
  expect(f.api.mock.calls.filter(([path]) => path.includes('/creators/me/'))).toHaveLength(0);
});

it('Creator insights entry is absent for stranger and noncurrent self receipt', async () => {
  for (const f of [
    profileFixture(),
    profileFixture({ owner: true, viewerId: '99999999-9999-4999-8999-999999999999' }),
  ]) {
    expect(await f.render()).not.toContain('href="/profile/insights"');
    expect(f.api.mock.calls.filter(([path]) => path.includes('/creators/me/'))).toHaveLength(0);
  }
});
