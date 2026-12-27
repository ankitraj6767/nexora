import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import {
  exactManagedPages,
  exactFollowedPages,
  readManagedPages,
  readFollowedPages,
} from './managed-pages';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  first = '33333333-3333-4333-8333-333333333333',
  second = '44444444-4444-4444-8444-444444444444';
const managed = {
  id: first,
  name: 'Synthetic draft',
  slug: 'synthetic-draft',
  category: 'Education',
  state: 'DRAFT',
  viewerRole: 'ADMIN',
  createdAt: '2026-12-01T00:00:00Z',
  ownerUserId: owner,
  contactEmail: 'fixture@example.invalid',
};
const later = {
  ...managed,
  id: second,
  name: 'Synthetic published',
  slug: 'synthetic-published',
  state: 'PUBLISHED',
  viewerRole: 'ANALYST',
  createdAt: '2026-12-02T00:00:00Z',
  ownerUserId: other,
};
const follow = { ...later, viewerFollows: true };
const envelope = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const scope = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
beforeEach(() => vi.resetAllMocks());
it('native managed role rows preserve actual role-grant order rather than page creation, no raw contacts or owner fields', () => {
  expect(exactManagedPages(envelope([managed, later], 'cursor_2'))).toEqual({
    items: [
      {
        id: first,
        name: managed.name,
        slug: managed.slug,
        category: managed.category,
        role: 'ADMIN',
        state: 'DRAFT',
      },
      {
        id: second,
        name: later.name,
        slug: later.slug,
        category: later.category,
        role: 'ANALYST',
        state: 'PUBLISHED',
      },
    ],
    nextCursor: 'cursor_2',
  });
});
it('both native empty and short continuation are preserved, following published-only UI never infers end from filtered role rows', () => {
  expect(exactManagedPages(envelope([], 'continue'))).toEqual({
    items: [],
    nextCursor: 'continue',
  });
  expect(
    exactFollowedPages(envelope([{ ...managed, viewerFollows: true }, follow], 'continue')),
  ).toEqual({
    items: [{ id: second, name: later.name, category: later.category }],
    nextCursor: 'continue',
  });
  expect(exactFollowedPages(envelope([{ ...managed, viewerFollows: true }], 'continue'))).toEqual({
    items: [],
    nextCursor: 'continue',
  });
  expect(exactFollowedPages(envelope([]))).toEqual({ items: [], nextCursor: null });
});
it.each([
  envelope([managed, managed]),
  envelope([{ ...managed, viewerRole: null }]),
  envelope([{ ...managed, state: 'UNKNOWN' }]),
  envelope([], 'same'),
  envelope([], 'bad&token'),
  { items: [], totalCount: null },
  { items: [], nextCursor: null, totalCount: 2 },
  envelope(Array.from({ length: 51 }, () => managed)),
])('invalid managed receipt cannot render empty/confirmed %#', (value) =>
  expect(exactManagedPages(value, 'same')).toBeNull(),
);
it.each([
  envelope([{ ...follow, viewerFollows: false }]),
  envelope([{ ...managed, viewerRole: null, viewerFollows: true }]),
  envelope([follow, follow]),
  envelope([{ ...follow, id: 'not uuid' }]),
])('inconsistent following authority/identity cannot render %#', (value) =>
  expect(exactFollowedPages(value)).toBeNull(),
);
it('exact current actor and distinct native endpoint signed position, not page creation order or fallback', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(envelope([managed], 'next_opaque'));
  expect(await readManagedPages(owner, 'managed_opaque')).toMatchObject({
    kind: 'ready',
    items: [{ id: first }],
    older: true,
    nextCursor: 'next_opaque',
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', scope],
    ['/api/v1/pages/mine?limit=50&cursor=managed_opaque', scope],
  ]);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(envelope([follow]));
  expect(await readFollowedPages(owner, 'follow_opaque')).toMatchObject({
    kind: 'ready',
    items: [{ id: second }],
    older: true,
    nextCursor: null,
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', scope],
    ['/api/v1/pages/following?limit=50&cursor=follow_opaque', scope],
  ]);
});
for (const read of [readManagedPages, readFollowedPages]) {
  it('malformed URL, changed actor, expired/wrong native scope retire and do not fall back', async () => {
    expect(await read(owner, ['one', 'two'])).toEqual({ kind: 'invalid' });
    expect(api).not.toHaveBeenCalled();
    vi.mocked(api).mockResolvedValueOnce({ userId: other });
    expect(await read(owner)).toEqual({ kind: 'denied' });
    expect(api).toHaveBeenCalledOnce();
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockRejectedValueOnce(
        new ApiError(
          400,
          { error: { code: 'INVALID_CURSOR', message: 'Fixture invalid cursor' } },
          'fixture',
        ),
      );
    expect(await read(owner, 'older_opaque')).toEqual({ kind: 'invalid' });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('native outage/denial are not empty; no legacy or anonymous retry', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
    expect(await read(owner)).toEqual({ kind: 'unavailable', retry: true });
    expect(api).toHaveBeenCalledTimes(2);
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockRejectedValueOnce(new ApiError(403, undefined, 'fixture'));
    expect(await read(owner)).toEqual({ kind: 'denied' });
    expect(api).toHaveBeenCalledTimes(2);
  });
}
