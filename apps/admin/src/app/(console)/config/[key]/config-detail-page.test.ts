import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as read from '@/lib/read';
import * as receipt from '../config-receipt';
import * as helpers from './config-detail-read';
async function render(
  key: string,
  cursor: string | string[] | undefined,
  setting: unknown,
  history: unknown,
) {
  const readSelectedSetting = vi.fn().mockResolvedValue(setting),
    readSettingHistory = vi.fn().mockResolvedValue(history);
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
    'next/navigation': {
      notFound: () => {
        throw Error('not found');
      },
    },
    '@/lib/format': format,
    '@/lib/read': read,
    '../config-receipt': receipt,
    './config-detail-read': { ...helpers, readSelectedSetting, readSettingHistory },
    '../ConfigEditor': { ConfigEditor: () => createElement('div', null, 'Synthetic editor') },
    '../../Panel': {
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
  const html = renderToStaticMarkup(
    await output.default({
      params: Promise.resolve({ key }),
      searchParams: Promise.resolve({ cursor }),
    }),
  );
  return { html, readSelectedSetting, readSettingHistory };
}
it('invalid route key makes no request', async () => {
  const r = await render('invalid%key', undefined, null, null);
  expect(r.html).toContain('No setting was requested');
  expect(r.readSelectedSetting).not.toHaveBeenCalled();
  expect(r.readSettingHistory).not.toHaveBeenCalled();
});
it('no verified current setting means no editor; history continuation survives empty page', async () => {
  const r = await render(
    'synthetic.count',
    'cursor_1',
    { status: 'error' },
    { status: 'ok', data: { items: [], nextCursor: 'next_2' } },
  );
  expect(r.html).not.toContain('Synthetic editor');
  expect(r.html).toContain('No changes were returned on this history page');
  expect(r.html).toContain('cursor=next_2');
  expect(r.html).toContain('Back to the first page');
  expect(r.html).toContain('data-prefetch="false"');
});
it('duplicate supplied cursor is invalid rather than first page; independent setting outcome retained', async () => {
  const r = await render(
    'synthetic.count',
    ['cursor_1', 'cursor_2'],
    { status: 'forbidden' },
    { status: 'error' },
  );
  expect(r.readSettingHistory).toHaveBeenCalledWith('synthetic.count', null);
  expect(r.html).toContain('Back to the first page');
  expect(r.html).not.toContain('No changes were returned');
});
