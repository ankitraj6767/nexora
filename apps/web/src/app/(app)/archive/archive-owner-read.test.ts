import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import type { ProfileView } from '@/lib/types';
import { confirmedArchiveReceipt } from '@/lib/post-lifecycle-receipt';
import { relativeTime } from '@/lib/format';
type ArchivePage = typeof import('./page').default;

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/viewer', () => ({ getViewer: vi.fn() }));
const pageSource = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
).outputText;
function actualArchivePage(): ArchivePage {
  const imports: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: ({ children }: { children: ReactNode }) => jsx('a', { children }) },
    '@/lib/api': { api, ApiError },
    '@/lib/viewer': { getViewer },
    '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
    '@/lib/format': { relativeTime },
    '@/lib/community-removal': { removalReasonText: () => 'Moderation reason' },
    '@/lib/post-lifecycle-receipt': { confirmedArchiveReceipt },
    '../PostBody': { PostBody: ({ body }: { body: string }) => jsx('p', { children: body }) },
    '../PostMedia': { PostMedia: () => jsx('div', { children: 'PRIVATE MEDIA' }) },
    './ArchiveOwnerScope': {
      ArchiveOwnerScope: ({ children }: { children: ReactNode }) => children,
    },
    './ArchivedPostActions': {
      ArchivedPostActions: () => jsx('button', { children: 'Restore actual row' }),
    },
  };
  const exports = {} as { default: ArchivePage };
  const load = compileFunction(pageSource, ['exports', 'require']) as (
    mod: typeof exports,
    load: (name: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (!(name in imports)) throw Error(`Unexpected archive dependency ${name}`);
    return imports[name];
  });
  return exports.default;
}

const viewer = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333';
const pageId = '44444444-4444-4444-8444-444444444444';
const owned = {
  id,
  authorId: viewer,
  isOwn: true,
  body: 'PRIVATE ARCHIVED POST',
  entities: [],
  archivedAt: '2026-12-25T10:00:00Z',
};
const profile = { userId: viewer } as ProfileView;
beforeEach(() => vi.resetAllMocks());
async function body() {
  return renderToStaticMarkup(await actualArchivePage()({ searchParams: Promise.resolve({}) }));
}

it('the archive route never reads private rows without a confirmed signed-in owner', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'anonymous' });
  expect(await body()).toContain('archive.loadError');
  expect(api).not.toHaveBeenCalled();
});
it('the archive route shows exact current personal and private page-author rows without inventing actor identity', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'signed-in', me: profile });
  vi.mocked(api).mockResolvedValueOnce({
    items: [
      owned,
      {
        ...owned,
        id: other,
        authorId: undefined,
        authorPage: { pageId, slug: 'fixture', name: 'Fixture' },
        body: 'PRIVATE PAGE ARCHIVE',
      },
    ],
    nextCursor: null,
  });
  const html = await body();
  expect(html).toContain('PRIVATE ARCHIVED POST');
  expect(html).toContain('PRIVATE PAGE ARCHIVE');
  expect(html).not.toContain('archive.loadError');
});
it('wrong-owner rows or contradictory archived state are not rendered as a successful private list', async () => {
  for (const row of [
    { ...owned, authorId: other },
    { ...owned, archivedAt: undefined },
  ]) {
    vi.resetAllMocks();
    vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'signed-in', me: profile });
    vi.mocked(api).mockResolvedValueOnce({ items: [row], nextCursor: null });
    const html = await body();
    expect(html).not.toContain('PRIVATE ARCHIVED POST');
    expect(html).toContain('archive.loadError');
    expect(html).not.toContain('archive.empty');
  }
});

it('the actual archived owner UI guard hides prior private rows and does not revive them after shell account retirement', () => {
  const { outputText } = ts.transpileModule(
    readFileSync(new URL('./ArchiveOwnerScope.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'ArchiveOwnerScope.tsx',
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    },
  );
  let current = viewer;
  const retired = { current: false };
  const imports: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs },
    react: { useRef: () => retired },
    '@/app/_post/reactions': { useReactionViewer: () => current },
    '@/i18n/client': { useT: () => (key: string) => key },
  };
  const exports = {} as typeof import('./ArchiveOwnerScope');
  const load = compileFunction(outputText, ['exports', 'require']) as (
    mod: typeof exports,
    load: (name: string) => unknown,
  ) => void;
  load(exports, (name) => imports[name]);
  const render = () =>
    renderToStaticMarkup(
      exports.ArchiveOwnerScope({
        viewerId: viewer,
        children: jsx('p', { children: 'PRIVATE ARCHIVE FIXTURE' }),
      }),
    );
  expect(render()).toContain('PRIVATE ARCHIVE FIXTURE');
  current = other;
  expect(render()).not.toContain('PRIVATE ARCHIVE FIXTURE');
  expect(render()).toContain('archive.reviewArchive');
  current = viewer;
  expect(render()).not.toContain('PRIVATE ARCHIVE FIXTURE');
});
