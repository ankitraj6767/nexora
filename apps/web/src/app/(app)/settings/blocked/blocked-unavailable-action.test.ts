import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as react from 'react';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';

type Row = typeof import('../../PersonRow').PersonRow;
type Page = typeof import('./page').default;

const translate = createTranslator('en', en);
const blockedId = '11111111-1111-4111-8111-111111111111';
const since = '2026-12-25T00:00:00Z';
const read = vi.fn();
const hydrate = vi.fn();
const runtime = { Fragment, jsx, jsxs };
const Link = ({ children, ...props }: { children?: ReactNode }) =>
  createElement('a', props, children);

function compile<T>(source: URL, dependencies: Record<string, unknown>) {
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: 'fixture.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {} as T;
  const load = compileFunction(outputText, ['exports', 'require']) as (
    result: T,
    find: (specifier: string) => unknown,
  ) => void;
  load(exports, (specifier) => {
    if (!(specifier in dependencies)) throw Error(`Unexpected dependency: ${specifier}`);
    return dependencies[specifier];
  });
  return exports;
}

const { PersonRow } = compile<{ PersonRow: Row }>(new URL('../../PersonRow.tsx', import.meta.url), {
  'react/jsx-runtime': runtime,
  'next/link': { __esModule: true, default: Link },
  '@/lib/format': { absoluteTime: () => since, relativeTime: () => 'now' },
  '@/i18n/client': { useT: () => translate },
  './Avatar': {
    Avatar: ({ displayName }: { displayName: string }) => createElement('span', null, displayName),
  },
});

class FixtureApiError extends Error {}

const owner = { userId: 'owner', binding: 'binding' };
const { BlockedRows } = compile<{ BlockedRows: typeof import('./BlockedRows').BlockedRows }>(
  new URL('./BlockedRows.tsx', import.meta.url),
  {
    'react/jsx-runtime': runtime,
    react,
    '@/i18n/client': { useT: () => translate },
    '../security/step-up-actions': {
      verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }),
    },
    '../../PersonRow': { PersonRow },
    './UnblockButton': {
      UnblockButton: ({ targetId, owner }: { targetId: string; owner: { userId: string } }) =>
        createElement(
          'button',
          { 'data-fixture-target': targetId, 'data-fixture-owner': owner.userId },
          'Unblock',
        ),
    },
    './blocked-page-actions': { loadOwnBlocksPage: vi.fn() },
  },
);
const cursor = compile<typeof import('./blocked-cursor')>(
  new URL('./blocked-cursor.ts', import.meta.url),
  {},
);
const reader = compile<typeof import('./blocked-page-read')>(
  new URL('./blocked-page-read.ts', import.meta.url),
  {
    '@/lib/api': { api: read },
    '@/lib/people': { hydratePeople: hydrate },
    './blocked-cursor': cursor,
  },
);
const { default: BlockedPage } = compile<{ default: Page }>(
  new URL('./page.tsx', import.meta.url),
  {
    'react/jsx-runtime': runtime,
    'next/link': { __esModule: true, default: Link },
    '@/i18n/server': { getT: () => Promise.resolve(translate) },
    '@/lib/api': { ApiError: FixtureApiError },
    './BlockedRows': { BlockedRows },
    './blocked-page-read': reader,
    '../own-list-scope': { ownListScope: () => Promise.resolve(owner) },
    '../security/step-up-actions': {
      verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }),
    },
  },
);

beforeEach(() => {
  read.mockReset();
  hydrate.mockReset();
});

it('ordinary unavailable profile rows do not reveal or render their ordinary actions', () => {
  const html = renderToStaticMarkup(
    createElement(PersonRow, {
      summary: undefined,
      action: createElement('button', null, 'Ordinary contact action'),
    }),
  );
  expect(html).toContain('Not available');
  expect(html).not.toContain('Ordinary contact action');
  expect(html).not.toContain('<a ');
  expect(html).not.toContain('<button');
  expect(html).not.toContain('sm:flex-nowrap');
});

it('unavailable rows may render the explicit relationship-owned undo, never an ordinary action', () => {
  const html = renderToStaticMarkup(
    createElement(PersonRow, {
      summary: undefined,
      action: createElement('button', null, 'Ordinary contact action'),
      unavailableAction: createElement('button', null, 'Permitted undo'),
    }),
  );
  expect(html).toContain('Permitted undo');
  expect(html).not.toContain('Ordinary contact action');
  expect(html).not.toContain('<a ');
});

it('the owner can unblock the exact own block record when its profile is omitted', async () => {
  read.mockImplementationOnce((_path: string, opts: { onHeaders: (headers: Headers) => void }) => {
    opts.onHeaders(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve([{ userId: blockedId, since }]);
  });
  hydrate.mockResolvedValueOnce(new Map());
  const html = renderToStaticMarkup(await BlockedPage());
  expect(read).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/graph/blocks?limit=100',
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([blockedId]);
  expect(html).toContain('Not available');
  expect(html).toContain(`data-fixture-target="${blockedId}"`);
  expect(html).toContain('>Unblock</button>');
  expect(html).toContain('flex flex-wrap items-center gap-12 p-12 sm:flex-nowrap');
  expect(html).toContain('w-full min-w-0 sm:w-auto sm:max-w-[60%] sm:shrink-0');
  expect(html).not.toContain('data-fixture-handle');
  expect(html).not.toContain('/u/');
});

it('does not duplicate the undo control when a visible row has both action props', async () => {
  read.mockImplementationOnce((_path: string, opts: { onHeaders: (headers: Headers) => void }) => {
    opts.onHeaders(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve([{ userId: blockedId, since }]);
  });
  hydrate.mockResolvedValueOnce(
    new Map([
      [blockedId, { userId: blockedId, handle: 'visible-fixture', displayName: 'Visible fixture' }],
    ]),
  );
  const html = renderToStaticMarkup(await BlockedPage());
  expect(html.match(/>Unblock<\/button>/g)).toHaveLength(1);
  expect(html).toContain('data-fixture-owner="owner"');
  expect(html).toContain('href="/u/visible-fixture"');
  expect(html).toContain('flex flex-wrap items-center gap-12 p-12 sm:flex-nowrap');
  expect(html).toContain('w-full min-w-0 sm:w-auto sm:max-w-[60%] sm:shrink-0');
});

it('shows More for a full own block page without putting target identity or cursor in a URL', async () => {
  const records = Array.from({ length: 100 }, (_, i) => ({
    userId: '11111111-1111-4111-8111-' + (100 - i).toString(16).padStart(12, '0'),
    since,
  }));
  read.mockImplementationOnce((_path: string, opts: { onHeaders: (headers: Headers) => void }) => {
    opts.onHeaders(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve(records);
  });
  hydrate.mockResolvedValueOnce(new Map());
  const html = renderToStaticMarkup(await BlockedPage());
  expect(html).toContain('Load more');
  expect(html).not.toContain('beforeId=');
  expect(html).not.toContain('before=');
});
