import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { EditRead } from './actions';
import type { EventSnapshot } from './receipt';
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
const event: EventSnapshot = {
  id,
  owner: actor,
  title: 'Title',
  description: 'Text',
  visibility: 'PRIVATE',
  startsAt: '2027-01-03T00:00:00.000000000Z',
  endsAt: null,
  timezone: 'UTC',
  locationName: '',
  coverMediaId: null,
  createdAt: '2027-01-01T00:00:00.000000000Z',
};
async function render(result: EditRead) {
  const read = vi.fn().mockResolvedValue(result);
  const form = vi.fn(({ initial }: { initial: EventSnapshot }) =>
    createElement('p', null, 'Owner: ' + initial.owner),
  );
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './actions': { readEditableEvent: read },
    './EditEventForm': { EditEventForm: form },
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
    html: renderToStaticMarkup(await out.default({ params: Promise.resolve({ eventId: id }) })),
    read,
    form,
  };
}
it('exact own scope seeds owner-keyed new form and a single own read', async () => {
  const view = await render({ status: 'ready', event });
  expect(view.read).toHaveBeenCalledExactlyOnceWith(id);
  expect(view.form).toHaveBeenCalledTimes(1);
  expect(view.html).toContain('Owner: ' + actor);
  expect(view.html).toContain('href="/events"');
});
it.each(['denied', 'unavailable'] as const)('no form for %s scope', async (status) => {
  const view = await render({ status });
  expect(view.read).toHaveBeenCalledExactlyOnceWith(id);
  expect(view.form).not.toHaveBeenCalled();
  expect(view.html).toContain(
    status === 'denied'
      ? 'Denied: this event'
      : 'This scheduled personal hosted event could not be confirmed',
  );
});
