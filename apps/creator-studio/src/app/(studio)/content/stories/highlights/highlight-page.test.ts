import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { HighlightsRead } from './actions';
import type { Highlight } from './receipt';
import { isUuid } from '../../post-receipt';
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
const id = '00000000-0000-4000-8000-000000000002';
const row: Highlight = {
  id,
  owner: actor,
  title: 'Current title',
  audience: 'FRIENDS',
  position: 0,
  storyCount: 1,
  coverStoryId: id,
  coverKind: 'TEXT',
  createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-01T00:00:00Z',
};
async function render(result: HighlightsRead, edit?: string | string[]) {
  const read = vi.fn().mockResolvedValue(result);
  const form = vi.fn(({ initial }: { initial: Highlight }) =>
    createElement('p', null, 'Owner: ' + initial.owner),
  );
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './actions': { readOwnHighlights: read },
    './RenameHighlightForm': { RenameHighlightForm: form },
    '../../post-receipt': { isUuid },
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
  return {
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve({ edit }) })),
    read,
    form,
  };
}

it('exact current own list displays metadata and selected owner form only, no signed cover', async () => {
  const view = await render({ status: 'ready', owner: actor, items: [row] }, id);
  expect(view.read).toHaveBeenCalledTimes(1);
  expect(view.form).toHaveBeenCalledTimes(1);
  expect(view.html).toContain('Current title');
  expect(view.html).toContain('Friends · 1 story');
  expect(view.html).toContain('Owner: ' + actor);
  expect(view.html).toContain('href="/content/stories"');
});
it('genuine empty, denied and unavailable, malformed selection no request', async () => {
  const empty = await render({ status: 'ready', owner: actor, items: [] });
  expect(empty.html).toContain('No highlights in your current list');
  expect(empty.form).not.toHaveBeenCalled();
  const stale = await render({ status: 'ready', owner: actor, items: [] }, id);
  expect(stale.html).toContain('not in the current own list');
  expect(stale.form).not.toHaveBeenCalled();
  for (const status of ['denied', 'unavailable'] as const) {
    const v = await render({ status });
    expect(v.form).not.toHaveBeenCalled();
    expect(v.html).not.toContain('No highlights in your current list');
  }
  const invalid = await render({ status: 'ready', owner: actor, items: [row] }, [id, id]);
  expect(invalid.read).not.toHaveBeenCalled();
  expect(invalid.form).not.toHaveBeenCalled();
});
