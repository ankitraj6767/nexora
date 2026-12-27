import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
async function render(result: unknown) {
  const readSelectedDeadLetter = vi.fn().mockResolvedValue(result),
    resolve = vi.fn((_props: unknown) => createElement('div', null, 'Synthetic resolve controls'));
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
        throw Error('synthetic missing');
      },
    },
    '@/lib/format': format,
    './detail-read': { readSelectedDeadLetter },
    '../ResolveControls': { ResolveControls: resolve },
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
  const id = '00000000-0000-4000-8000-000000000003';
  const html = renderToStaticMarkup(
    await output.default({ params: Promise.resolve({ entryId: id }) }),
  );
  return { html, readSelectedDeadLetter, resolve, id };
}
const entry = {
  id: '00000000-0000-4000-8000-000000000003',
  originalEventId: '00000000-0000-4000-8000-000000000002',
  eventType: 'SyntheticEvent',
  aggregateType: 'SYNTHETIC',
  aggregateId: '00000000-0000-4000-8000-000000000004',
  attempts: 1,
  createdAt: '2026-12-27T00:00:00Z',
};
it('unknown/denied selected receipt mounts no payload or control', async () => {
  for (const status of ['forbidden', 'error']) {
    const r = await render({ status });
    expect(r.html).not.toContain('Payload');
    expect(r.resolve).not.toHaveBeenCalled();
    expect(r.readSelectedDeadLetter).toHaveBeenCalledWith(r.id);
  }
});
it('already-authorized payload stays only in existing display, never control props', async () => {
  const detail = {
    entry,
    payload: { synthetic: 'authorized fixture' },
    outboxRowExists: true,
    outboxPublished: false,
    outboxAttempts: 0,
    replayable: true,
  };
  const r = await render({ status: 'ok', data: detail });
  expect(r.html).toContain('authorized fixture');
  expect(r.resolve).toHaveBeenCalledWith(
    {
      target: {
        entry,
        outboxRowExists: true,
        outboxPublished: false,
        outboxAttempts: 0,
        replayable: true,
      },
    },
    undefined,
  );
});
it('terminal selected entry mounts no resolve control', async () => {
  const detail = {
    entry: { ...entry, resolvedAt: '2026-12-27T00:00:01Z' },
    payload: null,
    outboxRowExists: false,
    outboxPublished: false,
    replayable: false,
  };
  const r = await render({ status: 'ok', data: detail });
  expect(r.resolve).not.toHaveBeenCalled();
  expect(r.html).toContain('resolved');
});
