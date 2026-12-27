import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as formats from '@/lib/format';
import * as read from '@/lib/read';
import * as types from '@/lib/types';
import * as helpers from './queue-read';

async function render(
  responses: unknown[],
  params: Record<string, string> = { queue: 'SEV_HIGH', reason: 'SPAM', cursor: 'first' },
) {
  const requests = vi.fn();
  responses.forEach((result) => requests.mockResolvedValueOnce(result));
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/format': formats,
    '@/lib/read': read,
    '@/lib/types': types,
    './queue-read': { ...helpers, readQueueSection: requests },
    './ClaimButton': {
      ClaimButton: ({ queueName }: { queueName: string }) =>
        createElement('button', null, 'Claim next ' + queueName),
    },
    '../Panel': {
      Panel: ({ title, children }: { title: string; children: ReactNode }) =>
        createElement('section', null, createElement('h2', null, title), children),
      ReadFailure: ({ result }: { result: { status: string } }) =>
        createElement('p', { role: 'alert' }, result.status),
      Empty: ({ children, hint }: { children: ReactNode; hint: string }) =>
        createElement('p', null, children, hint),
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
          nextCursor ? 'Next page ' + nextCursor : params.cursor ? 'Back to the first page' : '',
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
  const out = {} as { default: typeof import('./page').default };
  (
    compileFunction(source, ['exports', 'require']) as (
      out: object,
      require: (name: string) => unknown,
    ) => void
  )(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve(params) })),
    requests,
  };
}
it('denied summary and unavailable assigned views never render a false empty or claim control', async () => {
  const { html } = await render([
    { status: 'forbidden' },
    { status: 'error', message: 'Unavailable' },
    { status: 'forbidden' },
    { status: 'error' },
  ]);
  expect(html).toContain('Assigned to you');
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('No assigned cases available');
  expect(html).not.toContain('No cases available in your queues');
  expect(html).not.toContain('Claim next SEV_HIGH');
});
it('a genuine empty selected page with continuation retains next and independent confirmed claim controls', async () => {
  const { html, requests } = await render([
    { status: 'ok', data: [{ queueName: 'SEV_HIGH', depth: 2, overdue: 0, hourlyCeiling: 10 }] },
    { status: 'ok', data: [] },
    { status: 'ok', data: { items: [], nextCursor: 'next_123' } },
    { status: 'error' },
  ]);
  expect(html).toContain('Claim next SEV_HIGH');
  expect(html).toContain('No assigned cases available');
  expect(html).toContain('No visible cases on this page');
  expect(html).toContain('Next page next_123');
  expect(html).toContain('Reason catalogue unavailable');
  expect(html).toContain('type="hidden" name="reason" value="SPAM"');
  expect(requests).toHaveBeenCalledWith(
    expect.stringContaining('reason=SPAM'),
    expect.any(Function),
  );
});
it('stale cursor gives explicit first-page recovery without fake empty', async () => {
  const { html } = await render([
    { status: 'ok', data: [] },
    { status: 'ok', data: [] },
    { status: 'error' },
    { status: 'error' },
  ]);
  expect(html).toContain('Back to the first page');
  expect(html).not.toContain('No visible cases on this page');
});
