import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readVideoCaptions } from './caption-inventory';
import type { LibraryRead } from './library-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());
type Page = typeof import('./page').default;
const ownerId = '00000000-0000-4000-8000-000000000001';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Page },
  dep: (name: string) => unknown,
) => void;
async function render(
  result: LibraryRead,
  cursor?: string,
  kind?: string | string[],
  status?: string | string[],
  captions?: string | string[],
) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './library-read': { readLibrary: read },
    './caption-inventory': { readVideoCaptions },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      EmptyState: ({ title, body, action }: { title: string; body: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('p', null, title, body), action),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Denied: ${what}`),
    },
    './LibraryUploader': {
      LibraryUploader: ({ ownerId }: { ownerId: string }) =>
        createElement('button', { 'data-owner': ownerId }, 'Upload fixture'),
    },
    './MediaLibraryCard': {
      MediaLibraryCard: ({
        ownerId,
        item,
        where,
        captionsHref,
      }: {
        ownerId: string;
        item: { media: { id: string } };
        where: { label: string; href?: string };
        captionsHref?: string;
      }) =>
        createElement(
          'li',
          { 'data-id': item.media.id, 'data-item-owner': ownerId },
          where.label,
          where.href ?? '',
          captionsHref ? createElement('a', { href: captionsHref }, 'View captions') : null,
        ),
    },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    read,
    html: renderToStaticMarkup(
      await out.default({ searchParams: Promise.resolve({ cursor, kind, status, captions }) }),
    ),
  };
}

it('valid own library assets retain upload and attachment link; free assets remain shown', async () => {
  const id = '00000000-0000-4000-8000-000000000002';
  const item = {
    media: { id, kind: 'IMAGE', status: 'READY', renditions: [] },
    createdAt: '2026-12-26T00:00:00Z',
  };
  const result = await render({
    status: 'ready',
    ownerId,
    page: {
      items: [
        { ...item, attachedToType: 'POST', attachedToId: id },
        { ...item, media: { ...item.media, id: '00000000-0000-4000-8000-000000000003' } },
      ],
      nextCursor: 'older_cursor',
    },
  });
  expect(result.html).toContain('Upload fixture');
  expect(result.html).toContain('data-item-owner="' + ownerId + '"');
  expect(result.html).toContain('data-owner="' + ownerId + '"');
  expect(result.html).toContain('A post');
  expect(result.html).toContain('/content/' + id);
  expect(result.html).toContain('Not used anywhere');
  expect(result.html).toContain('Older files');
});
it('native denied or unavailable never shows uploader, empty success, or controls', async () => {
  for (const state of [
    { status: 'denied', error: 'Denied' },
    { status: 'unavailable', error: 'Unavailable' },
  ] as const) {
    const result = await render(state, 'stale_cursor');
    expect(result.read).toHaveBeenCalledExactlyOnceWith('stale_cursor');
    expect(result.html).not.toContain('Upload fixture');
    expect(result.html).not.toContain('No uploads yet');
    expect(result.html).not.toContain('data-id');
    expect(result.html).toContain(
      state.status === 'denied' ? 'Denied: your media library' : 'Back to the newest',
    );
  }
});
it('genuine empty and filtered empty with continuation do not conflate', async () => {
  const empty = await render({ status: 'ready', ownerId, page: { items: [], nextCursor: null } });
  expect(empty.html).toContain('No uploads yet');
  const filtered = await render({
    status: 'ready',
    ownerId,
    page: { items: [], nextCursor: 'older_cursor' },
  });
  expect(filtered.html).toContain('No files on this page');
  expect(filtered.html).toContain('Older files');
  expect(filtered.html).not.toContain('No uploads yet');
});

it('filters only the returned page by both type and status and preserves paging', async () => {
  const id = '00000000-0000-4000-8000-000000000002';
  const result: LibraryRead = {
    status: 'ready',
    ownerId,
    page: {
      items: [
        {
          media: { id, kind: 'IMAGE', status: 'READY', renditions: [] },
          createdAt: '2026-12-26T00:00:00Z',
        },
        {
          media: {
            id: '00000000-0000-4000-8000-000000000003',
            kind: 'IMAGE',
            status: 'PROCESSING',
            renditions: [],
          },
          createdAt: '2026-12-25T00:00:00Z',
        },
        {
          media: {
            id: '00000000-0000-4000-8000-000000000004',
            kind: 'VIDEO',
            status: 'READY',
            renditions: [],
          },
          createdAt: '2026-12-24T00:00:00Z',
        },
      ],
      nextCursor: 'older_cursor',
    },
  };
  const match = await render(result, 'current_cursor', 'IMAGE', 'READY');
  expect(match.read).toHaveBeenCalledExactlyOnceWith('current_cursor');
  expect(match.html).toContain('Filter the files on this page only.');
  expect(match.html).toContain('1 of 3 files on this page match.');
  expect(match.html).toContain('data-id="' + id + '"');
  expect(match.html).not.toContain('data-id="00000000-0000-4000-8000-000000000003"');
  expect(match.html).not.toContain('data-id="00000000-0000-4000-8000-000000000004"');
  expect(match.html).toContain('name="cursor" value="current_cursor"');
  expect(match.html).toContain('/library?cursor=older_cursor&amp;kind=IMAGE&amp;status=READY');
  expect(match.html).toContain('/library?kind=IMAGE&amp;status=READY');
  const noMatch = await render(result, 'current_cursor', 'GIF', 'READY');
  expect(noMatch.html).toContain('No matching files on this page');
  expect(noMatch.html).toContain('/library?cursor=older_cursor&amp;kind=GIF&amp;status=READY');
  expect(noMatch.html).not.toContain('No uploads yet');
  const malformed = await render(result, 'current_cursor', ['IMAGE', 'VIDEO'], 'READY');
  expect(malformed.html).toContain('These library filters are not available.');
  expect(malformed.html).not.toContain('data-id=');
  expect(malformed.html).toContain('/library?cursor=current_cursor');
});

const videoId = '00000000-0000-4000-8000-000000000004';
const imageId = '00000000-0000-4000-8000-000000000005';
const captionId = '00000000-0000-4000-8000-000000000006';
const ready: LibraryRead = {
  status: 'ready',
  ownerId,
  page: {
    items: [
      {
        media: { id: videoId, kind: 'VIDEO', status: 'READY', renditions: [] },
        createdAt: '2026-12-26T00:00:00Z',
      },
      {
        media: { id: imageId, kind: 'IMAGE', status: 'READY', renditions: [] },
        createdAt: '2026-12-25T00:00:00Z',
      },
    ],
    nextCursor: 'older_cursor',
  },
};
const own = { isSelf: true, userId: ownerId };
const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
const nativeTrack = {
  language: 'en-US',
  label: 'English (CC)',
  captionAssetId: captionId,
  url: 'https://fixture.example/signed?sig=not-rendered',
  expiresAt: '2099-01-01T00:00:00Z',
  createdAt: '2026-12-26T00:00:00Z',
};

it('ordinary library render offers only the video caption selection with current filter/cursor and no read', async () => {
  const result = await render(ready, 'current_cursor', 'VIDEO', 'READY');
  expect(result.html).toContain(
    '/library?cursor=current_cursor&amp;kind=VIDEO&amp;status=READY&amp;captions=' + videoId,
  );
  expect(result.html).not.toContain('Caption tracks for the selected video');
  expect(api).not.toHaveBeenCalled();
});

it('explicit selected video renders current native tracks with exact reads, no signed URL or caption asset ID', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce([nativeTrack])
    .mockResolvedValueOnce(own);
  const result = await render(ready, 'current_cursor', 'VIDEO', 'READY', videoId);
  expect(result.html).toContain('Caption tracks for the selected video');
  expect(result.html).toContain('English (CC)');
  expect(result.html).toContain('(en-US)');
  expect(result.html).toContain('Playback link available at last check');
  expect(result.html).not.toContain('fixture.example');
  expect(result.html).not.toContain('not-rendered');
  expect(result.html).not.toContain(captionId);
  expect(result.html).toContain('/library?cursor=current_cursor&amp;kind=VIDEO&amp;status=READY');
  expect(result.read).toHaveBeenCalledExactlyOnceWith('current_cursor');
  expect(api).toHaveBeenCalledTimes(3);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', READ);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/media/' + videoId + '/captions', READ);
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/users/me', READ);
});

it.each([imageId, 'not-on-page', [videoId, videoId], ''])(
  'invalid or non-video selection never requests tracks: %j',
  async (selection) => {
    const result = await render(ready, undefined, undefined, undefined, selection);
    expect(result.html).toContain('That video is not on this page');
    expect(result.html).not.toContain('No caption tracks have been added');
    expect(api).not.toHaveBeenCalled();
  },
);

it('filtering out selected video never reads it', async () => {
  const result = await render(ready, undefined, 'IMAGE', 'READY', videoId);
  expect(result.html).toContain('That video is not on this page');
  expect(api).not.toHaveBeenCalled();
});

it('empty tracks, unavailable playback, malformed receipts and denied remain distinct', async () => {
  vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce([]).mockResolvedValueOnce(own);
  expect((await render(ready, undefined, undefined, undefined, videoId)).html).toContain(
    'No caption tracks have been added',
  );
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce([{ ...nativeTrack, url: null, expiresAt: null }])
    .mockResolvedValueOnce(own);
  expect((await render(ready, undefined, undefined, undefined, videoId)).html).toContain(
    'No current playback link',
  );
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce([{ ...nativeTrack, label: 2 }])
    .mockResolvedValueOnce(own);
  const unknown = await render(ready, 'current_cursor', 'VIDEO', 'READY', videoId);
  expect(unknown.html).toContain('The caption tracks could not be confirmed');
  expect(unknown.html).toContain('Retry caption list');
  expect(unknown.html).toContain(
    '/library?cursor=current_cursor&amp;kind=VIDEO&amp;status=READY&amp;captions=' + videoId,
  );
  expect(unknown.html).not.toContain('No caption tracks have been added');
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
  expect((await render(ready, undefined, undefined, undefined, videoId)).html).toContain(
    'Denied: this video&#x27;s caption tracks',
  );
});

it('switching owner before or after native list cannot render the previous receipt', async () => {
  const changed = { isSelf: true, userId: imageId };
  vi.mocked(api).mockResolvedValueOnce(changed);
  let result = await render(ready, undefined, undefined, undefined, videoId);
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', READ);
  expect(result.html).toContain('The caption tracks could not be confirmed');
  vi.mocked(api)
    .mockReset()
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce([nativeTrack])
    .mockResolvedValueOnce(changed);
  result = await render(ready, undefined, undefined, undefined, videoId);
  expect(api).toHaveBeenCalledTimes(3);
  expect(result.html).toContain('The caption tracks could not be confirmed');
  expect(result.html).not.toContain('English (CC)');
});
