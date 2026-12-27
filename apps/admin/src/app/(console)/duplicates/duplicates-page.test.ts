import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as read from '@/lib/read';
import * as helpers from './duplicate-read';
async function render(
  params: Record<string, string | string[] | undefined>,
  clusters: unknown,
  members: unknown,
) {
  const readClusters = vi.fn().mockResolvedValue(clusters),
    readMembers = vi.fn().mockResolvedValue(members);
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
      }) => createElement('a', { href, 'data-prefetch': String(prefetch) }, children),
    },
    '@/lib/format': format,
    '@/lib/read': read,
    './duplicate-read': { ...helpers, readClusters, readMembers },
    '../Panel': {
      Panel: ({
        title,
        children,
        action,
      }: {
        title: string;
        children: ReactNode;
        action: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), action, children),
      ReadFailure: ({ result }: { result: { status: string } }) =>
        createElement('p', { role: 'alert' }, result.status),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
    },
  };
  const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const output = {} as { default: typeof import('./page').default };
  (
    compileFunction(source, ['exports', 'require']) as (
      out: object,
      requires: (name: string) => unknown,
    ) => void
  )(output, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  const html = renderToStaticMarkup(
    await output.default({ searchParams: Promise.resolve(params) }),
  );
  return { html, readClusters, readMembers };
}
const since = '2026-12-26T12:00:00Z';
it('invalid filter never performs a broadened read', async () => {
  const r = await render({ windowHours: ['24', '72'] }, null, null);
  expect(r.html).toContain('No cluster information was requested');
  expect(r.readClusters).not.toHaveBeenCalled();
  expect(r.readMembers).not.toHaveBeenCalled();
});
it('cluster selection links are explicit and no member read is prefetched', async () => {
  const r = await render(
    {},
    {
      status: 'ok',
      data: {
        since,
        clusters: [
          {
            simhash: '9007199254740993',
            distinctAuthors: 3,
            posts: 4,
            firstSeenAt: since,
            lastSeenAt: since,
          },
        ],
      },
    },
    null,
  );
  expect(r.html).toContain('simhash=9007199254740993');
  expect(r.html).toContain('data-prefetch="false"');
  expect(r.readMembers).not.toHaveBeenCalled();
});
it('keeps independent selected member refusal and genuine empty cluster list', async () => {
  const r = await render(
    { simhash: '0' },
    { status: 'ok', data: { since, clusters: [] } },
    { status: 'forbidden' },
  );
  expect(r.html).toContain('forbidden');
  expect(r.html).toContain('No clusters with at least');
  expect(r.readMembers).toHaveBeenCalledWith({ windowHours: 24, minAuthors: 3, simhash: '0' });
});
it('distinguishes unavailable cluster list from selected bounded member results', async () => {
  const r = await render(
    { simhash: '0' },
    { status: 'error' },
    {
      status: 'ok',
      data: {
        since,
        distinctAuthors: 1,
        members: [
          {
            postId: '00000000-0000-4000-8000-000000000001',
            authorId: '00000000-0000-4000-8000-000000000002',
            state: 'PUBLISHED',
            deleted: false,
            createdAt: since,
          },
        ],
      },
    },
  );
  expect(r.html).toContain('Not a cluster-wide total.');
  expect(r.html).not.toContain('No clusters with at least');
  expect(r.html).toContain('data-prefetch="false"');
});
