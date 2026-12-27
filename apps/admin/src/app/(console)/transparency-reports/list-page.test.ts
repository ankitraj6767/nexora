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
async function render(cursor: string | string[] | undefined, result: unknown) {
  const readReportList = vi.fn().mockResolvedValue(result);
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
    './list-read': { ...helpers, readReportList },
    './GenerateReportForm': {
      GenerateReportForm: () => createElement('div', null, 'Synthetic report composer'),
    },
    '../Panel': {
      Panel: ({ title, children }: { title: string; children: ReactNode }) =>
        createElement('section', null, createElement('h2', null, title), children),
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
    html: renderToStaticMarkup(await output.default({ searchParams: Promise.resolve({ cursor }) })),
    readReportList,
  };
}
it('unknown or denied list cannot grant composer and no fake empty', async () => {
  for (const status of ['forbidden', 'error']) {
    const r = await render(undefined, { status });
    expect(r.html).not.toContain('Synthetic report composer');
    expect(r.html).not.toContain('No transparency reports were returned');
  }
});
it('invalid supplied cursor is not first page and has explicit recovery', async () => {
  const r = await render(['cursor_1', 'cursor_2'], { status: 'error' });
  expect(r.readReportList).toHaveBeenCalledWith(null);
  expect(r.html).toContain('Back to the first page');
  expect(r.html).not.toContain('Synthetic report composer');
});
it('valid empty continuation and exact permission receipt retained', async () => {
  const r = await render('cursor_1', { status: 'ok', data: { items: [], nextCursor: 'next_2' } });
  expect(r.html).toContain('No transparency reports were returned on this page');
  expect(r.html).toContain('cursor=next_2');
  expect(r.html).toContain('Back to the first page');
  expect(r.html).toContain('data-prefetch="false"');
  expect(r.html).toContain('Synthetic report composer');
});
