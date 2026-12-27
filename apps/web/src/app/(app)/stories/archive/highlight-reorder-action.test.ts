import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { reorderOwnHighlights } from './highlight-reorder-action';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const a = '33333333-3333-4333-8333-333333333333';
const b = '44444444-4444-4444-8444-444444444444';
const c = '55555555-5555-4555-8555-555555555555';
const time = '2026-12-27T00:00:00Z';
const rows = (ids: string[]) =>
  ids.map((id, index) => ({
    id,
    ownerId: owner,
    title: 'Fixture ' + id,
    position: index,
    audience: 'FRIENDS',
    storyCount: 0,
    createdAt: time,
    updatedAt: time,
  }));
const baseline = [a, b, c],
  desired = [b, c, a],
  input = { owner, baseline, desired };
const readScope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const read = '/api/v1/stories/users/' + owner + '/highlights';
beforeEach(() => vi.resetAllMocks());
it('exact complete own baseline then one native PUT200 dense order and independent current list, no CAS claim', async () => {
  const current = rows(desired).map((row) => ({ ...row, title: 'Current ' + row.id }));
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(rows(baseline))
    .mockResolvedValueOnce(rows(desired))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(current);
  expect(await reorderOwnHighlights(input)).toEqual({ kind: 'confirmed', items: current });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', readScope],
    [read, readScope],
    [
      '/api/v1/stories/highlights/order',
      {
        method: 'PUT',
        body: { highlightIds: desired },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      },
    ],
    ['/api/v1/users/me', readScope],
    [read, readScope],
  ]);
});
it.each([
  { ...input, baseline: [a, b, b] },
  { ...input, desired: [b, a, a] },
  { ...input, desired: [b, c, other] },
  { ...input, desired: baseline },
  { ...input, desired: [b, a] },
  { ...input, owner: 'invalid' },
])('invalid/no-op/cross-set order cannot write %#', async (value) => {
  expect(['retired', 'rejected']).toContain((await reorderOwnHighlights(value)).kind);
  expect(api).not.toHaveBeenCalled();
});
it.each([rows([b, a, c]), rows([a, b]), rows([a, b, c, other])])(
  'known changed complete current baseline review-only before write %#',
  async (current) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(current);
    expect(await reorderOwnHighlights(input)).toEqual({ kind: 'review' });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('wrong owner initial proof retires, no order read or mutation', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await reorderOwnHighlights(input)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
});
it.each([
  rows([b, a, c]),
  rows([b, c]),
  rows(desired).map((row, i) => ({ ...row, position: i + 1 })),
  rows(desired).map((row) => ({ ...row, ownerId: other })),
  null,
])(
  'wrong/malformed server200 order not confirmed, no independent unrelated action %#',
  async (receipt) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(rows(baseline))
      .mockResolvedValueOnce(receipt);
    expect(await reorderOwnHighlights(input)).toEqual({ kind: 'review' });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('native desired order but independent current list differs, review and no replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(rows(baseline))
    .mockResolvedValueOnce(rows(desired))
    .mockResolvedValueOnce({ userId: owner })
    .mockResolvedValueOnce(rows(baseline));
  expect(await reorderOwnHighlights(input)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([400, 403, 422, 404, 408, 409, 503])(
  'known rejection or unknown after one native PUT, no replay %i',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockResolvedValueOnce(rows(baseline))
      .mockRejectedValueOnce(new ApiError(status, undefined, 'fixture'));
    expect(await reorderOwnHighlights(input)).toEqual({
      kind: [400, 403, 422].includes(status) ? 'rejected' : 'review',
    });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
