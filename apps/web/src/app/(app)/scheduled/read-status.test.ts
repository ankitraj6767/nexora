import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { readScheduledStatus } from './read-status';
import { scheduledListHref, scheduledStatusHref } from './status-path';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/viewer', () => ({ getViewer: vi.fn() }));

const id = 'abcdef01-1111-4111-8111-111111111111';
const exact = {
  id,
  isOwn: true,
  state: 'SCHEDULED',
  scheduledFor: '2026-12-13T11:30:00Z',
  pendingApproval: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getViewer).mockResolvedValue({ kind: 'signed-in', me: {} });
});

it('checks one exact native owner read and returns only the status', async () => {
  vi.mocked(api).mockResolvedValueOnce({ ...exact, body: 'Do not project this body' });
  expect(await readScheduledStatus(id.toUpperCase())).toBe('scheduled');
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/posts/${id}`, {
    method: 'GET',
    expectedStatus: 200,
    cache: 'no-store',
    noRetry: true,
    rejectRedirect: true,
  });
});

it('confirms published only for the matching owner response without a schedule', async () => {
  vi.mocked(api).mockResolvedValueOnce({ ...exact, state: 'PUBLISHED', scheduledFor: null });
  expect(await readScheduledStatus(id)).toBe('published');
});

it.each(['anonymous', 'expired'] as const)('never reads a post for a %s viewer', async (kind) => {
  vi.mocked(getViewer).mockResolvedValueOnce({ kind });
  expect(await readScheduledStatus(id)).toBe('unavailable');
  expect(api).not.toHaveBeenCalled();
});

it.each(['', '/another/path', id + '\n', [id, id], undefined])(
  'does not send a read for invalid, duplicate, or empty status input %j',
  async (input) => {
    expect(await readScheduledStatus(input)).toBe('unavailable');
    expect(api).not.toHaveBeenCalled();
  },
);

it.each([
  { ...exact, id: '22222222-2222-4222-8222-222222222222' },
  { ...exact, isOwn: false },
  { ...exact, isOwn: 'true' },
  null,
])('does not confirm wrong scope or malformed identity: %j', async (post) => {
  vi.mocked(api).mockResolvedValueOnce(post);
  expect(await readScheduledStatus(id)).toBe('unavailable');
});

it.each([
  { ...exact, scheduledFor: 'tomorrow' },
  { ...exact, state: 'PUBLISHED' },
  { ...exact, archivedAt: '2026-12-13T11:15:00Z' },
  { ...exact, pendingApproval: true },
  { ...exact, pendingApproval: undefined },
  { ...exact, state: 'DRAFT' },
])('does not confirm an incomplete, archived, pending or unrelated state: %j', async (post) => {
  vi.mocked(api).mockResolvedValueOnce(post);
  expect(await readScheduledStatus(id)).toBe('unconfirmed');
});

it.each([401, 403, 404, 405, 502, 204])(
  'keeps HTTP failures neutral and never repeats the exact read: %i',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Inert reply'));
    expect(await readScheduledStatus(id)).toBe(
      [401, 403, 404].includes(status) ? 'unavailable' : 'unconfirmed',
    );
    expect(api).toHaveBeenCalledTimes(1);
  },
);

it('keeps the opaque cursor separate from the exact status ID and strips check mode on return', () => {
  const href = scheduledStatusHref(id, 'page&limit=10');
  expect(href).toBe(`/scheduled?status=${id}&cursor=page%26limit%3D10`);
  expect(scheduledListHref('page&limit=10')).toBe('/scheduled?cursor=page%26limit%3D10');
  expect(scheduledStatusHref('wrong')).toBeNull();
  expect(scheduledListHref()).toBe('/scheduled');
});
