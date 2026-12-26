import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { inviteToEvent } from './event-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '11111111-1111-4111-8111-111111111111',
  host = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333',
  first = '44444444-4444-4444-8444-444444444444',
  second = '55555555-5555-4555-8555-555555555555',
  other = '66666666-6666-4666-8666-666666666666';
const selected = [first, second];
const scope = { eventId: id, expectedHostId: host, expectedViewerId: actor };
const event = { id, hostId: host, canManage: true, state: 'SCHEDULED' };
const friends = [{ userId: first }, { userId: second }];
const read = { expectedStatus: 200, rejectRedirect: true };
function prepare() {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(event)
    .mockResolvedValueOnce(friends);
}
beforeEach(() => vi.resetAllMocks());

it('current cohost and exact own friends are authorized before one native200; returns only counts not recipient IDs', async () => {
  prepare();
  vi.mocked(api).mockResolvedValueOnce({ invited: [second], skipped: 1 });
  expect(await inviteToEvent(scope, selected)).toEqual({
    ok: true,
    receipt: { sent: 1, skipped: 1 },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/events/${id}`, read);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/graph/friends/${actor}?limit=200`, read);
  expect(api).toHaveBeenNthCalledWith(4, `/api/v1/events/${id}/invites`, {
    method: 'POST',
    body: { inviteeIds: selected },
    ...read,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(4);
});
it('all skipped truthful 0; malformed subset never exposed and cannot be replayed', async () => {
  prepare();
  vi.mocked(api).mockResolvedValueOnce({ invited: [], skipped: 2 });
  expect(await inviteToEvent(scope, selected)).toEqual({
    ok: true,
    receipt: { sent: 0, skipped: 2 },
  });
  for (const bad of [
    { invited: [other], skipped: 1 },
    { invited: [first, first], skipped: 0 },
    { invited: [first], skipped: 0 },
    { invited: [], skipped: 3 },
    undefined,
  ]) {
    vi.resetAllMocks();
    prepare();
    vi.mocked(api).mockResolvedValueOnce(bad);
    expect(await inviteToEvent(scope, selected)).toEqual({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(4);
  }
});
it('retired actor, changed manager/host, and stale/nonfriend selection stop before any invitation', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await inviteToEvent(scope, selected)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
  for (const bad of [
    { ...event, canManage: false },
    { ...event, hostId: other },
    { ...event, state: 'CANCELLED' },
  ]) {
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(bad);
    expect(await inviteToEvent(scope, selected)).toEqual({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(2);
  }
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(event)
    .mockResolvedValueOnce([{ userId: first }]);
  expect(await inviteToEvent(scope, selected)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
});
it('empty/duplicate/self/malformed selection never writes; lost response once remains unconfirmed', async () => {
  for (const ids of [[], [first, first], [actor], ['bad']])
    expect(await inviteToEvent(scope, ids)).toMatchObject({ ok: false });
  expect(api).not.toHaveBeenCalled();
  prepare();
  vi.mocked(api).mockRejectedValueOnce(new TypeError('lost'));
  expect(await inviteToEvent(scope, selected)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  prepare();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      422,
      { error: { code: 'VALIDATION_FAILED', message: 'Invalid selection' } },
      'Invalid selection',
    ),
  );
  expect(await inviteToEvent(scope, selected)).toMatchObject({
    ok: false,
    error: 'Invalid selection',
  });
});
