import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as display from '../display';
async function render(result: unknown) {
  const readSelectedIncident = vi.fn().mockResolvedValue(result);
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
    '../display': display,
    './detail-read': { readSelectedIncident },
    '../IncidentForm': { IncidentForm: () => createElement('div', null, 'Synthetic editor') },
    '../../Panel': {
      Panel: ({ title, children }: { title: string; children: ReactNode }) =>
        createElement('section', null, createElement('h2', null, title), children),
      ReadFailure: ({ result }: { result: { status: string } }) =>
        createElement('p', { role: 'alert' }, result.status),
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
    await output.default({ params: Promise.resolve({ incidentId: id }) }),
  );
  return { html, readSelectedIncident, id };
}
it('unconfirmed/denied detail mounts neither summary nor editing controls', async () => {
  for (const status of ['forbidden', 'error']) {
    const r = await render({ status });
    expect(r.html).not.toContain('Synthetic editor');
    expect(r.html).not.toContain('Timeline');
    expect(r.readSelectedIncident).toHaveBeenCalledWith(r.id);
  }
});
it('native not-found remains exact', async () => {
  await expect(render({ status: 'not-found' })).rejects.toThrow('synthetic missing');
});
