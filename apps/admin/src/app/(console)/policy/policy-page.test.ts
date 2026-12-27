import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as helpers from './policy-read';
async function render(version: string | string[] | undefined, result: unknown) {
  const readPolicy = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/format': format,
    './policy-read': { ...helpers, readPolicy },
    '../Panel': {
      Panel: ({
        title,
        description,
        children,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), description, children),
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
    html: renderToStaticMarkup(
      await output.default({ searchParams: Promise.resolve({ version }) }),
    ),
    readPolicy,
  };
}
const result = {
  status: 'ok',
  data: {
    version: 2,
    effectiveFrom: '2026-12-26T12:00:00Z',
    effectiveTo: null,
    reasons: [],
    triageWeights: {},
  },
};
it('invalid or repeated versions do not read current policy', async () => {
  const r = await render(['2', '3'], null);
  expect(r.html).toContain('No policy was requested');
  expect(r.readPolicy).not.toHaveBeenCalled();
});
it('historical explicit version does not assert current scope from absent end date', async () => {
  const r = await render('2', result);
  expect(r.html).toContain('Version 2');
  expect(r.html).toContain('no end date recorded');
  expect(r.html).not.toContain('Current policy · Version');
  expect(r.readPolicy).toHaveBeenCalledWith(2);
});
it('current selection is explicit and native denial not fake metadata', async () => {
  const r = await render('', { status: 'forbidden' });
  expect(r.html).toContain('forbidden');
  expect(r.html).not.toContain('Triage weights');
  expect(r.readPolicy).toHaveBeenCalledWith(undefined);
});
