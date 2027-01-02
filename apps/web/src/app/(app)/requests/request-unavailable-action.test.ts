import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { ApiError } from '@/lib/api';

type Row = typeof import('../PersonRow').PersonRow;
type Page = typeof import('./page').default;
const t = createTranslator('en', en);
let currentT = t;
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
const incomingPath = '/api/v1/graph/friend-requests/incoming/page?limit=50';
const incomingScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const envelope = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
  empty: items.length === 0,
});
const outgoingPath = '/api/v1/graph/friend-requests/outgoing/page?limit=50';
const followPath = '/api/v1/graph/follow-requests/page?limit=50';
const read = vi.fn((path: string, _options?: unknown): Promise<unknown> => {
  if (path === incomingPath) return Promise.resolve(envelope([inbound]));
  if (path === outgoingPath) return Promise.resolve(envelope([outbound]));
  if (path === followPath) return Promise.resolve(envelope([follow]));
  throw Error(`Unexpected request: ${path}`);
});
const hydrate = vi.fn();
const currentOwner = '99999999-9999-4999-8999-999999999999';
const getViewer = vi.fn(() => Promise.resolve({ kind: 'signed-in', me: { userId: currentOwner } }));
const runtime = { Fragment, jsx, jsxs };
const Link = ({ children, prefetch, ...props }: { children?: ReactNode; prefetch?: boolean }) =>
  createElement(
    'a',
    { ...props, 'data-fixture-link': prefetch === false ? 'no-prefetch' : undefined },
    children,
  );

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
  '@/i18n/client': { useT: () => currentT },
  './Avatar': {
    Avatar: ({ displayName }: { displayName: string }) => createElement('span', null, displayName),
  },
});

const { default: RequestsPage } = compile<{ default: Page }>(
  new URL('./page.tsx', import.meta.url),
  {
    'react/jsx-runtime': runtime,
    'next/link': { __esModule: true, default: Link },
    '@/lib/api': { api: read, ApiError },
    '@/lib/people': { hydratePeople: hydrate },
    '@/lib/viewer': { getViewer },
    '@/i18n/server': { getT: () => Promise.resolve(currentT) },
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

async function page(
  params: {
    incomingCursor?: string | string[];
    outgoingCursor?: string | string[];
    followCursor?: string | string[];
  } = {},
) {
  return renderToStaticMarkup(await RequestsPage({ searchParams: Promise.resolve(params) }));
}
beforeEach(() => {
  currentT = t;
  read.mockReset();
  hydrate.mockReset();
  getViewer.mockReset();
});

it('preserves only record-owned request actions without leaking hidden profile data', async () => {
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(read.mock.calls).toEqual([
    [incomingPath, incomingScope],
    [outgoingPath, incomingScope],
    [followPath, incomingScope],
  ]);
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
  const html = await page();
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

it('only successful first friend pages terminal and terminal native follow page show known-empty tray', async () => {
  read
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(read.mock.calls).toEqual([
    [incomingPath, incomingScope],
    [outgoingPath, incomingScope],
    [followPath, incomingScope],
  ]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([]);
  expect(html).toContain(t('requests.emptyTitle'));
  expect(html).not.toContain(t('requests.partial'));
});

it('unavailable lists never fabricate an empty requests tray', async () => {
  read
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce({ items: [] });
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(read.mock.calls).toEqual([
    [incomingPath, incomingScope],
    [outgoingPath, incomingScope],
    [followPath, incomingScope],
  ]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([]);
  expect(html).toContain(t('requests.partial'));
  expect(html).toContain('href="/requests"');
  expect(html).not.toContain(t('requests.emptyTitle'));
});

it('one unavailable list retains only the other successful ordinary request rows and their decisions', async () => {
  read
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce(envelope([outbound]))
    .mockResolvedValueOnce(envelope([follow]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(read.mock.calls).toEqual([
    [incomingPath, incomingScope],
    [outgoingPath, incomingScope],
    [followPath, incomingScope],
  ]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([outbound.userId, follow.userId]);
  expect(html).toContain(t('requests.partial'));
  expect(html).not.toContain(t('requests.emptyTitle'));
  expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
  expect(html).toContain(`data-fixture-id="${follow.followId}"`);
  expect(html).not.toContain(inbound.requestId);
});

it('incoming current native signed receipt opens exact page and exposes its opaque continuation', async () => {
  const next = 'opaque+/?next=';
  read
    .mockResolvedValueOnce(envelope([inbound], next))
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(read.mock.calls[0]?.[0]).toBe('/api/v1/graph/friend-requests/incoming/page?limit=50');
  expect(html).toContain('href="/requests?incomingCursor=' + encodeURIComponent(next) + '"');
  expect(html).toContain(`data-fixture-id="${inbound.requestId}"`);
});

it('native incoming empty continuation is not globally empty and preserves only current selected opaque position', async () => {
  const current = 'current+/?token=',
    next = 'next+/?token=';
  read
    .mockResolvedValueOnce(envelope([], next))
    .mockResolvedValueOnce(envelope([outbound]))
    .mockResolvedValueOnce(envelope([follow]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page({ incomingCursor: current });
  expect(read.mock.calls).toEqual([
    [incomingPath + '&cursor=' + encodeURIComponent(current), incomingScope],
    [outgoingPath, incomingScope],
    [followPath, incomingScope],
  ]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([outbound.userId, follow.userId]);
  expect(html).toContain(t('requests.incomingPageEmpty'));
  expect(html).toContain('href="/requests?incomingCursor=' + encodeURIComponent(next) + '"');
  expect(html).toContain('data-fixture-link="no-prefetch"');
  expect(html).toContain('href="/requests"');
  expect(html).not.toContain(t('requests.emptyTitle'));
  expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
  expect(html).toContain(`data-fixture-id="${follow.followId}"`);
});
it('older terminal empty incoming page is distinct from a fresh globally empty tray', async () => {
  read
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page({ incomingCursor: 'last' });
  expect(html).toContain(t('requests.incomingPageEmpty'));
  expect(html).toContain(t('requests.incomingFirstPage'));
  expect(html).not.toContain(t('requests.emptyTitle'));
  expect(html).not.toContain(t('common.showOlder'));
  expect(read.mock.calls).toEqual([
    [incomingPath + '&cursor=last', incomingScope],
    [outgoingPath, incomingScope],
    [followPath, incomingScope],
  ]);
});
it.each([{ raw: '' }, { raw: ' ' }, { raw: ['one', 'two'] }])(
  'repeated or blank incoming position reads only independent outgoing and follow lists, explicit first review %j',
  async ({ raw }) => {
    read.mockResolvedValueOnce(envelope([outbound])).mockResolvedValueOnce(envelope([follow]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ incomingCursor: raw });
    expect(read.mock.calls).toEqual([
      [outgoingPath, incomingScope],
      [followPath, incomingScope],
    ]);
    expect(html).toContain(t('requests.incomingCursorInvalid'));
    expect(html).toContain('href="/requests"');
    expect(html).not.toContain(t('requests.emptyTitle'));
    expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
    expect(html).toContain(`data-fixture-id="${follow.followId}"`);
  },
);
it('exact native invalid cursor uses explicit first incoming review and preserves other rows; Hindi copy', async () => {
  currentT = createTranslator('hi', hi, en);
  read
    .mockRejectedValueOnce(
      new ApiError(
        400,
        { error: { code: 'INVALID_CURSOR', message: 'Synthetic expired' } },
        'expired',
      ),
    )
    .mockResolvedValueOnce(envelope([outbound]))
    .mockResolvedValueOnce(envelope([follow]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page({ incomingCursor: 'expired+opaque' });
  expect(read.mock.calls).toEqual([
    [incomingPath + '&cursor=expired%2Bopaque', incomingScope],
    [outgoingPath, incomingScope],
    [followPath, incomingScope],
  ]);
  expect(html).toContain(currentT('requests.incomingCursorInvalid'));
  expect(html).toContain(currentT('requests.incomingFirstPage'));
  expect(html).not.toContain('incomingCursor=');
  expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
  expect(html).toContain(`data-fixture-id="${follow.followId}"`);
});
it.each([429, 503])(
  'transient incoming native %i remains same-position explicit document retry, no fallback',
  async (status) => {
    const current = 'current+/?token';
    read
      .mockRejectedValueOnce(new ApiError(status, undefined, 'Synthetic unavailable'))
      .mockResolvedValueOnce(envelope([outbound]))
      .mockResolvedValueOnce(envelope([follow]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ incomingCursor: current });
    expect(read.mock.calls).toEqual([
      [incomingPath + '&cursor=' + encodeURIComponent(current), incomingScope],
      [outgoingPath, incomingScope],
      [followPath, incomingScope],
    ]);
    expect(html).toContain(t('requests.partial'));
    const retry = html
      .match(/<a[^>]*>/g)
      ?.find((tag) =>
        tag.includes('href="/requests?incomingCursor=' + encodeURIComponent(current) + '"'),
      );
    expect(retry).toBeDefined();
    expect(retry).not.toContain('data-fixture-link');
    expect(html).not.toContain(t('requests.emptyTitle'));
    expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
    expect(html).toContain(`data-fixture-id="${follow.followId}"`);
  },
);
it.each(
  [
    [inbound],
    { items: [inbound], nextCursor: null, totalCount: null },
    { ...envelope([inbound]), empty: true },
    { ...envelope([inbound]), totalCount: 1 },
    { items: [inbound], empty: false, totalCount: null },
    envelope([inbound], 'current'),
    envelope([inbound], ' '),
    envelope([inbound, inbound]),
    envelope([{ ...inbound, requestId: 'not-a-native-id' }]),
    envelope([{ ...inbound, createdAt: 'invalid' }]),
  ].map((receipt) => ({ receipt })),
)(
  'malformed incoming native receipt never renders any selected incoming rows or falsely empty tray %j',
  async ({ receipt }) => {
    read
      .mockResolvedValueOnce(receipt)
      .mockResolvedValueOnce(envelope([outbound]))
      .mockResolvedValueOnce(envelope([follow]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ incomingCursor: 'current' });
    expect(read.mock.calls).toEqual([
      [incomingPath + '&cursor=current', incomingScope],
      [outgoingPath, incomingScope],
      [followPath, incomingScope],
    ]);
    expect(hydrate).toHaveBeenCalledExactlyOnceWith([outbound.userId, follow.userId]);
    expect(html).toContain(t('requests.partial'));
    expect(html).not.toContain(inbound.requestId);
    expect(html).not.toContain(t('requests.emptyTitle'));
    expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
  },
);
it('independent outgoing/follow outage does not discard current valid incoming rows/cursor', async () => {
  read
    .mockResolvedValueOnce(envelope([inbound], 'next'))
    .mockRejectedValueOnce(new Error('Synthetic outgoing outage'))
    .mockResolvedValueOnce(envelope([follow]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page({ incomingCursor: 'current' });
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([inbound.userId, follow.userId]);
  expect(html).toContain(`data-fixture-id="${inbound.requestId}"`);
  expect(html).toContain('href="/requests?incomingCursor=next"');
  expect(html).toContain('href="/requests?incomingCursor=current"');
  expect(html).toContain(t('requests.partial'));
  expect(html).not.toContain(t('requests.emptyTitle'));
});

const secondInbound = {
  ...inbound,
  requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  userId: '77777777-7777-4777-8777-777777777777',
};
it('native full microsecond descending order is compared without JS millisecond collapse or row reordering', async () => {
  const newest = { ...inbound, createdAt: '2026-12-25T00:00:00.123456Z' };
  const older = { ...secondInbound, createdAt: '2026-12-25T00:00:00.123455Z' };
  read
    .mockResolvedValueOnce(envelope([newest, older]))
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([newest.userId, older.userId]);
  expect(html.indexOf(newest.requestId)).toBeLessThan(html.indexOf(older.requestId));
  expect(getViewer).toHaveBeenCalledTimes(1);
});
it('equal native persisted instant accepts only descending UUID tie order, including zero-only fractional padding', async () => {
  const newest = { ...secondInbound, createdAt: '2026-12-25T00:00:00.123456000Z' };
  const older = { ...inbound, createdAt: '2026-12-25T00:00:00.123456Z' };
  read
    .mockResolvedValueOnce(envelope([newest, older]))
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([newest.userId, older.userId]);
  expect(html.indexOf(newest.requestId)).toBeLessThan(html.indexOf(older.requestId));
});
it.each([
  { rows: [{ ...inbound, createdAt: '2026-12-25T00:00:00.123456001Z' }] },
  { rows: [{ ...inbound, createdAt: '2026-12-25T05:30:00+05:30' }] },
  { rows: [{ ...inbound, createdAt: '2026-02-31T00:00:00Z' }] },
  {
    rows: [
      { ...inbound, createdAt: '2026-12-25T00:00:00.123455Z' },
      { ...secondInbound, createdAt: '2026-12-25T00:00:00.123456Z' },
    ],
  },
  { rows: [inbound, secondInbound] },
  { rows: [{ ...inbound, message: 'x'.repeat(301) }] },
  { rows: [{ ...inbound, requestId: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }] },
  { rows: [{ ...inbound, userId: currentOwner }] },
  { rows: [secondInbound, { ...inbound, userId: secondInbound.userId }] },
])(
  'rejects malformed native UTC tuple, note, duplicate or exact known self before hydration %j',
  async ({ rows }) => {
    read
      .mockResolvedValueOnce(envelope(rows))
      .mockResolvedValueOnce(envelope([outbound]))
      .mockResolvedValueOnce(envelope([follow]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page();
    expect(hydrate).toHaveBeenCalledExactlyOnceWith([outbound.userId, follow.userId]);
    expect(html).toContain(t('requests.partial'));
    expect(html).not.toContain(inbound.requestId);
    expect(html).not.toContain(secondInbound.requestId);
    expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
  },
);
it('unavailable cached actor never infers a self identity or changes existing authorized incoming row masking', async () => {
  getViewer.mockRejectedValueOnce(new Error('Synthetic viewer unavailable'));
  read
    .mockResolvedValueOnce(envelope([inbound]))
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([inbound.userId]);
  expect(html).toContain(`data-fixture-id="${inbound.requestId}"`);
  expect(html).not.toContain(inbound.userId);
});

it('outgoing current native signed page exposes its opaque continuation', async () => {
  const next = 'opaque+/?outgoing=';
  read
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([outbound], next))
    .mockResolvedValueOnce(envelope([]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(read.mock.calls[1]).toEqual([
    '/api/v1/graph/friend-requests/outgoing/page?limit=50',
    incomingScope,
  ]);
  expect(html).toContain('href="/requests?outgoingCursor=' + encodeURIComponent(next) + '"');
  expect(html).toContain(`data-fixture-id="${outbound.requestId}"`);
});

it('both selected native friend queues preserve independent opaque positions and unchanged follow read', async () => {
  const incomingCursor = 'in+/?token=',
    outgoingCursor = 'out+/?token=';
  read
    .mockResolvedValueOnce(envelope([inbound], 'in-next'))
    .mockResolvedValueOnce(envelope([outbound], 'out-next'))
    .mockResolvedValueOnce(envelope([follow]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page({ incomingCursor, outgoingCursor });
  const i = encodeURIComponent(incomingCursor),
    o = encodeURIComponent(outgoingCursor);
  expect(read.mock.calls).toEqual([
    [incomingPath + '&cursor=' + i, incomingScope],
    [outgoingPath + '&cursor=' + o, incomingScope],
    [followPath, incomingScope],
  ]);
  for (const href of [
    `/requests?incomingCursor=in-next&amp;outgoingCursor=${o}`,
    `/requests?incomingCursor=${i}&amp;outgoingCursor=out-next`,
    `/requests?outgoingCursor=${o}`,
    `/requests?incomingCursor=${i}`,
  ]) {
    expect(html).toContain(`href="${href}"`);
  }
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([inbound.userId, outbound.userId, follow.userId]);
  expect(html).toContain(
    `data-fixture-kind="friend-outgoing" data-fixture-id="${outbound.requestId}"`,
  );
  expect(html).not.toContain(outbound.userId);
  expect(html).not.toContain('DECLINED');
});
it.each([null, 'next'])(
  'outgoing selected empty native page, next %j, does not pretend the whole tray is empty',
  async (next) => {
    read
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope([], next))
      .mockResolvedValueOnce(envelope([]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ outgoingCursor: 'current' });
    expect(html).toContain(t('requests.outgoingPageEmpty'));
    expect(html).toContain(t('requests.outgoingFirstPage'));
    expect(html).not.toContain(t('requests.emptyTitle'));
    if (next) expect(html).toContain('href="/requests?outgoingCursor=next"');
    else expect(html).not.toContain(t('common.showOlder'));
  },
);
it.each([{ raw: '' }, { raw: ['a', 'b'] }])(
  'local invalid outgoing selection does not read it and retains current incoming position %j',
  async ({ raw }) => {
    read.mockResolvedValueOnce(envelope([inbound])).mockResolvedValueOnce(envelope([follow]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ incomingCursor: 'current-in', outgoingCursor: raw });
    expect(read.mock.calls).toEqual([
      [incomingPath + '&cursor=current-in', incomingScope],
      [followPath, incomingScope],
    ]);
    expect(html).toContain(t('requests.outgoingCursorInvalid'));
    expect(html).toContain('href="/requests?incomingCursor=current-in"');
    expect(html).toContain(inbound.requestId);
    expect(html).not.toContain(outbound.requestId);
  },
);
it('exact outgoing INVALID_CURSOR restarts only outgoing; Hindi exact copy and incoming retained', async () => {
  currentT = createTranslator('hi', hi, en);
  read
    .mockResolvedValueOnce(envelope([inbound]))
    .mockRejectedValueOnce(
      new ApiError(
        400,
        { error: { code: 'INVALID_CURSOR', message: 'Synthetic expired' } },
        'expired',
      ),
    )
    .mockResolvedValueOnce(envelope([follow]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page({ incomingCursor: 'in', outgoingCursor: 'out' });
  expect(html).toContain(currentT('requests.outgoingCursorInvalid'));
  expect(html).toContain(
    `<a href="/requests?incomingCursor=in" class="nx-btn-secondary">${currentT('requests.outgoingFirstPage')}</a>`,
  );
  expect(html).toContain(inbound.requestId);
  expect(read.mock.calls).toEqual([
    [incomingPath + '&cursor=in', incomingScope],
    [outgoingPath + '&cursor=out', incomingScope],
    [followPath, incomingScope],
  ]);
});
it.each([429, 503])(
  'outgoing transient native %i retains both selected positions in explicit same-token retry',
  async (status) => {
    read
      .mockResolvedValueOnce(envelope([inbound]))
      .mockRejectedValueOnce(new ApiError(status, undefined, 'Synthetic unavailable'))
      .mockResolvedValueOnce(envelope([follow]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ incomingCursor: 'in', outgoingCursor: 'out+/?=' });
    expect(html).toContain(
      `<a href="/requests?incomingCursor=in&amp;outgoingCursor=out%2B%2F%3F%3D" class="nx-btn-secondary">${t('common.retry')}</a>`,
    );
    expect(html).toContain(inbound.requestId);
    expect(html).not.toContain(t('requests.emptyTitle'));
    expect(read.mock.calls).toEqual([
      [incomingPath + '&cursor=in', incomingScope],
      [outgoingPath + '&cursor=out%2B%2F%3F%3D', incomingScope],
      [followPath, incomingScope],
    ]);
  },
);
it('incoming invalid restart and follow partial retry each preserve the exact other native selected position', async () => {
  read
    .mockRejectedValueOnce(
      new ApiError(
        400,
        { error: { code: 'INVALID_CURSOR', message: 'Synthetic expired' } },
        'expired',
      ),
    )
    .mockResolvedValueOnce(envelope([outbound]))
    .mockRejectedValueOnce(new Error('Synthetic follow outage'));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page({ incomingCursor: 'in', outgoingCursor: 'out' });
  expect(html).toContain(
    `<a href="/requests?outgoingCursor=out" class="nx-btn-secondary">${t('requests.incomingFirstPage')}</a>`,
  );
  expect(html).toContain(
    '<a href="/requests?incomingCursor=in&amp;outgoingCursor=out" class="nx-btn-secondary">',
  );
  expect(html).toContain(outbound.requestId);
});
it.each([
  { rows: [{ ...outbound, userId: currentOwner }] },
  { rows: [outbound, outbound] },
  { rows: [{ ...outbound, message: 'x'.repeat(301) }] },
  { rows: [{ ...outbound, createdAt: '2026-12-25T00:00:00.123456001Z' }] },
  {
    rows: [
      { ...outbound, createdAt: '2026-12-25T00:00:00.123455Z' },
      { ...secondInbound, createdAt: '2026-12-25T00:00:00.123456Z' },
    ],
  },
])(
  'malformed outgoing identity/note/tuple rejected before hydration without touching incoming %j',
  async ({ rows }) => {
    read
      .mockResolvedValueOnce(envelope([inbound]))
      .mockResolvedValueOnce(envelope(rows))
      .mockResolvedValueOnce(envelope([follow]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page();
    expect(hydrate).toHaveBeenCalledExactlyOnceWith([inbound.userId, follow.userId]);
    expect(html).toContain(t('requests.partial'));
    expect(html).not.toContain(outbound.requestId);
    expect(html).toContain(inbound.requestId);
  },
);

it.each([
  { ...outbound, requestId: inbound.requestId },
  { ...outbound, userId: inbound.userId },
])(
  'contradictory current friend directions retire both action sets before hydration, follow independent %j',
  async (contradictory) => {
    read
      .mockResolvedValueOnce(envelope([inbound], 'in-next'))
      .mockResolvedValueOnce(envelope([contradictory], 'out-next'))
      .mockResolvedValueOnce(envelope([follow]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ incomingCursor: 'in', outgoingCursor: 'out' });
    expect(hydrate).toHaveBeenCalledExactlyOnceWith([follow.userId]);
    expect(html.match(/role="alert"/g)).toHaveLength(2);
    expect(html.match(/href="\/requests\?incomingCursor=in&amp;outgoingCursor=out"/g)).toHaveLength(
      2,
    );
    expect(html).not.toContain('in-next');
    expect(html).not.toContain('out-next');
    expect(html).not.toContain(inbound.requestId);
    expect(html).not.toContain(outbound.requestId);
    expect(html).toContain(`data-fixture-id="${follow.followId}"`);
    expect(read.mock.calls).toEqual([
      [incomingPath + '&cursor=in', incomingScope],
      [outgoingPath + '&cursor=out', incomingScope],
      [followPath, incomingScope],
    ]);
  },
);

it('pending follow current native signed page exposes opaque continuation', async () => {
  const next = 'follow+/?next=';
  read
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([]))
    .mockResolvedValueOnce(envelope([follow], next));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(read.mock.calls[2]).toEqual([
    '/api/v1/graph/follow-requests/page?limit=50',
    incomingScope,
  ]);
  expect(html).toContain('href="/requests?followCursor=' + encodeURIComponent(next) + '"');
  expect(html).toContain(`data-fixture-id="${follow.followId}"`);
});

it('all three native queues preserve the exact independent opaque positions on first/next links', async () => {
  const incomingCursor = 'in+/',
    outgoingCursor = 'out?=',
    followCursor = 'follow+/?=';
  read
    .mockResolvedValueOnce(envelope([inbound], 'in-next'))
    .mockResolvedValueOnce(envelope([outbound], 'out-next'))
    .mockResolvedValueOnce(envelope([follow], 'follow-next'));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page({ incomingCursor, outgoingCursor, followCursor });
  const i = encodeURIComponent(incomingCursor),
    o = encodeURIComponent(outgoingCursor),
    f = encodeURIComponent(followCursor);
  expect(read.mock.calls).toEqual([
    [incomingPath + '&cursor=' + i, incomingScope],
    [outgoingPath + '&cursor=' + o, incomingScope],
    [followPath + '&cursor=' + f, incomingScope],
  ]);
  for (const href of [
    `incomingCursor=in-next&amp;outgoingCursor=${o}&amp;followCursor=${f}`,
    `incomingCursor=${i}&amp;outgoingCursor=out-next&amp;followCursor=${f}`,
    `incomingCursor=${i}&amp;outgoingCursor=${o}&amp;followCursor=follow-next`,
    `outgoingCursor=${o}&amp;followCursor=${f}`,
    `incomingCursor=${i}&amp;followCursor=${f}`,
    `incomingCursor=${i}&amp;outgoingCursor=${o}`,
  ])
    expect(html).toContain(`href="/requests?${href}"`);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([inbound.userId, outbound.userId, follow.userId]);
  expect(html).toContain(
    `data-fixture-kind="follow-incoming" data-fixture-id="${follow.followId}"`,
  );
  expect(html).not.toContain(follow.userId);
});
it.each([null, 'next'])(
  'follow older empty page with next %j remains separate from global empty',
  async (next) => {
    read
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope([]))
      .mockResolvedValueOnce(envelope([], next));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ followCursor: 'current' });
    expect(html).toContain(t('requests.followPageEmpty'));
    expect(html).toContain(t('requests.followFirstPage'));
    expect(html).not.toContain(t('requests.emptyTitle'));
    if (next) expect(html).toContain('href="/requests?followCursor=next"');
    else expect(html).not.toContain(t('common.showOlder'));
  },
);
it.each([{ raw: '' }, { raw: ['one', 'two'] }])(
  'malformed follow selection reads only current independent friend pages %j',
  async ({ raw }) => {
    read.mockResolvedValueOnce(envelope([inbound])).mockResolvedValueOnce(envelope([outbound]));
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ incomingCursor: 'in', outgoingCursor: 'out', followCursor: raw });
    expect(read.mock.calls).toEqual([
      [incomingPath + '&cursor=in', incomingScope],
      [outgoingPath + '&cursor=out', incomingScope],
    ]);
    expect(html).toContain(t('requests.followCursorInvalid'));
    expect(html).toContain(
      `<a href="/requests?incomingCursor=in&amp;outgoingCursor=out" class="nx-btn-secondary">${t('requests.followFirstPage')}</a>`,
    );
    expect(html).toContain(inbound.requestId);
    expect(html).toContain(outbound.requestId);
    expect(html).not.toContain(follow.followId);
  },
);
it.each([400, 429, 503])(
  'native follow recovery %i preserves both friend positions',
  async (status) => {
    currentT = createTranslator('hi', hi, en);
    read
      .mockResolvedValueOnce(envelope([inbound]))
      .mockResolvedValueOnce(envelope([outbound]))
      .mockRejectedValueOnce(
        new ApiError(
          status,
          status === 400
            ? { error: { code: 'INVALID_CURSOR', message: 'Synthetic expired' } }
            : undefined,
          'Synthetic unavailable',
        ),
      );
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({
      incomingCursor: 'in',
      outgoingCursor: 'out',
      followCursor: 'follow+/?=',
    });
    const suffix = status === 400 ? '' : '&amp;followCursor=follow%2B%2F%3F%3D';
    expect(html).toContain(
      `<a href="/requests?incomingCursor=in&amp;outgoingCursor=out${suffix}" class="nx-btn-secondary">${currentT(status === 400 ? 'requests.followFirstPage' : 'common.retry')}</a>`,
    );
    expect(read.mock.calls).toEqual([
      [incomingPath + '&cursor=in', incomingScope],
      [outgoingPath + '&cursor=out', incomingScope],
      [followPath + '&cursor=follow%2B%2F%3F%3D', incomingScope],
    ]);
    expect(html).toContain(inbound.requestId);
    expect(html).toContain(outbound.requestId);
    expect(html).not.toContain(follow.followId);
  },
);
const secondFollow = {
  ...follow,
  followId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  userId: '77777777-7777-4777-8777-777777777777',
};
it('exact follow UTC microsecond order and UUID tie retained; shared counterpart friend/follow is not contradiction', async () => {
  const newest = { ...follow, userId: inbound.userId, requestedAt: '2026-12-25T00:00:00.123456Z' };
  const older = { ...secondFollow, requestedAt: '2026-12-25T00:00:00.123455000Z' };
  read
    .mockResolvedValueOnce(envelope([inbound]))
    .mockResolvedValueOnce(envelope([outbound]))
    .mockResolvedValueOnce(envelope([newest, older]));
  hydrate.mockResolvedValueOnce(new Map());
  const html = await page();
  expect(html).toContain(inbound.requestId);
  expect(html).toContain(outbound.requestId);
  expect(html.indexOf(newest.followId)).toBeLessThan(html.indexOf(older.followId));
  expect(hydrate).toHaveBeenCalledExactlyOnceWith([
    inbound.userId,
    outbound.userId,
    newest.userId,
    older.userId,
  ]);
});
it.each([
  { receipt: [follow] },
  { receipt: { ...envelope([follow]), empty: true } },
  { receipt: { ...envelope([follow]), totalCount: 1 } },
  { receipt: envelope([follow], 'current') },
  { receipt: envelope([follow, follow]) },
  { receipt: envelope([{ ...follow, userId: currentOwner }]) },
  { receipt: envelope([{ ...follow, requestedAt: '2026-12-25T00:00:00.123456001Z' }]) },
  { receipt: envelope([follow, secondFollow]) },
  { receipt: envelope([secondFollow, { ...follow, userId: secondFollow.userId }]) },
  { receipt: envelope([{ ...follow, followId: 'invalid' }]) },
])(
  'malformed follow receipt never hydrates or paints its rows while keeping both friend queues %j',
  async ({ receipt }) => {
    read
      .mockResolvedValueOnce(envelope([inbound]))
      .mockResolvedValueOnce(envelope([outbound]))
      .mockResolvedValueOnce(receipt);
    hydrate.mockResolvedValueOnce(new Map());
    const html = await page({ followCursor: 'current' });
    expect(hydrate).toHaveBeenCalledExactlyOnceWith([inbound.userId, outbound.userId]);
    expect(html).toContain(t('requests.partial'));
    expect(html).not.toContain(follow.followId);
    expect(html).toContain(inbound.requestId);
    expect(html).toContain(outbound.requestId);
  },
);
