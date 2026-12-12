import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';

type Page = typeof import('./page').default;
const collection = 'Read later & learn + एक';
const incoming = 'incoming.synthetic.+=/;';
const nextCursor = 'outgoing.synthetic.+%=/;';
const knownPost = { id: 'known-post', body: 'A synthetic visible post' };
const path = '/api/v1/bookmarks';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { default: Page },
  require: (scope: string) => unknown,
) => void;

function fixture({
  locale = 'en',
  requested,
  page,
}: {
  locale?: 'en' | 'hi';
  requested?: { collection?: string; cursor?: string };
  page: { items: (typeof knownPost)[]; nextCursor: string | null } | Error;
}) {
  const dict = locale === 'en' ? en : hi;
  const t = createTranslator(locale, dict, en);
  const calls: string[] = [];
  const links: { href: string; prefetch: boolean | undefined }[] = [];
  const removed: string[] = [];
  const dependencies = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({
        href,
        prefetch,
        children,
      }: {
        href: string;
        prefetch?: boolean;
        children: ReactNode;
      }) => {
        links.push({ href, prefetch });
        return createElement('a', { href }, children);
      },
    },
    '@/lib/api': {
      ApiError,
      api(request: string) {
        calls.push(request);
        if (request === path + '/collections') {
          return Promise.resolve([{ name: collection, count: 4 }]);
        }
        if (request.startsWith(path + '?')) {
          return page instanceof Error ? Promise.reject(page) : Promise.resolve(page);
        }
        throw new Error('Unexpected fixture request');
      },
    },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '../PostCard': {
      PostCard: ({ post }: { post: typeof knownPost }) => createElement('p', null, post.body),
    },
    './UnsaveButton': {
      UnsaveButton: ({ postId }: { postId: string }) => {
        removed.push(postId);
        return createElement('button', null, 'Synthetic remove control');
      },
    },
  };
  const exports = {} as { default: Page };
  load(exports, (scope) => dependencies[scope as keyof typeof dependencies]);
  return {
    dict,
    calls,
    links,
    removed,
    async render() {
      return renderToStaticMarkup(
        await exports.default({ searchParams: Promise.resolve(requested ?? {}) }),
      );
    },
  };
}

for (const locale of ['en', 'hi'] as const) {
  it(`keeps an exact private continuation for a page with no visible rows (${locale})`, async () => {
    const f = fixture({
      locale,
      requested: { collection, cursor: incoming },
      page: { items: [], nextCursor },
    });
    const html = await f.render();
    expect(html).toContain(f.dict.feed.emptyPage);
    expect(html).toContain(f.dict.saved.showOlder);
    expect(html).not.toContain(f.dict.saved.emptyTitle);
    expect(html).not.toContain(f.dict.saved.end);
    const expected = new URLSearchParams({ collection, cursor: nextCursor }).toString();
    expect(f.links).toContainEqual({ href: '/saved?' + expected, prefetch: false });
    expect(f.calls).toEqual([
      path + '?' + new URLSearchParams({ limit: '20', collection, cursor: incoming }).toString(),
      path + '/collections',
    ]);
    expect(f.removed).toEqual([]);
  });
}

it('shows the ordinary onboarding empty state only without an authoritative continuation', async () => {
  const f = fixture({ page: { items: [], nextCursor: null } });
  const html = await f.render();
  expect(html).toContain(f.dict.saved.emptyTitle);
  expect(html).toContain(f.dict.saved.backToFeed);
  expect(html).not.toContain(f.dict.saved.showOlder);
  expect(f.links.some((x) => x.href.includes('cursor='))).toBe(false);
});

it('keeps continuation and existing controls on a page with visible posts', async () => {
  const f = fixture({ page: { items: [knownPost], nextCursor } });
  const html = await f.render();
  expect(html).toContain(knownPost.body);
  expect(f.removed).toEqual([knownPost.id]);
  expect(f.links).toContainEqual({
    href: '/saved?' + new URLSearchParams({ cursor: nextCursor }).toString(),
    prefetch: undefined,
  });
});

it('keeps the existing end marker with visible posts and no continuation', async () => {
  const f = fixture({ page: { items: [knownPost], nextCursor: null } });
  expect(await f.render()).toContain(f.dict.saved.end);
  expect(f.links.some((x) => x.href.includes('cursor='))).toBe(false);
});

for (const [code, status] of [
  ['INVALID_CURSOR', 400],
  ['FORBIDDEN', 403],
] as const) {
  it(`does not treat ${code} as a visible saved page or render a cursor link`, async () => {
    const f = fixture({
      requested: { collection, cursor: incoming },
      page: new ApiError(
        status,
        { error: { code, message: 'Synthetic read refusal' } },
        'Synthetic read refusal',
      ),
    });
    const html = await f.render();
    expect(html).toContain(f.dict.common.retry);
    expect(html).toContain('Synthetic read refusal');
    expect(html).not.toContain(f.dict.feed.emptyPage);
    expect(html).not.toContain(f.dict.saved.emptyTitle);
    expect(f.links.some((x) => x.href.includes('cursor='))).toBe(false);
    expect(f.removed).toEqual([]);
  });
}
