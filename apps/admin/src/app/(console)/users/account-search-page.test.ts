import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { param } from '@/lib/read';
import {
  ACCOUNT_SEARCH_PAGE_SIZE,
  SEARCH_STATES,
  validSearchState,
  checkedAccountSearch,
} from './account-search-read';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Exports = { default: typeof import('./page').default };
const load = compileFunction(source, ['exports', 'require']) as (
  out: Exports,
  require: (name: string) => unknown,
) => void;
const uid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const row = (n: number) => ({
  userId: uid(n),
  handle: 'synthetic_' + n,
  displayName: 'Synthetic ' + n,
  state: 'ACTIVE',
  ageBand: 'ADULT_18_PLUS',
  accountType: 'PERSONAL',
  region: 'ROW',
  locale: 'en-IN',
  staff: false,
  restrictedProcessing: false,
  createdAt: '2026-12-27T12:00:00Z',
});
function setup(raw: unknown) {
  const readAccountSearch = vi.fn((term: string, state?: string, before?: string) => {
    if (term.trim().length < 2)
      return Promise.resolve({ status: 'error', message: 'Missing term' });
    if (!validSearchState(state))
      return Promise.resolve({ status: 'error', message: 'Invalid current state filter' });
    const result = checkedAccountSearch(raw, state, before);
    return Promise.resolve(
      result
        ? { status: 'ok', data: result }
        : { status: 'error', message: 'Unconfirmed account search page' },
    );
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({
        href,
        prefetch,
        children,
      }: {
        href: string;
        prefetch?: boolean;
        children: ReactNode;
      }) => createElement('a', { href, 'data-prefetch': String(prefetch) }, children),
    },
    '@/lib/format': format,
    '@/lib/read': { param },
    './account-search-read': {
      ACCOUNT_SEARCH_PAGE_SIZE,
      SEARCH_STATES,
      validSearchState,
      readAccountSearch,
    },
    '../Panel': {
      Panel: ({
        title,
        description,
        children,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), description, children),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ReadFailure: ({ result }: { result: { status: string; message?: string } }) =>
        createElement('p', { role: 'alert' }, result.message ?? result.status),
    },
  };
  const out = {} as Exports;
  load(out, (name) => {
    if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  const render = (searchParams: Record<string, string> = {}) =>
    out
      .default({ searchParams: Promise.resolve(searchParams) })
      .then((tree) => renderToStaticMarkup(tree));
  return { render, readAccountSearch };
}
it('requires explicit term and never reads unfiltered account listing', async () => {
  const fixture = setup([]);
  expect(await fixture.render()).toContain('Enter at least two characters to search.');
  expect(await fixture.render({ q: 'x' })).toContain('Enter at least two characters to search.');
  expect(fixture.readAccountSearch).not.toHaveBeenCalled();
});
it('renders exact 25 displayed rows, no lookahead identity, explicit next preserves filters and disables audited detail prefetch', async () => {
  const fixture = setup(Array.from({ length: 26 }, (_, index) => row(100 - index)));
  const html = await fixture.render({ q: 'synthetic', state: 'ACTIVE' });
  expect(fixture.readAccountSearch).toHaveBeenCalledWith('synthetic', 'ACTIVE', undefined);
  expect(html).toContain('Showing 25 account(s) on this page');
  expect(html).toContain('name="before" value="' + uid(76) + '"');
  expect(html).toContain('name="q" value="synthetic"');
  expect(html).toContain('name="state" value="ACTIVE"');
  expect(html).toContain('data-prefetch="false"');
  expect(html).not.toContain('synthetic_75');
  expect(html).not.toContain('/users/' + uid(75));
});
it('invalid filter never silently becomes Any and invalid page offers safe first-page recovery', async () => {
  const invalid = setup([row(9)]);
  const html = await invalid.render({ q: 'synthetic', state: 'UNKNOWN' });
  expect(invalid.readAccountSearch).toHaveBeenCalledWith('synthetic', 'UNKNOWN', undefined);
  expect(html).toContain('Invalid state filter');
  expect(html).toContain('Invalid current state filter');
  expect(html).not.toContain('synthetic_9');
  const page = setup([row(10)]);
  const later = await page.render({ q: 'synthetic', state: 'ACTIVE', before: uid(10) });
  expect(later).toContain('Unconfirmed account search page');
  expect(later).toContain('Back to the first page');
  expect(later).not.toContain('Next page');
});
it('later genuinely empty page keeps back without global no-results claim or invented continuation', async () => {
  const fixture = setup([]);
  const html = await fixture.render({ q: 'synthetic', before: uid(10) });
  expect(html).toContain('No accounts matched on this page.');
  expect(html).toContain('Back to the first page');
  expect(html).not.toContain('Next page');
});
