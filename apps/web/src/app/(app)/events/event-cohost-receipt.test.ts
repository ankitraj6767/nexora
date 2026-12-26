import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { addCohost, removeCohost } from './event-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const host = '11111111-1111-4111-8111-111111111111',
  target = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333',
  other = '44444444-4444-4444-8444-444444444444';
const scope = { eventId: id, expectedHostId: host, expectedViewerId: host, userId: target };
const own = { ...scope, expectedViewerId: target };
const event = { id, hostId: host, state: 'SCHEDULED', canManage: true, cohostIds: [other] };
const added = { ...event, cohostIds: [other, target] };
const removed = { ...event, cohostIds: [other] };
const read = { expectedStatus: 200, rejectRedirect: true };
const path = `/api/v1/events/${id}`;
function preflight(actor: string, current: unknown) {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(current);
}
beforeEach(() => vi.resetAllMocks());

it('host exact native200 adds or removes only selected cohost and returns safe row boolean not roster', async () => {
  preflight(host, event);
  vi.mocked(api).mockResolvedValueOnce(added);
  expect(await addCohost(scope)).toEqual({ ok: true, cohost: true });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, read);
  expect(api).toHaveBeenNthCalledWith(3, path + '/cohosts', {
    method: 'POST',
    body: { userId: target },
    ...read,
    noRetry: true,
  });
  vi.resetAllMocks();
  preflight(host, added);
  vi.mocked(api).mockResolvedValueOnce(removed);
  expect(await removeCohost(scope)).toEqual({ ok: true, cohost: false });
  expect(api).toHaveBeenNthCalledWith(3, path + '/cohosts/' + target, {
    method: 'DELETE',
    ...read,
    noRetry: true,
  });
});
it.each([
  undefined,
  { ...added, id: other },
  { ...added, hostId: other },
  { ...added, canManage: false },
  { ...added, cohostIds: [other] },
  { ...added, cohostIds: [target, target] },
  { ...added, cohostIds: [target, 'malformed'] },
])('malformed or wrong target host receipt remains unconfirmed: %j', async (bad) => {
  preflight(host, event);
  vi.mocked(api).mockResolvedValueOnce(bad);
  expect(await addCohost(scope)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
});
it.each(['SCHEDULED', 'CANCELLED', 'COMPLETED'])(
  'own cohost can step down on %s and confirms lost management only, no private link projected',
  async (state) => {
    preflight(target, {
      ...added,
      state,
      viewerRsvp: 'INTERESTED',
      onlineUrl: 'https://example.invalid/private',
    });
    vi.mocked(api).mockResolvedValueOnce({
      ...removed,
      state,
      canManage: false,
      viewerRsvp: 'INTERESTED',
    });
    expect(await removeCohost(own)).toEqual({ ok: true, cohost: false, authorityRetired: true });
    expect(api).toHaveBeenNthCalledWith(3, path + '/cohosts/' + target, {
      method: 'DELETE',
      ...read,
      noRetry: true,
    });
  },
);
it('own stepdown with stale manager privilege or private RSVP-denied link stays unconfirmed, no replay', async () => {
  for (const bad of [
    { ...removed, canManage: true, viewerRsvp: 'INTERESTED' },
    {
      ...removed,
      canManage: false,
      viewerRsvp: 'INTERESTED',
      onlineUrl: 'https://example.invalid/private',
    },
    { ...added, canManage: false },
  ]) {
    vi.resetAllMocks();
    preflight(target, added);
    vi.mocked(api).mockResolvedValueOnce(bad);
    expect(await removeCohost(own)).toEqual({ ok: false, unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(3);
  }
});
it('cohost cannot appoint another; unrelated self-remove and stale current viewer/authority never write', async () => {
  expect(await addCohost(own)).toEqual({ ok: false, unconfirmed: true });
  expect(await removeCohost({ ...scope, expectedViewerId: other })).toEqual({
    ok: false,
    unconfirmed: true,
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await addCohost(scope)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  preflight(host, added);
  expect(await addCohost(scope)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(2);
});
it('lost host write returns review-only; definite validation refusal is distinct', async () => {
  preflight(host, event);
  vi.mocked(api).mockRejectedValueOnce(new TypeError('lost'));
  expect(await addCohost(scope)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  preflight(host, event);
  vi.mocked(api).mockRejectedValueOnce(new ApiError(422, undefined, 'Not attending'));
  expect(await addCohost(scope)).toEqual({ ok: false, error: 'Not attending' });
});
