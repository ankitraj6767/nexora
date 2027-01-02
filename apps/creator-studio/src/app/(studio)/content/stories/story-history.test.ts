import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import type { ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import * as format from '@/lib/format';
import * as history from './story-history-read';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001';
const foreign = '00000000-0000-4000-8000-000000000002';
const liveId = '00000000-0000-4000-8000-000000000006';
const expiredId = '00000000-0000-4000-8000-000000000005';
const archiveId = '00000000-0000-4000-8000-000000000004';
const now = Date.parse('2026-12-31T00:00:00Z');
const read = { expectedStatus: 200, cache: 'no-store' };
const own = { userId: owner, isSelf: true };
const current = 'current_opaque-CURSOR';
const next = 'next_opaque-CURSOR';

const live = {
  id: liveId,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  textBody: 'Own <story> & text',
  createdAt: '2026-12-30T12:00:00.123456789Z',
  expiresAt: '2026-12-31T12:00:00Z',
  archivedAt: null,
  viewCount: 12,
  reactionCount: 0,
};
const expired = {
  ...live,
  id: expiredId,
  kind: 'PHOTO',
  audience: 'PUBLIC',
  textBody: null,
  createdAt: '2026-12-28T12:00:00Z',
  expiresAt: '2026-12-29T12:00:00Z',
  viewCount: 0,
  reactionCount: 2,
  media: { renditions: [{ url: 'https://fixture.invalid/signed?sig=private' }] },
  stickers: [{ payload: { mentioned: 'not-projected-viewer' } }],
};
const archived = {
  ...live,
  id: archiveId,
  kind: 'VIDEO',
  audience: 'CLOSE_FRIENDS',
  textBody: 'Older video caption',
  createdAt: '2026-12-25T12:00:00Z',
  expiresAt: '2026-12-26T12:00:00Z',
  archivedAt: '2026-12-29T12:00:00Z',
  viewCount: 1234,
  reactionCount: 17,
  media: null,
  authorHandle: 'not-projected-author',
};
function page(items: unknown[], nextCursor: unknown = null) {
  return { items, nextCursor, totalCount: null, empty: items.length === 0 };
}
function response(reply: unknown, actor = own) {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce(reply)
    .mockResolvedValueOnce(actor);
}
function component<T>(file: URL, deps: Record<string, unknown>): T {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const load = compileFunction(compiled, ['exports', 'require']) as (
    out: Record<string, unknown>,
    dependency: (name: string) => unknown,
  ) => void;
  const out = {};
  load(out, (name) => {
    if (name === 'react/jsx-runtime') return { Fragment, jsx, jsxs };
    if (!(name in deps)) throw new Error('Unexpected fixture dependency: ' + name);
    return deps[name];
  });
  return out as T;
}
const ui = component<typeof import('@/components/ui')>(
  new URL('../../../../components/ui.tsx', import.meta.url),
  { '@/lib/format': format },
);
const { default: Route } = component<typeof import('./page')>(
  new URL('./page.tsx', import.meta.url),
  {
    '@/components/ui': ui,
    '@/lib/format': format,
    './story-history-read': history,
    'next/link': {
      default: ({
        href,
        children,
        prefetch,
      }: {
        href: string;
        children: ReactNode;
        prefetch?: boolean;
      }) => jsx('a', { href, children, 'data-prefetch': String(prefetch) }),
    },
  },
);
async function render(cursor?: string | string[]) {
  return renderToStaticMarkup(await Route({ searchParams: Promise.resolve({ cursor }) }));
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => vi.restoreAllMocks());

it('renders actual server route live/expired/archived own metadata, full current read fence, and no media or viewer data', async () => {
  response(page([live, expired, archived], next));
  const html = await render(current);
  expect(html).toContain('Text story · Live window');
  expect(html).toContain('Photo story · Expired');
  expect(html).toContain('Video story · Archived');
  expect(html).toContain('Own &lt;story&gt; &amp; text');
  expect(html).toContain('Older video caption');
  expect(html).toContain('Original audience: Close friends');
  expect(html).toContain('Created (UTC)');
  expect(html).toContain('dateTime="2026-12-30T12:00:00.123456789Z"');
  expect(html).toContain('Archived (UTC)');
  expect(html).toContain('dateTime="2026-12-29T12:00:00Z"');
  expect(html).toContain('1,234');
  expect(html).toContain('Views');
  expect(html).toContain('Reactions');
  expect(html).toContain('Media preview is not included in this history.');
  expect(html).not.toContain('fixture.invalid');
  expect(html).not.toContain('not-projected');
  expect(html).not.toContain(liveId);
  expect(html).not.toMatch(/<video|<img|method="post"|Restore|Delete/);
  expect(html).toContain('<form action="/content" method="get">');
  expect(html).toContain('<a href="/content/stories?cursor=' + next + '"');
  expect(html).toContain('Back to the newest stories');
  expect(api).toHaveBeenCalledTimes(3);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/stories/archive?limit=30&cursor=' + current,
    read,
  );
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/users/me', read);
});

it('native explicit null cursor is terminal; genuine empty vs empty continuation with no automatic next read', async () => {
  response(page([]));
  const empty = await render();
  expect(empty).toContain('No stories in your history');
  expect(empty).not.toContain('Older stories');
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/stories/archive?limit=30', read);
  vi.mocked(api).mockReset();
  response(page([], next));
  const ongoing = await render();
  expect(ongoing).toContain('No stories on this page');
  expect(ongoing).not.toContain('No stories in your history');
  expect(ongoing).toContain('Older stories');
  expect(api).toHaveBeenCalledTimes(3);
  vi.mocked(api).mockReset();
  response(page([]));
  const terminal = await render(current);
  expect(terminal).toContain('No stories on this page');
  expect(terminal).not.toContain('Older stories');
  expect(terminal).toContain('Back to the newest stories');
});

it.each(['', 'bad/path', 'space cursor', [current, next], 'x'.repeat(1025)])(
  'invalid or duplicate cursor never reads a native page: %j',
  async (cursor) => {
    const html = await render(cursor);
    expect(html).toContain('This story history page is no longer available.');
    expect(html).toContain('Back to the newest stories');
    expect(api).not.toHaveBeenCalled();
  },
);

it('native invalid cursor resets, unknown native or transport failure retries same opaque cursor, denial is not empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Synthetic' } }, ''),
    );
  const invalid = await render(current);
  expect(invalid).toContain('This story history page is no longer available.');
  expect(invalid).not.toContain('Try again');
  expect(api).toHaveBeenCalledTimes(2);
  for (const failure of [new ApiError(503, undefined, 'Synthetic'), new TypeError('Synthetic')]) {
    vi.mocked(api).mockReset().mockResolvedValueOnce(own).mockRejectedValueOnce(failure);
    const unavailable = await render(current);
    expect(unavailable).toContain('Your story history could not be confirmed.');
    expect(unavailable).toContain('name="cursor" value="' + current + '"');
    expect(unavailable).toContain('Try again');
    expect(unavailable).not.toContain('No stories in your history');
    expect(api).toHaveBeenCalledTimes(2);
  }
  vi.mocked(api)
    .mockReset()
    .mockResolvedValueOnce(own)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Synthetic'));
  const denied = await render(current);
  expect(denied).toContain('your story history');
  expect(denied).not.toContain('No stories in your history');
  expect(denied).not.toContain('Try again');
  expect(api).toHaveBeenCalledTimes(2);
});

it('stale or malformed actor and foreign native row cannot expose own-history metadata', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: false });
  expect(await render()).toContain('Your story history could not be confirmed.');
  expect(api).toHaveBeenCalledOnce();
  for (const refreshed of [
    { userId: foreign, isSelf: true },
    { userId: owner, isSelf: false },
  ]) {
    vi.mocked(api).mockReset();
    response(page([live]), refreshed);
    const html = await render();
    expect(html).toContain('Your story history could not be confirmed.');
    expect(html).not.toContain('Own &lt;story&gt;');
    expect(api).toHaveBeenCalledTimes(3);
  }
  vi.mocked(api).mockReset();
  response(page([{ ...live, authorId: foreign }]));
  const foreignResult = await render();
  expect(foreignResult).toContain('Your story history could not be confirmed.');
  expect(foreignResult).not.toContain('Own &lt;story&gt;');
});

it.each([
  null,
  { items: [], nextCursor: null },
  { items: [], totalCount: null },
  { ...page([]), totalCount: 0 },
  page([], ''),
  page([], current),
  page([], ['invalid']),
  page([{ ...live, authorId: foreign }]),
  page([{ ...live, kind: 'UNKNOWN' }]),
  page([{ ...live, audience: 'PRIVATE' }]),
  page([{ ...live, textBody: null }]),
  page([{ ...live, textBody: 'x'.repeat(501) }]),
  page([{ ...live, viewCount: null }]),
  page([{ ...live, reactionCount: -1 }]),
  page([{ ...live, createdAt: '2026-02-30T00:00:00Z' }]),
  page([{ ...live, expiresAt: live.createdAt }]),
  page([{ ...live, archivedAt: live.createdAt }]),
  page([live, live]),
  page([expired, live]),
  page([live, { ...live, id: '00000000-0000-4000-8000-000000000007' }]),
  page(Array.from({ length: 31 }, () => live)),
])(
  'malformed, foreign, repeated or unbounded receipt never masquerades as empty: %j',
  async (raw) => {
    expect(history.checkedStoryHistory(raw, owner, current)).toBeNull();
    response(raw);
    const html = await render(current);
    expect(html).toContain('Your story history could not be confirmed.');
    expect(html).not.toContain('No stories on this page');
    expect(html).not.toContain('Own &lt;story&gt;');
  },
);

it('retains exact equal-time UUID tie and native strict expiry boundary without float rounding', () => {
  const tied = { ...live, id: expiredId, expiresAt: '2026-12-31T00:00:00.000000001Z' };
  const result = history.checkedStoryHistory(page([live, tied]), owner);
  expect(result?.items.map((row) => row.id)).toEqual([liveId, expiredId]);
  const row = result?.items[1];
  if (!row) throw Error('Missing fixture row');
  expect(history.storyLifeState(row, now)).toBe('Live window');
  expect(history.storyLifeState({ ...row, expiresAt: '2026-12-31T00:00:00Z' }, now)).toBe(
    'Live window',
  );
  expect(history.storyLifeState(row, now + 1)).toBe('Expired');
  expect(JSON.stringify(result)).not.toContain('fixture.invalid');
});
it('offers explicit text story creation only after current own history receipt', async () => {
  response(page([]));
  const html = await render();
  expect(html).toContain('Create text story');
  expect(html).toContain('href="/content/stories/new" data-prefetch="false"');
  expect(api).toHaveBeenCalledTimes(3);
});
it('offers explicit own highlight management after exact current story history', async () => {
  response(page([]));
  const html = await render();
  expect(html).toContain('href="/content/stories/highlights" data-prefetch="false"');
  expect(html).toContain('Manage highlights');
  expect(api).toHaveBeenCalledTimes(3);
});
