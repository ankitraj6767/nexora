import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import { ApiError } from '@/lib/api';
import { postByline } from '@/lib/byline';
import { confirmedOwnPostAuthor } from '@/lib/post-edit-receipt';
import { postEditFields } from './post-edit-fields';
import { standaloneSnapshot } from '@/lib/standalone-audience';
const id = '11111111-1111-4111-8111-111111111111',
  actor = '22222222-2222-4222-8222-222222222222';
const post = {
  id,
  authorId: actor,
  authorHandle: 'fixture',
  body: 'Synthetic post',
  kind: 'TEXT',
  audience: 'PUBLIC',
  isOwn: true,
  viewerCanChangeStandaloneAudience: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  createdAt: '2026-12-01T00:00:00Z',
  entities: [],
  media: [],
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
};
const code = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
type Page = typeof import('./page');
function fixture({
  value = post,
  viewer = { kind: 'signed-in', me: { userId: actor, isSelf: true } },
}: { value?: unknown; viewer?: unknown } = {}) {
  const t = createTranslator('en', en),
    inert = () => null,
    pass = ({ children }: { children: ReactNode }) => createElement(Fragment, null, children);
  const read = vi.fn(
    (path: string, _options?: unknown): Promise<unknown> =>
      path === `/api/v1/posts/${id}`
        ? Promise.resolve(value)
        : path.endsWith('/insights')
          ? Promise.resolve(null)
          : path === '/api/v1/users/fixture'
            ? Promise.resolve(null)
            : Promise.reject(Error('Unexpected synthetic read ' + path)),
  );
  const deps: Record<string, unknown> = {
    'node:crypto': { createHash },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': createRequire(import.meta.url)('next/link') as unknown,
    'next/navigation': {
      notFound: () => {
        throw Error('Synthetic not found');
      },
    },
    '@nexora/design-tokens': { brand: { name: 'Synthetic brand' } },
    '@/lib/api': { api: read, ApiError },
    '@/lib/format': {
      absoluteTime: () => post.createdAt,
      relativeTime: () => 'now',
      audienceLabel: () => 'Public',
    },
    '@/lib/byline': { postByline },
    '@/lib/feelings': { postContextLine: () => null },
    '@/lib/community-removal': {},
    '@/lib/meta': {
      getFeelings: () => Promise.resolve([]),
      getCommentEditWindow: () => Promise.resolve(undefined),
      getCommentGifConfig: () => Promise.resolve(null),
    },
    '@/lib/viewer-metadata': {},
    '@/lib/viewer': { getViewer: () => Promise.resolve(viewer) },
    '@/lib/seo': { postIndexable: () => false },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/app/JsonLd': { JsonLd: inert },
    '@/app/(app)/Avatar': { Avatar: inert },
    '@/app/(app)/PostBody': {
      PostBody: ({ body }: { body: string }) => createElement('p', null, body),
    },
    '@/app/(app)/PostMedia': { PostMedia: inert },
    '@/app/(app)/ReportDialog': { ReportDialog: inert },
    '@/app/(app)/report-actions': { reportReasons: () => Promise.resolve([]) },
    '@/app/_post/PostActions': { PostActions: inert },
    '@/app/_post/PollCard': { PollCard: inert },
    '@/app/_post/SharedPostCard': { SharedPostCard: inert },
    '@/app/_post/LinkPreviewCard': { LinkPreviewCard: inert },
    '@/app/_post/Translatable': { Translatable: pass },
    './CommentThread': { CommentThread: inert },
    './post-comment-read': {
      COMMENT_SORTS: [],
      postCommentSelection: () => ({ sort: 'NEWEST', retryHref: `/p/${id}` }),
      readInitialCommentPage: () => Promise.resolve({ comments: [], nextCursor: null }),
      readHeldComments: () => Promise.resolve([]),
    },
    './HeldComments': { HeldComments: inert },
    './PostOwnerActions': {
      PostOwnerActions: () => createElement('span', null, 'Existing owner controls'),
    },
    './PublishedImageDescriptions': { PublishedImageDescriptions: inert },
    '@/lib/post-edit-receipt': { confirmedOwnPostAuthor },
    '@/lib/standalone-audience': { standaloneSnapshot },
    '@/lib/post-image-description': {},
    './PostEditProjection': { PostEditContent: pass, PostEditProjection: pass },
    './post-edit-fields': { postEditFields },
    './PostInsightsPanel': { PostInsightsPanel: inert },
    './CaptionsPanelBoundary': { CaptionsPanelBoundary: inert },
    './SaveButton': { SaveButton: inert },
    '@/app/_analytics/TrackEvent': { TrackPostOpened: inert },
  };
  const actual = {} as Page;
  const load = compileFunction(code, ['exports', 'require']) as (
    exports: Page,
    find: (name: string) => unknown,
  ) => void;
  load(actual, (path) => {
    if (!(path in deps)) throw Error('Unexpected dependency ' + path);
    return deps[path];
  });
  return {
    read,
    t,
    async render() {
      return renderToStaticMarkup(
        await actual.default({
          params: Promise.resolve({ postId: id }),
          searchParams: Promise.resolve({}),
        }),
      );
    },
  };
}
it('exact native true own detail offers explicit audience navigation without additional native read', async () => {
  const f = fixture();
  const html = await f.render();
  expect(html).toContain(`href="/posts/${id}/audience"`);
  expect(html).toContain('Existing owner controls');
  expect(html).toContain(post.body);
  expect(f.read.mock.calls).toEqual([
    [`/api/v1/posts/${id}`, { anonymous: false }],
    [`/api/v1/posts/${id}/insights`],
  ]);
});

it.each([undefined, false, 'true'])(
  'mixed-version or nonboolean capability %j has no audience affordance, existing actions remain',
  async (flag) => {
    const f = fixture({ value: { ...post, viewerCanChangeStandaloneAudience: flag } });
    const html = await f.render();
    expect(html).not.toContain('/audience');
    expect(html).toContain('Existing owner controls');
    expect(f.read).toHaveBeenCalledTimes(2);
  },
);
it('current actor mismatch in synthetic true receipt never paints the standalone entry', async () => {
  const f = fixture({
    viewer: {
      kind: 'signed-in',
      me: { userId: '33333333-3333-4333-8333-333333333333', isSelf: true },
    },
  });
  const html = await f.render();
  expect(html).not.toContain('/audience');
  expect(html).toContain('Existing owner controls');
});
it('anonymous projection with native flag false keeps ordinary static post intact', async () => {
  const f = fixture({
    value: { ...post, isOwn: false, viewerCanChangeStandaloneAudience: false },
    viewer: { kind: 'anonymous' },
  });
  const html = await f.render();
  expect(html).not.toContain('/audience');
  expect(html).toContain(post.body);
  expect(html).not.toContain('Existing owner controls');
});
