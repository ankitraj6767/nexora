import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { searchMessagePeople } from './people-search-actions';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewerId = '0191bedb-95c0-7000-8000-000000000004';
const targetId = '0191bedb-95c0-7000-8000-000000000005';
const foreignId = '0191bedb-95c0-7000-8000-000000000006';
beforeEach(() => vi.resetAllMocks());

it('projects only current viewer-authorized user rows and preserves partial-index state', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce({
      degraded: true,
      results: [
        { type: 'USER', id: targetId, handle: 'target', title: 'Target', verified: false },
        { type: 'USER', id: targetId, handle: 'target' },
        { type: 'USER', id: viewerId, handle: 'own' },
        { type: 'POST', id: foreignId, title: 'Not a person' },
      ],
    });
  await expect(searchMessagePeople(viewerId, ' Alice & Bob ')).resolves.toEqual({
    ok: true,
    partial: true,
    candidates: [{ userId: targetId, handle: 'target', displayName: 'Target', verified: false }],
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me');
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/search/users?q=Alice%20%26%20Bob&limit=25');
});
it('does not read search results with another account’s draft scope', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: foreignId });
  await expect(searchMessagePeople(viewerId, 'Alice')).resolves.toEqual({
    ok: false,
    reason: 'changed',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
it('keeps failed identity/search reads distinct from a trustworthy empty result', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'));
  await expect(searchMessagePeople(viewerId, 'Alice')).resolves.toEqual({
    ok: false,
    reason: 'unavailable',
  });
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockRejectedValueOnce(new Error('Failed'));
  await expect(searchMessagePeople(viewerId, 'Alice')).resolves.toEqual({
    ok: false,
    reason: 'unavailable',
  });
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce({ results: [], degraded: false });
  await expect(searchMessagePeople(viewerId, 'Alice')).resolves.toEqual({
    ok: true,
    candidates: [],
    partial: false,
  });
});
it('blank input is an authenticated empty search, not a global directory', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId });
  await expect(searchMessagePeople(viewerId, '   ')).resolves.toEqual({
    ok: true,
    candidates: [],
    partial: false,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
