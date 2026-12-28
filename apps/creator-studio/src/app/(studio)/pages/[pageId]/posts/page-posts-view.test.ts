import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { PollCard } from '../../../content/poll-card-test-fixture';
import type { PagePostsRead } from './page-posts-read';

type Page = typeof import('./page').default;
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

it('managed timeline renders real readonly poll card, stored legacy privacy and place, no text placeholder or invented controls', async () => {
  const pageId = '00000000-0000-4000-8000-000000000001';
  const postId = '00000000-0000-4000-8000-000000000002';
  const readPagePosts = vi.fn().mockResolvedValue({
    status: 'ready',
    name: 'Synthetic page',
    timeline: {
      nextCursor: 'next_cursor',
      items: [
        {
          id: postId,
          body: '',
          createdAt: '2026-12-25T00:00:00Z',
          reactionCount: 1,
          commentCount: 2,
          shareCount: 3,
          edited: false,
          privacyLabel:
            'Reply setting: Legacy account-relationship setting (not page followers or friends). Reshare setting: Not allowed.',
          placeLabel: 'Place: Synthetic plaza',
          mediaLabel: 'No media returned.',
          poll: {
            status: 'ready',
            summary: {
              question: 'Synthetic question',
              multipleChoice: false,
              closesAt: '2026-12-27T00:00:00Z',
              closed: false,
              totalVotes: 2,
              resultsVisible: false,
              options: [{ label: 'First' }, { label: 'Second' }],
            },
          },
        },
      ],
    },
  } satisfies PagePostsRead);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/format': format,
    '@/components/ui': {
      PageHeader: ({ title }: { title: string }) => createElement('h1', null, title),
      ErrorNote: ({ message }: { message: string }) => createElement('p', null, message),
    },
    '../../../content/PollCard': { PollCard },
    './page-posts-read': { readPagePosts },
  };
  const out = {} as { default: Page };
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  const html = renderToStaticMarkup(
    await out.default({
      params: Promise.resolve({ pageId }),
      searchParams: Promise.resolve({ cursor: 'start_cursor' }),
    }),
  );
  expect(readPagePosts).toHaveBeenCalledExactlyOnceWith(pageId, 'start_cursor');
  expect(html).toContain('Synthetic question');
  expect(html).toContain('Option vote counts are withheld');
  expect(html).toContain('2 voters');
  expect(html).toContain('Legacy account-relationship setting (not page followers or friends)');
  expect(html).toContain('Place: Synthetic plaza');
  expect(html).toContain('No media returned.');
  expect(html).not.toContain('Post without text');
  expect(html).not.toContain('0 votes');
  expect(html).not.toContain('type="radio"');
  expect(html).toContain('/content/' + postId);
  expect(html).toContain('cursor=next_cursor');
});
