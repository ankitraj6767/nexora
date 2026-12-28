import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { ownAuthorId } from './post-receipt';
import { checkedPublishablePages } from './publishable-pages';
import type { OwnContentRead, OwnContentRow } from './own-post-list';
import { PollCard } from './poll-card-test-fixture';
import type { PostRowData } from './PostRow';
type Page = typeof import('./page').default;
type Row = typeof import('./PostRow').CreatorPostRow;
const owner = '00000000-0000-4000-8000-000000000001';
const postId = '00000000-0000-4000-8000-000000000002';
const row: OwnContentRow = {
  id: postId,
  pageUnavailable: false,
  canDelete: true,
  createdAt: '2026-12-25T00:00:00Z',
  audience: 'PRIVATE',
  edited: false,
  body: 'Synthetic published',
  privacyLabel: 'Reply setting: No other people. Reshare setting: Not allowed.',
  mediaLabel: 'Media returned: 1 · Ready: 1',
  reactionCount: 2,
  commentCount: 1,
  shareCount: 0,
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
const link = {
  default: ({ href, children }: { href: string; children: ReactNode }) =>
    createElement('a', { href }, children),
};
async function render(published: OwnContentRead, pending: OwnContentRead) {
  const readOwnContent = vi.fn((_who: unknown, isPending: boolean) =>
    Promise.resolve(isPending ? pending : published),
  );
  const readPublishablePages = vi.fn((actor: string | null) => {
    const pages = checkedPublishablePages({ pages: [] });
    return Promise.resolve(
      actor === owner && pages !== null ? { status: 'ready', pages } : { status: 'unavailable' },
    );
  });
  const Page = load<Page>('./page.tsx', 'default', {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': link,
    '@/lib/api': {
      api: (path: string) =>
        Promise.resolve(
          path.endsWith('/meta/config')
            ? { postBodyMaxChars: 300, mediaPerPostMax: 10 }
            : { userId: owner, isSelf: true, canSchedulePosts: true },
        ),
    },
    '@/lib/format': format,
    '@/lib/engagement-receipt': {
      readEngagementSeries: () => Promise.resolve({ status: 'denied' }),
    },
    '@/components/EngagementPanel': { EngagementPanel: () => null },
    './own-post-list': { readOwnContent },
    './post-receipt': { ownAuthorId },
    './publishable-pages': { readPublishablePages },
    './Composer': {
      Composer: ({ maxChars, canSchedule }: { maxChars: number; canSchedule: boolean }) =>
        createElement('p', null, `Composer ${maxChars}, schedule ${canSchedule}`),
    },
    './PostRow': {
      CreatorPostRow: ({ post, pending }: { post: PostRowData; pending: boolean }) =>
        createElement(
          'p',
          null,
          `${post.body} ${pending ? 'pending' : 'published'} ${post.privacyLabel} ${post.mediaLabel}`,
        ),
    },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      EmptyState: ({ title }: { title: string }) => createElement('p', null, title),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Denied: ${what}`),
    },
  });
  return { html: renderToStaticMarkup(await Page()), readOwnContent, readPublishablePages };
}
it('valid own native empty list renders genuine No posts yet; composer and archive preserved', async () => {
  const result = await render({ status: 'ready', rows: [] }, { status: 'ready', rows: [] });
  expect(result.html).toContain('No posts yet');
  expect(result.html).toContain('Composer 300, schedule true');
  expect(result.html).toContain('Archived posts');
  expect(result.readOwnContent).toHaveBeenNthCalledWith(1, owner, false);
  expect(result.readOwnContent).toHaveBeenNthCalledWith(2, owner, true);
  expect(result.readPublishablePages).toHaveBeenCalledExactlyOnceWith(owner);
});
it('published denial, pending uncertainty distinct and never fake no-post empty', async () => {
  const result = await render({ status: 'denied' }, { status: 'unavailable' });
  expect(result.html).toContain('Denied: your published posts');
  expect(result.html).toContain('Posts awaiting approval could not be confirmed.');
  expect(result.html).not.toContain('No posts yet');
  expect(result.html).toContain('Composer 300, schedule true');
});
it('exact published and pending rows remain independent', async () => {
  const result = await render(
    { status: 'ready', rows: [row] },
    { status: 'ready', rows: [{ ...row, body: 'Synthetic held', canDelete: false }] },
  );
  expect(result.html).toContain('Synthetic published published');
  expect(result.html).toContain(row.privacyLabel);
  expect(result.html).toContain(row.mediaLabel);
  expect(result.html).toContain('Awaiting approval');
  expect(result.html).toContain('Synthetic held pending');
});
it('unavailable page byline is explicitly withheld and cannot offer deletion; valid scope still can', () => {
  const Row = load<Row>('./PostRow.tsx', 'CreatorPostRow', {
    './PollCard': { PollCard },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: { useState: () => [false, () => undefined] },
    'next/link': link,
    '@/lib/format': format,
    './PostActions': {
      PostActions: () => createElement('button', null, 'Synthetic delete control'),
    },
    './archive/ArchiveControls': {
      ArchiveControls: () => createElement('button', null, 'Synthetic archive control'),
    },
  });
  const data: PostRowData = {
    id: postId,
    body: 'Synthetic page post',
    createdLabel: 'Now',
    audience: 'PUBLIC',
    edited: false,
    reactionCount: 1,
    commentCount: 1,
    shareCount: 0,
    pageUnavailable: true,
    canDelete: false,
  };
  const withheld = renderToStaticMarkup(Row({ post: data }));
  expect(withheld).toContain('Publishing page unavailable');
  expect(withheld).toContain('Reply and reshare settings unavailable.');
  expect(withheld).toContain('Media summary unavailable.');
  expect(renderToStaticMarkup(Row({ post: { ...data, mediaLabel: row.mediaLabel } }))).toContain(
    row.mediaLabel,
  );
  expect(
    renderToStaticMarkup(Row({ post: { ...data, privacyLabel: row.privacyLabel } })),
  ).toContain(row.privacyLabel);
  expect(withheld).not.toContain('Synthetic delete control');
  expect(withheld).not.toContain('Synthetic archive control');
  const known = renderToStaticMarkup(
    Row({ post: { ...data, pageUnavailable: false, canDelete: true } }),
  );
  expect(known).toContain('Synthetic delete control');
  const place = renderToStaticMarkup(
    Row({ post: { ...data, placeLabel: 'Place: Synthetic plaza' } }),
  );
  expect(place).toContain('Place: Synthetic plaza');
  const pending = renderToStaticMarkup(Row({ post: { ...data, canDelete: true }, pending: true }));
  expect(pending).toContain('Under review');
  expect(pending).not.toContain('Synthetic delete control');
});
