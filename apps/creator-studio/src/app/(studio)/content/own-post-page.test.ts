import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { ApiError } from '@/lib/api';
import type { CreatorEngagementSeries } from '@/lib/types';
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
  return (name ? out[name] : out) as T;
}
const link = {
  default: ({ href, children }: { href: string; children: ReactNode }) =>
    createElement('a', { href }, children),
};
async function render(
  published: OwnContentRead,
  pending: OwnContentRead,
  days?: string | string[],
  engagementReply: unknown = new ApiError(403, undefined, 'Denied'),
) {
  const engagementApi = vi.fn((_path: string, _options: unknown) =>
    engagementReply instanceof Error
      ? Promise.reject(engagementReply)
      : Promise.resolve(engagementReply),
  );
  const engagementReceipt = load<typeof import('@/lib/engagement-receipt')>(
    '../../../lib/engagement-receipt.ts',
    '',
    {
      './api': {
        api: engagementApi,
        ApiError,
        redirectUnauthenticated: () => {
          throw Error('AUTH');
        },
      },
    },
  );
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
    '@/lib/engagement-receipt': engagementReceipt,
    '@/components/EngagementPanel': {
      EngagementPanel: ({
        series,
        compact,
      }: {
        series: CreatorEngagementSeries;
        compact: boolean;
      }) =>
        createElement(
          'p',
          null,
          `Verified engagement: ${series.days.length} UTC days, compact ${compact}`,
        ),
    },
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
  return {
    html: renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ days }) })),
    readOwnContent,
    readPublishablePages,
    engagementApi,
  };
}
it('valid own native empty list renders genuine No posts yet; composer and archive preserved', async () => {
  const result = await render({ status: 'ready', rows: [] }, { status: 'ready', rows: [] });
  expect(result.html).toContain('No posts yet');
  expect(result.html).toContain('href="/content/published"');
  expect(result.html).toContain('Up to 30 recent published posts in this preview.');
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

function engagementSeries(days: number) {
  const start = Date.UTC(2026, 8, 1);
  const points = Array.from({ length: days }, (_, i) => ({
    date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
    reactions: 1,
    comments: 0,
    shares: 0,
    impressions: 2,
  }));
  return {
    from: points[0]?.date,
    to: points.at(-1)?.date,
    postsCovered: 1,
    postsTruncated: false,
    totals: { reactions: days, comments: 0, shares: 0, impressions: 2 * days },
    days: points,
  };
}
const empty: OwnContentRead = { status: 'ready', rows: [] };
it.each([
  ['7', 7],
  ['90', 90],
  [undefined, 30],
] as const)('requests only the selected exact native daily window %s', async (raw, days) => {
  const result = await render(empty, empty, raw, engagementSeries(days));
  expect(result.engagementApi).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/creators/me/engagement/series?days=${days}`,
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(result.html).toMatch(/<form[^>]*action="\/content" method="get"/);
  expect(result.html).toContain('Daily engagement period (UTC)');
  expect(result.html).toContain(`<option value="${days}" selected="">Last ${days} days</option>`);
  expect(result.html).toContain(`Verified engagement: ${days} UTC days, compact true`);
  expect(result.html).toContain('No posts yet');
  expect(result.readOwnContent).toHaveBeenCalledTimes(2);
  expect(result.readPublishablePages).toHaveBeenCalledExactlyOnceWith(owner);
});
it.each([[''], ['31'], [['7', '90']], [['30']]])(
  'invalid period %j never performs an engagement read or affects content',
  async (raw) => {
    const result = await render(empty, empty, raw, engagementSeries(30));
    expect(result.engagementApi).not.toHaveBeenCalled();
    expect(result.html).toContain('Choose a supported daily engagement period.');
    expect(result.html).toContain('href="/content">Return to last 30 days');
    expect(result.html).toContain('Composer 300, schedule true');
    expect(result.html).toContain('Archived posts');
    expect(result.html).toContain('No posts yet');
    expect(result.html).not.toContain('Verified engagement');
    expect(result.readOwnContent).toHaveBeenCalledTimes(2);
  },
);
it('denied engagement hides selector; malformed selected window is unavailable and retry remains selectable', async () => {
  const denied = await render(empty, empty, '90');
  expect(denied.html).toContain('Daily engagement insights are not available to this account.');
  expect(denied.html).not.toContain('Daily engagement period (UTC)');
  const malformed = await render(empty, empty, '7', engagementSeries(30));
  expect(malformed.engagementApi).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/creators/me/engagement/series?days=7',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(malformed.html).toContain('Daily engagement could not be confirmed right now.');
  expect(malformed.html).toContain('Apply period');
  expect(malformed.html).not.toContain('Verified engagement');
});
