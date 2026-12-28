import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import type { ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import { tagPath } from '@/lib/hashtags';
import { routeTag, tagViewer, type TagRead } from '@/lib/tag-page';
const viewerId = '11111111-1111-4111-8111-111111111111',
  tag = 'fixturetag';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Page = typeof import('./page').default;
const t = createTranslator('en', en);
const ready: TagRead = {
  kind: 'ready',
  viewerId,
  tag,
  summary: { tag, following: false, postCount: 9 },
  timeline: { items: [], nextCursor: 'older_cursor' },
  trending: 27,
  related: ['relatedtag'],
};
function fixture(
  result: TagRead,
  viewer: unknown = { kind: 'signed-in', me: { userId: viewerId } },
) {
  const read = vi.fn().mockResolvedValue(result),
    owner = vi.fn(),
    follow = vi.fn();
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        jsx('a', { href, children }),
    },
    'next/navigation': {
      notFound: () => {
        throw Error('NOT_FOUND');
      },
    },
    '@/lib/hashtags': { tagPath },
    '@/lib/tag-page': { readTagPage: read, routeTag, tagViewer },
    '@/lib/viewer': { getViewer: () => Promise.resolve(viewer) },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '../../PostCard': { PostCard: () => jsx('p', { children: 'PRIVATE ROW' }) },
    './HashtagFollowButton': {
      HashtagFollowButton: (props: {
        tag: string;
        viewerId: string;
        initialFollowing: boolean;
      }) => {
        follow(props);
        return jsx('button', { children: 'Follow fixture' });
      },
    },
    './TagOwnerScope': {
      TagOwnerScope: ({
        children,
        ...props
      }: {
        children: ReactNode;
        viewerId: string;
        tag: string;
      }) => {
        owner(props);
        return children;
      },
    },
  };
  const out = {} as { default: Page };
  (
    compileFunction(source, ['exports', 'require']) as (
      module: typeof out,
      req: (name: string) => unknown,
    ) => void
  )(out, (name) => {
    if (!(name in dependencies)) throw Error('Unexpected tag route dependency');
    return dependencies[name];
  });
  return {
    read,
    owner,
    follow,
    render: async (cursor?: string) =>
      renderToStaticMarkup(
        await out.default({
          params: Promise.resolve({ tag }),
          searchParams: Promise.resolve({ cursor }),
        }),
      ),
  };
}
it('exact current actor empty continuation still renders next link and truthful aggregate context', async () => {
  const f = fixture(ready);
  const html = await f.render();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(viewerId, tag, undefined);
  expect(f.owner).toHaveBeenCalledExactlyOnceWith({ viewerId, tag });
  expect(f.follow).toHaveBeenCalledExactlyOnceWith({ viewerId, tag, initialFollowing: false });
  expect(html).toContain('No visible posts on this page.');
  expect(html).toContain('href="/tags/fixturetag?cursor=older_cursor"');
  expect(html).toContain('Approximate lifetime usage, not a count of posts you can see.');
  expect(html).toContain('Trending now, used by 27 accounts recently.');
  expect(html).toContain('href="/tags/relatedtag"');
  expect(html).not.toContain('No more visible posts were returned');
});
it('explicit invalid cursor review is not a new first page or fake follow state', async () => {
  const f = fixture({ kind: 'invalid-cursor', reviewHref: '/tags/fixturetag' });
  const html = await f.render('expired');
  expect(f.read).toHaveBeenCalledExactlyOnceWith(viewerId, tag, 'expired');
  expect(html).toContain('This older-post link is no longer available.');
  expect(html).toContain('href="/tags/fixturetag"');
  expect(html).not.toContain('Follow fixture');
  expect(f.follow).not.toHaveBeenCalled();
});
it('unavailable owner remains neutral no private controls and denied uses existing not-found', async () => {
  const f = fixture({ kind: 'unavailable', reviewHref: '/tags/fixturetag' }, { kind: 'anonymous' });
  const html = await f.render();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(undefined, tag, undefined);
  expect(html).toContain('We could not load posts for this tag.');
  expect(f.owner).not.toHaveBeenCalled();
  expect(f.follow).not.toHaveBeenCalled();
  await expect(
    fixture({ kind: 'denied', reviewHref: '/tags/fixturetag' }).render(),
  ).rejects.toThrow('NOT_FOUND');
});
