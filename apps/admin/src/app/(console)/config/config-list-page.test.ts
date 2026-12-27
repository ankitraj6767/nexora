import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { checkedSettings } from './config-list-read';
async function render(result: unknown) {
  const readSettings = vi.fn().mockResolvedValue(result);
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
    './config-list-read': { readSettings },
    './ConfigEditor': { ConfigEditor: () => createElement('div', null, 'Synthetic editor') },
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
  return renderToStaticMarkup(await output.default());
}
const setting = {
  key: 'synthetic.count',
  type: 'INTEGER',
  description: 'Synthetic count',
  min: '1',
  max: '100',
  defaultValue: '5',
  effectiveValue: '5',
  rateLimit: false,
  version: 0,
};
it('denied/unavailable catalogue mounts no editors or fake empty', async () => {
  for (const status of ['forbidden', 'error']) {
    const html = await render({ status });
    expect(html).toContain(status);
    expect(html).not.toContain('Synthetic editor');
    expect(html).not.toContain('No overridable settings');
  }
});
it('nullable override is default and history link does not prefetch', async () => {
  const html = await render({
    status: 'ok',
    data: checkedSettings([{ ...setting, override: null }]),
  });
  expect(html).toContain('nx-pill-neutral">default');
  expect(html).toContain('data-prefetch="false"');
  expect(html).toContain('Synthetic editor');
});
it('old stored override is not labeled as effective', async () => {
  const html = await render({
    status: 'ok',
    data: checkedSettings([
      { ...setting, override: '200', version: 1, updatedAt: '2026-12-27T00:00:00Z' },
    ]),
  });
  expect(html).toContain('stored override not in effect');
});
