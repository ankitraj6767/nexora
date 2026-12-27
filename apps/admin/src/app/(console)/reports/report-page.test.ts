import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as read from '@/lib/read';
import * as types from '@/lib/types';
import * as helpers from './report-read';
import { checkedReasons } from '../queues/queue-read';
async function render(list: unknown, reasons: unknown) {
  const requests = vi.fn().mockResolvedValueOnce(list).mockResolvedValueOnce(reasons);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/format': format,
    '@/lib/read': read,
    '@/lib/types': types,
    './report-read': { ...helpers, readReportSection: requests },
    '../queues/queue-read': { checkedReasons },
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
      CursorPager: ({
        nextCursor,
        params,
      }: {
        nextCursor: string | null;
        params: { cursor?: string };
      }) =>
        createElement(
          'p',
          null,
          nextCursor ? 'Next ' + nextCursor : params.cursor ? 'Back to first page' : '',
        ),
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
      searchParams: Promise.resolve({ reason: 'SPAM', cursor: 'cursor_123' }),
    }),
  );
  return { html, requests };
}
it('unavailable catalogue keeps the exact existing filter and an empty visible page retains continuation', async () => {
  const { html, requests } = await render(
    { status: 'ok', data: { items: [], nextCursor: 'next_123' } },
    { status: 'error' },
  );
  expect(html).toContain('The reason catalogue could not be confirmed.');
  expect(html).toContain('type="hidden" name="reason" value="SPAM"');
  expect(html).toContain('No visible reports match on this page');
  expect(html).toContain('Next next_123');
  expect(requests).toHaveBeenCalledWith(
    expect.stringContaining('reason=SPAM'),
    expect.any(Function),
  );
});
it('denied catalogue and stale cursor remain separate from a genuine empty list', async () => {
  const { html } = await render(
    { status: 'error', message: 'Cursor invalid' },
    { status: 'forbidden' },
  );
  expect(html).toContain('The reason catalogue is not available to this account');
  expect(html).toContain('Back to first page');
  expect(html).not.toContain('No visible reports match');
});
