import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  conversationFindHref,
  conversationSearchPosition,
  loadConversationSearch,
  validConversationSearchRow,
} from './conversation-search-page';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '0191bedb-95c0-7000-8000-000000000001';
const other = '0191bedb-95c0-7000-8000-000000000002';
const id = '0191bedb-95c0-7000-8000-000000000003';
const requestId = '0191bedb-95c0-7000-8000-000000000004';
const at = '2026-12-27T00:00:00.123456789Z';
const row = {
  id,
  type: 'GROUP',
  title: 'Synthetic group',
  participants: [
    { userId: other, admin: false, left: false, joinedAt: at, handle: 'visible-fixture' },
  ],
  unreadCount: 0,
  unreadCapped: false,
  muted: false,
  notificationLevel: 'ALL',
  ownRole: 'MEMBER',
  createdAt: at,
};
const position = { kind: 'search' as const, query: '@Visible-Fixture', cursor: 'signed_opaque' };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());

it('uses native Unicode strip and code-point bounds without lowercasing or changing an opaque cursor', () => {
  expect(conversationSearchPosition(' \u2000@Visible-Fixture\n', 'signed_opaque')).toEqual(
    position,
  );
  expect(conversationSearchPosition('\u00a0name\u00a0', undefined)).toEqual({
    kind: 'search',
    query: '\u00a0name\u00a0',
  });
  expect(conversationSearchPosition('😀'.repeat(200), undefined).kind).toBe('search');
  expect(conversationSearchPosition('😀'.repeat(201), undefined)).toMatchObject({
    kind: 'invalid',
    reason: 'query',
  });
  expect(conversationFindHref(position.query, position.cursor)).toBe(
    '/messages/conversations?q=%40Visible-Fixture&cursor=signed_opaque',
  );
});
it.each([null, ['q'], { q: 'x' }])('rejects repeated/malformed query %#', (query) => {
  expect(conversationSearchPosition(query, undefined)).toMatchObject({
    kind: 'invalid',
    reason: 'query',
  });
});
it.each(['bad&cursor=x', '', ['a', 'b'], 'x'.repeat(513), null])(
  'rejects malformed cursor %#',
  (cursor) => {
    expect(conversationSearchPosition('q', cursor)).toMatchObject({
      kind: 'invalid',
      reason: 'cursor',
    });
  },
);
it('does not search blank form or accept a cursor without a query', () => {
  expect(conversationSearchPosition(undefined, undefined)).toEqual({ kind: 'idle', query: '' });
  expect(conversationSearchPosition(' \n', undefined)).toEqual({ kind: 'idle', query: '' });
  expect(conversationSearchPosition('', 'opaque')).toMatchObject({
    kind: 'invalid',
    reason: 'cursor',
  });
});

it('preserves current native capped authorized participant sample even if viewer not in projection', () => {
  expect(validConversationSearchRow(row, owner)).toBe(true);
  expect(
    validConversationSearchRow(
      { ...row, participants: [{ ...row.participants[0], userId: owner, left: true }] },
      owner,
    ),
  ).toBe(false);
  expect(
    validConversationSearchRow(
      { ...row, participants: [row.participants[0], row.participants[0]] },
      owner,
    ),
  ).toBe(false);
  expect(
    validConversationSearchRow(
      { ...row, request: { requestId, incoming: true, state: 'ACCEPTED' } },
      owner,
    ),
  ).toBe(true);
  expect(
    validConversationSearchRow(
      { ...row, request: { requestId, incoming: true, state: 'PENDING' } },
      owner,
    ),
  ).toBe(false);
  expect(
    validConversationSearchRow(
      { ...row, request: { requestId, incoming: true, state: 'DECLINED' } },
      owner,
    ),
  ).toBe(false);
  expect(
    validConversationSearchRow(
      { ...row, request: { requestId, incoming: false, state: 'PENDING' } },
      owner,
    ),
  ).toBe(true);
  expect(validConversationSearchRow({ ...row, ownRole: ['ADMIN'] }, owner)).toBe(false);
  expect(
    validConversationSearchRow(
      {
        ...row,
        lastMessage: {
          id,
          conversationId: other,
          senderId: other,
          kind: 'TEXT',
          body: 'fixture',
          deletedForEveryone: false,
          sentAt: at,
        },
      },
      owner,
    ),
  ).toBe(false);
});

it.each([
  { items: [], nextCursor: 'more', totalCount: null },
  { items: [row], nextCursor: 'more', totalCount: null },
  { items: [], nextCursor: null, totalCount: null },
])(
  'uses exact native page continuation even when empty; no fallback/count inference %#',
  async (page) => {
    vi.mocked(api).mockResolvedValueOnce(page);
    expect(await loadConversationSearch(owner, position)).toEqual({
      kind: 'page',
      items: page.items,
      nextCursor: page.nextCursor,
    });
    expect(api).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/conversations/search?q=%40Visible-Fixture&limit=20&cursor=signed_opaque',
      scope,
    );
  },
);
it.each([
  null,
  [],
  { items: [], nextCursor: undefined, totalCount: null },
  { items: [], nextCursor: 'signed_opaque', totalCount: null },
  { items: [], nextCursor: 'bad query', totalCount: null },
  { items: [], nextCursor: null, totalCount: 0 },
  { items: [row, row], nextCursor: null, totalCount: null },
  {
    items: [{ ...row, request: { requestId, incoming: true, state: 'PENDING' } }],
    nextCursor: null,
    totalCount: null,
  },
  { items: [{ ...row, unreadCount: -1 }], nextCursor: null, totalCount: null },
])(
  'malformed/current scope violation is unavailable not an empty or partial result %#',
  async (page) => {
    vi.mocked(api).mockResolvedValueOnce(page);
    expect(await loadConversationSearch(owner, position)).toEqual({ kind: 'unavailable' });
    expect(api).toHaveBeenCalledOnce();
  },
);
it.each([
  [400, 'INVALID_CURSOR', 'invalid-cursor'],
  [400, 'VALIDATION_FAILED', 'invalid-query'],
  [401, 'UNAUTHENTICATED', 'unavailable'],
  [403, 'FORBIDDEN', 'unavailable'],
  [404, 'NOT_FOUND', 'unavailable'],
  [503, 'DEPENDENCY_UNAVAILABLE', 'unavailable'],
  [429, 'RATE_LIMIT', 'rate-limited'],
] as const)(
  'never falls back to legacy/global queries after native refusal %s %s',
  async (status, code, kind) => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(status, { error: { code, message: 'Synthetic refusal' } }, 'fixture'),
    );
    expect(await loadConversationSearch(owner, position)).toEqual({ kind });
    expect(api).toHaveBeenCalledOnce();
  },
);
it('invalid current actor does not read any search endpoint', async () => {
  expect(await loadConversationSearch('invalid', position)).toEqual({ kind: 'unavailable' });
  expect(api).not.toHaveBeenCalled();
});
