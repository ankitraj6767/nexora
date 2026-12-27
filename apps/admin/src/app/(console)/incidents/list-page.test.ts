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
  const readIncidents = vi.fn().mockResolvedValue(result);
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
    './list-read': { ...helpers, readIncidents },
    './IncidentForm': { IncidentForm: () => createElement('div', null, 'Synthetic incident form') },
    '../Panel': {
      Panel: ({
        title,
        description,
        children,
        action,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
        action?: ReactNode;
      }) =>
        createElement(
          'section',
          null,
          createElement('h2', null, title),
          description,
          action,
          children,
        ),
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
    readIncidents,
  };
}
it('invalid selections do not broaden the read', async () => {
  const r = await render({ status: ['OPEN', 'RESOLVED'] }, null);
  expect(r.readIncidents).not.toHaveBeenCalled();
  expect(r.html).toContain('No incidents were requested');
});
it('native denied or unavailable list never implies empty or grants permission', async () => {
  for (const status of ['forbidden', 'error']) {
    const r = await render({}, { status });
    expect(r.html).not.toContain('No incidents were returned');
    expect(r.html).toContain('Needs admin:incident:write');
  }
});
it('valid empty continuation retains exact unresolved scope and explicit nonprefetch link', async () => {
  const r = await render(
    { status: 'UNRESOLVED', cursor: 'cursor_1' },
    { status: 'ok', data: { items: [], nextCursor: 'next_2' } },
  );
  expect(r.html).toContain('No unresolved incidents were returned on this page');
  expect(r.html).toContain('status=UNRESOLVED&amp;cursor=next_2');
  expect(r.html).toContain('Back to the first page');
  expect(r.html).toContain('data-prefetch="false"');
});
