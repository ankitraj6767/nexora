import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readScheduledStatus, readScheduledStatusDetail } from './read-status';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const id = '11111111-1aba-4111-8111-111111111111';
const author = '22222222-2222-4222-8222-222222222222';
const profile = { userId: author, isSelf: true };
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const own = { id, authorId: author, isOwn: true, pendingApproval: false };
const exact = [`/api/v1/posts/${id}`, { method: 'GET', cache: 'no-store', expectedStatus: 200 }];

beforeEach(() => vi.resetAllMocks());

it('makes no request for an invalid ID', async () => {
  expect(await readScheduledStatus('incorrect')).toBe('unavailable');
  expect(api).not.toHaveBeenCalled();
});

it('recognises only an exact owned published result', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...own, state: 'PUBLISHED', scheduledFor: null });
  expect(await readScheduledStatus(id.toUpperCase())).toBe('published');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, ...exact);
});

it('recognises a still-scheduled exact owner result', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({
      ...own,
      state: 'SCHEDULED',
      scheduledFor: '2040-12-13T10:00:00Z',
    });
  expect(await readScheduledStatus(id)).toBe('scheduled');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, ...exact);
});

it('provides the current authoritative scheduled instant for comparison with a requested move', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({
      ...own,
      state: 'SCHEDULED',
      scheduledFor: '2040-12-13T10:00:00.123456Z',
      body: 'Synthetic private text',
      authorId: author,
    });
  expect(await readScheduledStatusDetail(id)).toEqual({
    status: 'scheduled',
    scheduledFor: '2040-12-13T10:00:00.123456Z',
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, ...exact);
});

it.each([
  { ...own, id: 'different', state: 'PUBLISHED' },
  { ...own, authorId: 'different', state: 'PUBLISHED' },
  { ...own, authorPage: { pageId: author }, state: 'PUBLISHED' },
  { ...own, communityId: author, state: 'PUBLISHED' },
  { ...own, eventId: author, state: 'PUBLISHED' },
  { ...own, isOwn: false, state: 'PUBLISHED' },
  { ...own, isOwn: 'true', state: 'PUBLISHED' },
  { state: 'PUBLISHED' },
  null,
])('does not report any state for a non-exact owned response', async (response) => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(response);
  expect(await readScheduledStatus(id)).toBe('unavailable');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, ...exact);
});

it.each([
  { ...own, state: 'PUBLISHED', archivedAt: '2040-12-13T10:00:00Z' },
  { ...own, state: 'PUBLISHED', pendingApproval: true },
  { ...own, state: 'SCHEDULED', scheduledFor: 'invalid' },
  { ...own, state: 'UNKNOWN' },
])('does not infer a state from an incomplete exact response', async (response) => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(response);
  expect(await readScheduledStatus(id)).toBe('unconfirmed');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, ...exact);
});

it.each([401, 403, 404, 503])('does not infer a cancellation from HTTP %i', async (status) => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockRejectedValueOnce(new ApiError(status, undefined, 'Inert error'));
  expect(await readScheduledStatus(id)).toBe(status === 503 ? 'unconfirmed' : 'unavailable');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, ...exact);
});

it('fresh direct status route verifies exact active own identity before reading selected post', async () => {
  vi.mocked(api).mockResolvedValue({ userId: author, isSelf: false });
  expect(await readScheduledStatus(id)).toBe('unavailable');
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', read);
});
