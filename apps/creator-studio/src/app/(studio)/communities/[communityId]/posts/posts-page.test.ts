import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommunityPostsRead } from './posts-read';
import { validCursor } from './posts-read';
import { PollCard } from '../../../content/poll-card-test-fixture';
type Page = typeof import('./page').default;
const id = '00000000-0000-4000-8000-000000000002',
  path = '/communities/' + id + '/posts';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
async function render(result: CommunityPostsRead, cursor?: string | string[]) {
  const read = vi.fn().mockResolvedValue(result),
    links: { href: string; prefetch?: boolean }[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({
        href,
        children,
        prefetch,
      }: {
        href: string;
        children: ReactNode;
        prefetch?: boolean;
      }) => {
        links.push({ href, prefetch });
        return createElement('a', { href }, children);
      },
    },
    'next/navigation': {
      notFound: () => {
        throw Error('NOT_FOUND');
      },
    },
    '@/components/ui': {
      PageHeader: ({
        title,
        description,
        action,
      }: {
        title: string;
        description?: string;
        action?: ReactNode;
      }) => createElement(Fragment, null, createElement('h1', null, title), description, action),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, 'Denied: ' + what),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
    },
    '@/lib/format': { exactCount: (n: number) => String(n) },
    '../../../content/PollCard': { PollCard },
    './posts-read': { readCommunityPosts: read, validCursor, POST_LIMIT: 20 },
  };
  const out = {} as { default: Page };
  const load = compileFunction(source, ['exports', 'require']) as (
    out: { default: Page },
    dep: (name: string) => unknown,
  ) => void;
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    html: renderToStaticMarkup(
      await out.default({
        params: Promise.resolve({ communityId: id }),
        searchParams: Promise.resolve({ cursor }),
      }),
    ),
    read,
    links,
  };
}
const post = {
  id: '00000000-0000-4000-8000-000000000003',
  body: 'Visible post <plain>',
  createdAt: '2027-01-03T00:30:00Z',
  edited: true,
  reactionCount: 0,
  commentCount: 2,
  shareCount: 1,
  mediaLabel: 'Media returned: 1 · Ready: 1',
};
it('actual SSR sparse visible page has exact opaque continuation and UTC dates, no action or detail links', async () => {
  const view = await render(
    {
      status: 'ready',
      communityId: id,
      name: 'Fixture',
      timeline: { items: [post], nextCursor: 'opaque_next' },
    },
    'opaque_current',
  );
  expect(view.read).toHaveBeenCalledExactlyOnceWith(id, 'opaque_current');
  expect(view.html).toContain('Visible post &lt;plain&gt;');
  expect(view.html).toContain('03 Jan 2027, 00:30 UTC');
  expect(view.html).toContain('Edited');
  expect(view.html).toContain('0 reactions');
  expect(view.html).not.toContain('End of the current visible timeline.');
  expect(view.links).toEqual([
    { href: '/communities/' + id, prefetch: false },
    { href: path, prefetch: false },
    { href: path + '?cursor=opaque_next', prefetch: false },
  ]);
});
it('native empty terminal vs unavailable exact retry vs cursor recovery and denied distinct', async () => {
  const empty = await render({
    status: 'ready',
    communityId: id,
    name: 'Fixture',
    timeline: { items: [], nextCursor: null },
  });
  expect(empty.html).toContain('No visible published posts');
  expect(empty.html).toContain('End of the current visible timeline.');
  const failed = await render({ status: 'unavailable' }, 'opaque_current');
  expect(failed.html).not.toContain('No visible published posts');
  expect(failed.links).toContainEqual({ href: path + '?cursor=opaque_current', prefetch: false });
  const expired = await render({ status: 'cursor-error' }, 'opaque_current');
  expect(expired.html).toContain('This cursor is no longer valid');
  expect(expired.links).not.toContainEqual({
    href: path + '?cursor=opaque_current',
    prefetch: false,
  });
  expect(expired.links).toContainEqual({ href: path, prefetch: false });
  const denied = await render({ status: 'denied' });
  expect(denied.html).toContain('Denied:');
  expect(denied.html).not.toContain('End of the current visible timeline.');
  await expect(render({ status: 'missing' })).rejects.toThrow('NOT_FOUND');
});

it('renders actual read-only PollCard with withheld option counts, no vote affordance', async () => {
  const view = await render({
    status: 'ready',
    communityId: id,
    name: 'Fixture',
    timeline: {
      nextCursor: null,
      items: [
        {
          ...post,
          body: '',
          poll: {
            status: 'ready',
            summary: {
              question: 'Synthetic poll',
              multipleChoice: false,
              closesAt: '2027-01-04T12:00:00Z',
              closed: false,
              totalVotes: 2,
              resultsVisible: false,
              options: [{ label: 'First' }, { label: 'Second' }],
            },
          },
        },
      ],
    },
  });
  expect(view.html).toContain('Synthetic poll');
  expect(view.html).toContain('Option vote counts are withheld until you vote or voting closes.');
  expect(view.html).not.toContain('<button');
  expect(view.html).not.toContain('0 votes');
});
