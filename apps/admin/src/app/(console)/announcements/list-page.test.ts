import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as read from '@/lib/read';
import * as display from './display';
import * as helpers from './list-read';
async function render(params: Record<string, string | string[] | undefined>, result: unknown) {
  const readAnnouncementList = vi.fn().mockResolvedValue(result);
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
    './display': display,
    './list-read': { ...helpers, readAnnouncementList },
    './AnnouncementForm': {
      AnnouncementForm: () => createElement('div', null, 'Synthetic composer'),
    },
    '../Panel': {
      Panel: ({
        title,
        children,
        action,
      }: {
        title: string;
        children: ReactNode;
        action?: ReactNode;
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
  return {
    html: renderToStaticMarkup(await output.default({ searchParams: Promise.resolve(params) })),
    readAnnouncementList,
  };
}
it('invalid supplied status issues no request and mounts no composer', async () => {
  const r = await render({ status: ['ACTIVE', 'ENDED'] }, null);
  expect(r.readAnnouncementList).not.toHaveBeenCalled();
  expect(r.html).not.toContain('Synthetic composer');
  expect(r.html).toContain('No announcements were requested');
});
it('native denial or unknown receipt does not authorize composer', async () => {
  for (const status of ['forbidden', 'error']) {
    const r = await render({}, { status });
    expect(r.html).not.toContain('Synthetic composer');
    expect(r.html).not.toContain('No announcements were returned');
  }
});
it('verified native empty page preserves explicit continuation and native composer permission', async () => {
  const r = await render(
    { status: 'ACTIVE', cursor: 'cursor_1' },
    { status: 'ok', data: { items: [], nextCursor: 'next_2' } },
  );
  expect(r.html).toContain('No active announcements were returned on this page');
  expect(r.html).toContain('status=ACTIVE&amp;cursor=next_2');
  expect(r.html).toContain('Back to the first page');
  expect(r.html).toContain('data-prefetch="false"');
  expect(r.html).toContain('Synthetic composer');
});
