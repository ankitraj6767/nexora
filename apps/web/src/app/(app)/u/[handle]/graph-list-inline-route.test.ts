import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as React from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import type { GraphRow } from './graph-list';
import { ApiError } from '@/lib/api';
const owner = '11111111-1111-4111-8111-111111111111';
const target = '22222222-2222-4222-8222-222222222222';
const t = createTranslator('en', en);
const fixtureRow: GraphRow = {
  userId: target,
  since: '2027-01-01T00:00:00Z',
  summary: {
    userId: target,
    handle: 'fixture_person',
    displayName: 'Fixture Person',
    verified: false,
  },
};
function compile(path: string, deps: Record<string, unknown>) {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const compiled: Record<string, unknown> = {};
  const load = compileFunction(source, ['exports', 'require']) as (
    out: typeof compiled,
    require: (name: string) => unknown,
  ) => void;
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error('Unexpected graph list fixture dependency ' + name);
    return deps[name];
  });
  return compiled;
}
function render(rows: GraphRow[] = [fixtureRow], viewerId: string | null = owner) {
  const read = vi.fn(),
    write = vi.fn();
  const deps: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => t },
    '@/app/_post/reactions': { useReactionViewer: () => viewerId ?? undefined },
    '../../PersonRow': {
      PersonRow: ({
        summary,
        action,
      }: {
        summary?: GraphRow['summary'];
        action?: React.ReactNode;
      }) => React.createElement('div', null, summary?.displayName ?? 'Unavailable row', action),
    },
    './graph-list-actions': { loadGraphPage: vi.fn() },
    './graph-inline-follow-actions': { readGraphFollowState: read, changeGraphFollowState: write },
  };
  deps['./GraphInlineFollow'] = compile('./GraphInlineFollow.tsx', deps);
  const compiled = compile('./GraphListRows.tsx', deps);
  const Component = compiled.GraphListRows as React.ComponentType<Record<string, unknown>>;
  const html = renderToStaticMarkup(
    React.createElement(Component, {
      list: 'followers',
      userId: owner,
      viewerId: viewerId ?? undefined,
      reviewHref: '/u/fixture_owner/followers',
      initialRows: rows,
      initialNext: null,
      sinceLabel: 'Since',
    }),
  );
  return { html, read, write };
}
it('visible current nonself graph row exposes explicit inline Follow options with no eager relationship reads', () => {
  const result = render();
  expect(result.html).toContain('Fixture Person');
  expect(result.html).toContain('Follow options');
  expect(result.read).not.toHaveBeenCalled();
  expect(result.write).not.toHaveBeenCalled();
});

it('unavailable, self and mismatched rows never offer a relationship lookup or action', () => {
  const invalid: GraphRow[] = [
    { userId: target },
    {
      ...fixtureRow,
      userId: owner,
      summary: { userId: owner, handle: 'fixture_owner', displayName: 'Owner', verified: false },
    },
    {
      ...fixtureRow,
      summary: {
        userId: '33333333-3333-4333-8333-333333333333',
        handle: 'fixture_other',
        displayName: 'Other',
        verified: false,
      },
    },
  ];
  for (const row of invalid) {
    const result = render([row]);
    expect(result.html).not.toContain('Follow options');
    expect(result.read).not.toHaveBeenCalled();
    expect(result.write).not.toHaveBeenCalled();
  }
  const noOwner = render([fixtureRow], null);
  expect(noOwner.html).not.toContain('Follow options');
  expect(noOwner.read).not.toHaveBeenCalled();
});

it('real server graph list passes the request-cached exact current viewer, list and existing review route to visible rows', async () => {
  const read = vi.fn();
  const getViewer = vi.fn(() => Promise.resolve({ kind: 'signed-in', me: { userId: owner } }));
  const api = vi.fn(() =>
    Promise.resolve({ userId: owner, handle: 'fixture_owner', displayName: 'Owner', isSelf: true }),
  );
  const fetchGraphPage = vi.fn(() => Promise.resolve({ rows: [fixtureRow], next: null }));
  const shared: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => t },
    '@/app/_post/reactions': { useReactionViewer: () => owner },
    '../../PersonRow': {
      PersonRow: ({
        summary,
        action,
      }: {
        summary?: GraphRow['summary'];
        action?: React.ReactNode;
      }) => React.createElement('div', null, summary?.displayName, action),
    },
    './graph-list-actions': { loadGraphPage: vi.fn() },
    './graph-inline-follow-actions': {
      readGraphFollowState: read,
      changeGraphFollowState: vi.fn(),
    },
    'next/link': {
      default: ({ href, children }: { href: string; children: React.ReactNode }) =>
        React.createElement('a', { href }, children),
    },
    'next/navigation': {
      notFound: () => {
        throw Error('Fixture not found');
      },
    },
    '@/lib/api': { api, ApiError },
    '@/lib/viewer': { getViewer },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    './graph-list': { fetchGraphPage },
  };
  shared['./GraphInlineFollow'] = compile('./GraphInlineFollow.tsx', shared);
  shared['./GraphListRows'] = compile('./GraphListRows.tsx', shared);
  const compiled = compile('./GraphListPage.tsx', shared);
  const page = compiled.GraphListPage as (props: {
    handle: string;
    list: 'following';
  }) => Promise<React.ReactNode>;
  const html = renderToStaticMarkup(await page({ handle: 'fixture_owner', list: 'following' }));
  expect(html).toContain('Follow options');
  expect(html).toContain('Fixture Person');
  expect(getViewer).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/fixture_owner');
  expect(fetchGraphPage).toHaveBeenCalledExactlyOnceWith('following', owner, null);
  expect(read).not.toHaveBeenCalled();
});
