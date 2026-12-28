import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';

type Row = typeof import('../PersonRow').PersonRow;
type Page = typeof import('./page').default;
const t = createTranslator('en', en);
const when = '2026-12-25T00:00:00Z';
const inbound = {
  requestId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  createdAt: when,
};
const outbound = {
  requestId: '33333333-3333-4333-8333-333333333333',
  userId: '44444444-4444-4444-8444-444444444444',
  createdAt: when,
};
const follow = {
  followId: '55555555-5555-4555-8555-555555555555',
  userId: '66666666-6666-4666-8666-666666666666',
  requestedAt: when,
};
const incomingPath = '/api/v1/graph/friend-requests/incoming?limit=50';
const outgoingPath = '/api/v1/graph/friend-requests/outgoing?limit=50';
const followPath = '/api/v1/graph/follow-requests?limit=50';
const read = vi.fn((path: string): Promise<unknown> => {
  if (path === incomingPath) return Promise.resolve([inbound]);
  if (path === outgoingPath) return Promise.resolve([outbound]);
  if (path === followPath) return Promise.resolve([follow]);
  throw Error(`Unexpected request: ${path}`);
});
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

const { PersonRow } = compile<{ PersonRow: Row }>(new URL('../PersonRow.tsx', import.meta.url), {
  'react/jsx-runtime': runtime,
  'next/link': { __esModule: true, default: Link },
  '@/lib/format': { absoluteTime: () => when, relativeTime: () => 'now' },
  '@/i18n/client': { useT: () => t },
  './Avatar': {
    Avatar: ({ displayName }: { displayName: string }) => createElement('span', null, displayName),
  },
});

const { default: RequestsPage } = compile<{ default: Page }>(
  new URL('./page.tsx', import.meta.url),
  {
    'react/jsx-runtime': runtime,
    'next/link': { __esModule: true, default: Link },
    '@/lib/api': { api: read },
    '@/lib/people': { hydratePeople: hydrate },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '../PersonRow': { PersonRow },
    './RequestActions': {
      RequestActions: ({ kind, id, handle }: { kind: string; id: string; handle?: string }) =>
        createElement('output', {
          'data-fixture-kind': kind,
          'data-fixture-id': id,
          'data-fixture-handle': handle,
        }),
    },
  },
);

beforeEach(() => {
  read.mockReset();
  hydrate.mockReset();
});

it('preserves only record-owned request actions without leaking hidden profile data', async () => {
  hydrate.mockResolvedValueOnce(new Map());
  const html = renderToStaticMarkup(await RequestsPage());
  expect(read.mock.calls).toEqual([[incomingPath], [outgoingPath], [followPath]]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([inbound.userId, outbound.userId, follow.userId]);
  for (const [kind, id, userId] of [
    ['friend-incoming', inbound.requestId, inbound.userId],
    ['friend-outgoing', outbound.requestId, outbound.userId],
    ['follow-incoming', follow.followId, follow.userId],
  ]) {
    expect(html).toContain(`data-fixture-kind="${kind}" data-fixture-id="${id}"`);
    expect(html).not.toContain(userId);
  }
  expect(html.match(/Not available/g)).toHaveLength(3);
  expect(html).not.toContain('data-fixture-handle');
  expect(html).not.toContain('/u/');
});

it('renders the same existing action once when a profile is genuinely visible', async () => {
  hydrate.mockResolvedValueOnce(
    new Map([
      [
        inbound.userId,
        { userId: inbound.userId, handle: 'public-fixture', displayName: 'Visible fixture' },
      ],
    ]),
  );
  const html = renderToStaticMarkup(await RequestsPage());
  expect(html.match(new RegExp(`data-fixture-id="${inbound.requestId}"`, 'g'))).toHaveLength(1);
  expect(html).toContain('data-fixture-handle="public-fixture"');
  expect(html).toContain('href="/u/public-fixture"');
});

it('a generic unavailable row never renders its ordinary action or an unidentified profile link', () => {
  const html = renderToStaticMarkup(
    createElement(PersonRow, {
      summary: undefined,
      action: createElement('button', null, 'Unowned profile action'),
    }),
  );
  expect(html).toContain('Not available');
  expect(html).not.toContain('Unowned profile action');
  expect(html).not.toContain('<button');
  expect(html).not.toContain('/u/');
});

it('only three successful empty native arrays show the known-empty tray', async () => {
  read.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  hydrate.mockResolvedValueOnce(new Map());
  const html = renderToStaticMarkup(await RequestsPage());
  expect(read.mock.calls).toEqual([[incomingPath], [outgoingPath], [followPath]]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([]);
  expect(html).toContain(t('requests.emptyTitle'));
  expect(html).not.toContain(t('requests.partial'));
});

it('unavailable lists never fabricate an empty requests tray', async () => {
  read
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ items: [] });
  hydrate.mockResolvedValueOnce(new Map());
  const html = renderToStaticMarkup(await RequestsPage());
  expect(read.mock.calls).toEqual([[incomingPath], [outgoingPath], [followPath]]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([]);
  expect(html).toContain(t('requests.partial'));
  expect(html).toContain('href="/requests"');
  expect(html).not.toContain(t('requests.emptyTitle'));
});

it('one unavailable list retains only the other successful ordinary request rows and their decisions', async () => {
  read
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce([outbound])
    .mockResolvedValueOnce([follow]);
  hydrate.mockResolvedValueOnce(new Map());
  const html = renderToStaticMarkup(await RequestsPage());
  expect(read.mock.calls).toEqual([[incomingPath], [outgoingPath], [followPath]]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([outbound.userId, follow.userId]);
  expect(html).toContain(t('requests.partial'));
  expect(html).not.toContain(t('requests.emptyTitle'));
  expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
  expect(html).toContain(`data-fixture-id="${follow.followId}"`);
  expect(html).not.toContain(inbound.requestId);
});
