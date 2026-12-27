import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
async function render(result: unknown) {
  const readSelectedAnnouncement = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/navigation': {
      notFound: () => {
        throw Error('synthetic missing');
      },
    },
    './detail-read': { readSelectedAnnouncement },
    '../AnnouncementDetail': {
      AnnouncementDetail: () => createElement('div', null, 'Synthetic detail preview'),
    },
    '../../Panel': {
      Panel: ({ title, children }: { title: string; children: ReactNode }) =>
        createElement('section', null, createElement('h2', null, title), children),
      NoAccess: () => createElement('p', { role: 'alert' }, 'forbidden'),
      ErrorState: () => createElement('p', { role: 'alert' }, 'error'),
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
    await output.default({ params: Promise.resolve({ announcementId: id }) }),
  );
  return { html, readSelectedAnnouncement, id };
}
it('unconfirmed/denied selected receipt never mounts preview/editor', async () => {
  for (const status of ['error', 'forbidden']) {
    const r = await render({ status });
    expect(r.html).not.toContain('Synthetic detail preview');
    expect(r.readSelectedAnnouncement).toHaveBeenCalledWith(r.id);
  }
});
it('exact selected native404 retains not found', async () => {
  await expect(render({ status: 'not-found' })).rejects.toThrow('synthetic missing');
});
