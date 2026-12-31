import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { PollCard } from '../poll-card-test-fixture';
import * as receipts from './insights-receipt';
import * as formats from '@/lib/format';
import * as captionReceipt from './published-caption-receipt';
import * as postReceipt from '../post-receipt';
import type { PostMediaRead } from '@/lib/post-media-preview';
type Page = typeof import('./page').default;
type Comments = typeof import('./PostComments').PostComments;
const postId = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const commentId = '00000000-0000-4000-8000-000000000003';
const date = '2026-12-25T00:00:00Z';
const post = {
  id: postId,
  body: 'Synthetic caption',
  audience: 'PRIVATE',
  createdAt: date,
  reactionCount: 3,
};
const insights = {
  postId,
  reactions: 3,
  comments: 1,
  shares: 0,
  reposts: 0,
  quotes: 0,
  impressions: 5,
  uniqueViewers: 4,
  asOf: date,
};
const comment = {
  id: commentId,
  postId,
  authorId: other,
  depth: 0,
  state: 'PUBLISHED',
  pinned: false,
  isOwn: false,
  canModerate: true,
  body: 'Synthetic comment',
  reactionCount: 0,
  replyCount: 0,
  createdAt: date,
  replies: [],
};
function load<T>(file: string, name: string, deps: Record<string, unknown>): T {
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const run = compileFunction(source, ['exports', 'require']) as (
    out: Record<string, unknown>,
    dep: (n: string) => unknown,
  ) => void;
  const out: Record<string, unknown> = {};
  run(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return out[name] as T;
}
const ui = {
  PageHeader: ({ title }: { title: string }) => createElement('h1', null, title),
  ErrorNote: ({ message }: { message: string }) => createElement('p', { role: 'alert' }, message),
  AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Access denied: ${what}`),
  StatTile: ({ label, value }: { label: string; value: unknown }) =>
    createElement('p', null, `${label}: ${String(value)}`),
};
function base(api: unknown) {
  return {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    'next/navigation': {
      notFound: () => {
        throw Error('NOT_FOUND');
      },
    },
    '@/lib/api': {
      api,
      ApiError,
      redirectUnauthenticated: () => {
        throw Error('AUTH');
      },
    },
    '@/lib/format': formats,
    '@/components/ui': ui,
    './insights-receipt': receipts,
    '../PollCard': { PollCard },
  };
}
async function renderPost(
  values: unknown[],
  query: { comments?: string | string[]; commentSort?: string | string[] } = {},
) {
  const api = vi.fn<(path: string, options: unknown) => Promise<unknown>>();
  for (const v of values) {
    if (v instanceof Error) api.mockRejectedValueOnce(v);
    else api.mockResolvedValueOnce(v);
  }
  const captionForPost = load<typeof import('./published-caption-read').captionForPost>(
    './published-caption-read.ts',
    'captionForPost',
    {
      '@/lib/api': { api },
      '../post-receipt': postReceipt,
      './published-caption-receipt': captionReceipt,
    },
  );
  const Page = load<Page>('./page.tsx', 'default', {
    ...base(api),
    './PostComments': {
      PostComments: ({ sort, cursor }: { sort?: unknown; cursor?: unknown }) =>
        createElement(
          'p',
          { 'data-sort': JSON.stringify(sort), 'data-cursor': JSON.stringify(cursor) },
          'Synthetic comments panel',
        ),
    },
    './published-caption-read': { captionForPost },
    './PublishedCaptionEditor': {
      PublishedCaptionEditor: ({ initial }: { initial: captionReceipt.PublishedCaption }) =>
        createElement('p', null, 'Synthetic caption editor: ' + initial.body),
    },
    '@/components/PostMediaPreview': {
      PostMediaPreview: ({ media }: { media: PostMediaRead }) =>
        createElement(
          'p',
          { 'data-media': media.status },
          media.status === 'ready'
            ? media.items.map((item) => item.id).join(',')
            : 'Unconfirmed media fixture',
        ),
    },
  });
  const node = await Page({
    params: Promise.resolve({ postId }),
    searchParams: Promise.resolve(query),
  });
  return { api, html: renderToStaticMarkup(node) };
}
it('wrong post receipt never asks insights or comments and never renders foreign caption', async () => {
  const { api, html } = await renderPost([{ ...post, id: other, body: 'Wrong target content' }]);
  expect(html).toContain('The post could not be confirmed');
  expect(html).not.toContain('Wrong target content');
  expect(html).not.toContain('Synthetic comments panel');
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/posts/${postId}`, {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('wrong post analytics and failed mix are unavailable, never positive zero reaction claim', async () => {
  const { api, html } = await renderPost([
    post,
    { ...insights, postId: other },
    new Error('transport'),
  ]);
  expect(html).toContain('The post analytics could not be confirmed.');
  expect(html).toContain('The reaction breakdown could not be confirmed.');
  expect(html).not.toContain('No reactions on this post yet.');
  expect(html).not.toContain('Impressions:');
  expect(api).toHaveBeenCalledTimes(3);
});
it('exact positive analytics and authoritative empty mix render truthfully', async () => {
  const { html } = await renderPost([post, insights, { total: 0, breakdown: {} }]);
  expect(html).toContain('Impressions: 5');
  expect(html).toContain('No reactions on this post yet.');
});
it('native insights refusal remains distinct from malformed data and native404 not-found', async () => {
  const { html } = await renderPost([
    post,
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    { total: 0, breakdown: {} },
  ]);
  expect(html).toContain('Access denied: this post');
  await expect(
    renderPost([
      post,
      new ApiError(404, { error: { code: 'POST_NOT_FOUND', message: 'Missing' } }, ''),
    ]),
  ).rejects.toThrow('NOT_FOUND');
});
async function renderComments(
  held: unknown,
  thread: unknown,
  next: string | null = null,
  cursor?: string | string[],
  sort?: string | string[],
) {
  const api = vi.fn((path: string, opts: { onHeaders?: (headers: Headers) => void }) => {
    if (path.endsWith('/held')) {
      if (held instanceof Error) return Promise.reject(held);
      return Promise.resolve(held);
    }
    if (thread instanceof Error) return Promise.reject(thread);
    opts.onHeaders?.(new Headers(next === null ? {} : { 'X-Next-Cursor': next }));
    return Promise.resolve(thread);
  });
  const Comments = load<Comments>('./PostComments.tsx', 'PostComments', {
    ...base(api),
    '../../comments/HeldCommentCard': {
      HeldCommentCard: ({ comment: value }: { comment: { gifPreview?: { status: string } } }) =>
        createElement('p', null, 'Held control', value.gifPreview?.status),
    },
    '@/components/CommentGifPreview': {
      CommentGifPreview: ({ gif }: { gif: { status: string } }) =>
        createElement('p', null, 'GIF preview ' + gif.status),
    },
    '../../comments/ModerationButton': {
      ModerationButton: ({ label, fields }: { label: string; fields: Record<string, string> }) =>
        createElement(
          'button',
          { 'data-post': fields.postId, 'data-comment': fields.commentId },
          label,
        ),
      ModerationGroup: ({ children }: { children: ReactNode }) =>
        createElement(Fragment, null, children),
    },
    '../../comments/actions': {
      deleteComment: vi.fn(),
      hideComment: vi.fn(),
      restrictAccount: vi.fn(),
      setCommentPinned: vi.fn(),
    },
  });
  return { api, html: renderToStaticMarkup(await Comments({ postId, cursor, sort })) };
}
it('exact own thread shows correct target moderation and opaque cursor, malformed next header withholds list', async () => {
  const valid = await renderComments([], [comment], 'abc_123-xyz');
  expect(valid.html).toContain('Hide');
  expect(valid.html).toContain(`data-post="${postId}"`);
  expect(valid.html).toContain(`data-comment="${commentId}"`);
  expect(valid.html).toContain('comments=abc_123-xyz');
  const bad = await renderComments([], [comment], 'bad/value');
  expect(bad.html).toContain('The current comment list could not be confirmed.');
  expect(bad.html).not.toContain('Synthetic comment');
  expect(bad.html).not.toContain('Older comments');
});
it('wrong post comment never renders unrelated content/actions or fake empty', async () => {
  const result = await renderComments(
    [],
    [{ ...comment, postId: other, body: 'Other post comment' }],
  );
  expect(result.html).toContain('The current comment list could not be confirmed.');
  expect(result.html).not.toContain('Other post comment');
  expect(result.html).not.toContain('No published comments on this post yet.');
  expect(result.html).not.toContain('Restrict commenter');
});
it('native non-author or malformed held queue prevents forged comment flag from offering moderation', async () => {
  for (const held of [
    new ApiError(404, { error: { code: 'POST_NOT_FOUND', message: 'Missing' } }, ''),
    null,
  ]) {
    const result = await renderComments(held, [comment]);
    expect(result.html).toContain('Synthetic comment');
    expect(result.html).not.toContain('Restrict commenter');
    expect(result.html).not.toContain('Held control');
  }
});
it('expired or malformed cursor provides newest comments recovery, no fake empty and no read for malformed cursor', async () => {
  const result = await renderComments([], [], null, 'bad/value');
  expect(result.api).toHaveBeenCalledTimes(1);
  expect(result.html).toContain('Return to the newest comments.');
  expect(result.html).toContain('Newest comments');
  expect(result.html).not.toContain('No more comments.');
});

it('exact post carries native attachment receipt to preview, missing media not falsely empty', async () => {
  const media = { id: other, kind: 'IMAGE', status: 'READY', renditions: [] };
  const ready = await renderPost([
    { ...post, body: null, media: [media] },
    insights,
    { total: 0, breakdown: {} },
  ]);
  expect(ready.html).toContain('data-media="ready"');
  expect(ready.html).toContain(other);
  expect(ready.html).toContain('(no caption)');
  const unknown = await renderPost([post, insights, { total: 0, breakdown: {} }]);
  expect(unknown.html).toContain('Unconfirmed media fixture');
});

it('authorized GIF-only published and held rows do not render fake muted/empty text; unavailable explicit', async () => {
  const raw = { ...comment, body: '', gifUnavailable: true };
  const result = await renderComments([{ ...raw, state: 'HELD' }], [raw]);
  expect(result.html).toContain('Held controlunavailable');
  expect(result.html).toContain('GIF preview unavailable');
  expect(result.html).not.toContain('Collapsed by your muted words.');
});

it('only exact current personal published owner within native edit window mounts caption editor', async () => {
  const createdAt = new Date(Date.now() - 1000).toISOString();
  const owned = {
    ...post,
    createdAt,
    isOwn: true,
    authorId: other,
    state: 'PUBLISHED',
    pendingApproval: false,
    kind: 'TEXT',
    media: [],
  };
  const r = await renderPost([
    owned,
    insights,
    { total: 0, breakdown: {} },
    { userId: other, isSelf: true },
    { postBodyMaxChars: 5000, postEditWindowSeconds: 3600 },
  ]);
  expect(r.html).toContain('Synthetic caption editor: Synthetic caption');
  const foreign = await renderPost([
    { ...owned, isOwn: false },
    insights,
    { total: 0, breakdown: {} },
  ]);
  expect(foreign.html).not.toContain('Synthetic caption editor');
  expect(foreign.api).toHaveBeenCalledTimes(3);
});

it('authorized current place shows only the exact textual name, never attached coordinates', async () => {
  const { html } = await renderPost([
    { ...post, location: { name: 'Synthetic plaza', lat: 12.345, lon: 98.765 } },
    insights,
    { total: 0, breakdown: {} },
  ]);
  expect(html).toContain('Place: Synthetic plaza');
  expect(html).not.toContain('12.345');
  expect(html).not.toContain('98.765');
});

it('selected native post read renders stored privacy with exact page-legacy and unavailable wording, no new reads', async () => {
  const legacy = {
    ...post,
    authorId: null,
    authorPage: { pageId: other, name: 'Synthetic page' },
    replySettings: 'FOLLOWERS',
    allowReshare: false,
  };
  const page = await renderPost([legacy, insights, { total: 0, breakdown: {} }]);
  expect(page.html).toContain(
    'Legacy account-relationship setting (not page followers or friends)',
  );
  expect(page.html).toContain('Reshare setting: Not allowed.');
  expect(page.api).toHaveBeenCalledTimes(3);
  const malformed = await renderPost([post, insights, { total: 0, breakdown: {} }]);
  expect(malformed.html).toContain('Reply and reshare settings unavailable.');
  expect(malformed.api).toHaveBeenCalledTimes(3);
});

it.each(['NEWEST', 'RELEVANT', 'OLDEST', 'MOST_LIKED'])(
  'passes exact selected sort and native cursor, with same-order recovery: %s',
  async (sort) => {
    const result = await renderComments([], [comment], 'successor_opaque', 'current_opaque', sort);
    expect(result.api).toHaveBeenNthCalledWith(
      2,
      `/api/v1/posts/${postId}/comments?sort=${sort}&limit=20&cursor=current_opaque`,
      expect.objectContaining({ expectedStatus: 200 }),
    );
    expect(result.html).toContain(`value="${sort}" selected=""`);
    expect(result.html).toContain(
      'comments=successor_opaque' + (sort === 'NEWEST' ? '' : '&amp;commentSort=' + sort),
    );
    expect(result.html).toContain(`action="/content/${postId}"`);
    expect(result.html).not.toContain('name="comments"');
    expect(result.html).toContain('Synthetic comment');
  },
);
it.each(['bad', '', ['NEWEST', 'OLDEST']])(
  'invalid or duplicate sort does not query the published thread: %j',
  async (sort) => {
    const result = await renderComments([], [comment], null, 'valid_cursor', sort);
    expect(result.api).toHaveBeenCalledTimes(1);
    expect(result.html).toContain('Choose a supported comment order.');
    expect(result.html).toContain('Newest comments');
    expect(result.html).not.toContain('Synthetic comment');
  },
);
it('empty nonterminal page retains opaque continuation, repeated/duplicate cursors never claim the thread ended', async () => {
  const empty = await renderComments([], [], 'next_opaque', 'current_opaque', 'MOST_LIKED');
  expect(empty.html).toContain(
    'No published comments on this page. More comments may be available.',
  );
  expect(empty.html).toContain('comments=next_opaque&amp;commentSort=MOST_LIKED');
  expect(empty.html).not.toContain('No more comments.');
  const repeated = await renderComments(
    [],
    [comment],
    'current_opaque',
    'current_opaque',
    'MOST_LIKED',
  );
  expect(repeated.html).toContain('The current comment list could not be confirmed.');
  expect(repeated.html).not.toContain('Synthetic comment');
  const duplicate = await renderComments([], [], null, ['a', 'b'], 'OLDEST');
  expect(duplicate.api).toHaveBeenCalledTimes(1);
  expect(duplicate.html).toContain('Return to the first comments in this order.');
  expect(duplicate.html).not.toContain('No more comments.');
});
it('selected post route forwards the exact query including duplicate values to the comments panel', async () => {
  const result = await renderPost([post, insights, { total: 0, breakdown: {} }], {
    comments: ['a', 'b'],
    commentSort: 'OLDEST',
  });
  expect(result.html).toContain('data-sort="&quot;OLDEST&quot;"');
  expect(result.html).toContain('data-cursor="[&quot;a&quot;,&quot;b&quot;]"');
});
