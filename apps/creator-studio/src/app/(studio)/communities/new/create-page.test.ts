import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { OwnScope, Read } from '../../pages/managed-pages-read';
type Page = typeof import('./page').default;
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const actor = '00000000-0000-4000-8000-000000000001';
async function render(result: Read<OwnScope>) {
  const read = vi.fn().mockResolvedValue(result);
  const form = vi.fn(({ owner }: { owner: string }) => createElement('p', null, 'Owner: ' + owner));
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '../../pages/managed-pages-read': { readOwnScope: read },
    './CreateCommunityForm': { CreateCommunityForm: form },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, 'Denied: ' + what),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
    },
  };
  const out = {} as { default: Page };
  const load = compileFunction(source, ['exports', 'require']) as (
    o: { default: Page },
    dep: (name: string) => unknown,
  ) => void;
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return { html: renderToStaticMarkup(await out.default()), read, form };
}
it('exact own scope seeds owner-keyed new form and a single own read', async () => {
  const view = await render({ status: 'ready', value: { actor, followers: null } });
  expect(view.read).toHaveBeenCalledTimes(1);
  expect(view.form).toHaveBeenCalledTimes(1);
  expect(view.html).toContain('Owner: ' + actor);
  expect(view.html).toContain('href="/communities"');
});
it.each(['denied', 'unavailable'] as const)('no form for %s scope', async (status) => {
  const view = await render({ status });
  expect(view.read).toHaveBeenCalledTimes(1);
  expect(view.form).not.toHaveBeenCalled();
  expect(view.html).toContain(
    status === 'denied'
      ? 'Denied: community creation'
      : 'Your current account could not be confirmed',
  );
});
