import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  eventEditBase,
  type EventEditScope,
  type EventEditPatch,
} from '@/lib/event-update-receipt';
import { updateEvent } from './event-actions';
import type { EventView } from '@/lib/types';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const actor = '11111111-1111-4111-8111-111111111111',
  host = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333',
  other = '44444444-4444-4444-8444-444444444444';
const event: EventView = {
  id,
  hostId: host,
  title: 'Original',
  description: 'Details',
  visibility: 'PRIVATE',
  startsAt: '2026-12-28T19:00:23Z',
  endsAt: '2026-12-28T20:00:37Z',
  timezone: 'Asia/Kolkata',
  online: false,
  locationName: 'Original place',
  locationLat: 12.345,
  locationLon: 78.123,
  goingCount: 1,
  interestedCount: 0,
  canManage: true,
  state: 'SCHEDULED',
  cohostIds: [actor],
  viewerInvited: false,
  createdAt: '2026-12-26T12:00:00Z',
};
const scope: EventEditScope = {
  eventId: id,
  expectedViewerId: actor,
  expectedHostId: host,
  base: eventEditBase(event),
};
const path = `/api/v1/events/${id}`;
const read = { expectedStatus: 200, rejectRedirect: true };
function preflight(current = event) {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(current);
}
beforeEach(() => vi.resetAllMocks());
it('cohost exact current sparse title-only patch preserves every other authorized editable field', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce({ ...event, title: 'Renamed' });
  expect(await updateEvent(scope, { title: ' Renamed ' })).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, read);
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: { title: 'Renamed' },
    ...read,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it('explicit reschedule preserves untouched seconds and zone; omitting end with startsAt clears known old end', async () => {
  const patch = {
    startsAt: '2026-12-28T19:05:00.000Z',
    endsAt: event.endsAt,
    timezone: event.timezone,
  };
  preflight();
  vi.mocked(api).mockResolvedValueOnce({ ...event, startsAt: '2026-12-28T19:05:00Z' });
  expect(await updateEvent(scope, patch)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: patch,
    ...read,
    noRetry: true,
  });
  vi.resetAllMocks();
  preflight();
  vi.mocked(api).mockResolvedValueOnce({ ...event, endsAt: undefined });
  expect(await updateEvent(scope, { startsAt: event.startsAt, timezone: event.timezone })).toEqual({
    ok: true,
  });
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: { startsAt: event.startsAt, timezone: event.timezone },
    ...read,
    noRetry: true,
  });
});
it('online-only relocate preserves actual existing coordinates; explicit changed venue clears old coordinates', async () => {
  const online = {
    relocate: true,
    online: true,
    onlineUrl: 'https://example.invalid/fixture',
    locationName: event.locationName,
    locationLat: event.locationLat,
    locationLon: event.locationLon,
  };
  preflight();
  vi.mocked(api).mockResolvedValueOnce({ ...event, online: true, onlineUrl: online.onlineUrl });
  expect(await updateEvent(scope, online)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: online,
    ...read,
    noRetry: true,
  });
  vi.resetAllMocks();
  const moved = { relocate: true, online: false, locationName: 'New place' };
  preflight();
  vi.mocked(api).mockResolvedValueOnce({
    ...event,
    locationName: 'New place',
    locationLat: undefined,
    locationLon: undefined,
  });
  expect(await updateEvent(scope, moved)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: moved,
    ...read,
    noRetry: true,
  });
});
it.each([
  undefined,
  { ...event, title: 'Wrong' },
  { ...event, title: 'Renamed', id: other },
  { ...event, title: 'Renamed', hostId: other },
  { ...event, title: 'Renamed', canManage: false },
  { ...event, title: 'Renamed', state: 'CANCELLED' },
  { ...event, title: 'Renamed', visibility: 'PUBLIC' },
  { ...event, title: 'Renamed', endsAt: undefined },
  { ...event, title: 'Renamed', locationLat: undefined },
])('mismatched edit receipt cannot be successful or replayed: %j', async (bad) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(bad);
  expect(await updateEvent(scope, { title: 'Renamed' })).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
});
it('stale manager identity, actual concurrent base and missing permissions stop before any write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await updateEvent(scope, { title: 'Renamed' })).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
  for (const current of [
    { ...event, title: 'Newer' },
    { ...event, canManage: false },
    { ...event, hostId: other },
    { ...event, visibility: 'PUBLIC' as const },
  ]) {
    vi.resetAllMocks();
    preflight(current);
    expect(await updateEvent(scope, { title: 'Renamed' })).toEqual({
      ok: false,
      unconfirmed: true,
    });
    expect(api).toHaveBeenCalledTimes(2);
  }
});
it('rejects ignored timezone-only, implicit relocate, invented coordinates, and visibility escalation of locked community', async () => {
  const patches: EventEditPatch[] = [
    { timezone: 'UTC' },
    { endsAt: event.endsAt },
    { locationName: 'New place' },
    {
      relocate: true,
      online: true,
      onlineUrl: 'https://example.invalid/fixture',
      locationName: event.locationName,
    },
    { relocate: true, online: false, locationName: 'New place', locationLat: 1 },
  ];
  for (const patch of patches) expect(await updateEvent(scope, patch)).toEqual({ ok: false });
  const community = {
    ...scope,
    base: { ...scope.base, visibility: 'COMMUNITY' as const, communityId: other },
  };
  expect(await updateEvent(community, { visibility: 'PUBLIC' })).toEqual({ ok: false });
  expect(api).not.toHaveBeenCalled();
});
it('unconfirmed transport or stale conflict retains review-only; validation refusal distinct', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new TypeError('lost'));
  expect(await updateEvent(scope, { title: 'Renamed' })).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(409, undefined, 'Conflict'));
  expect(await updateEvent(scope, { title: 'Renamed' })).toEqual({ ok: false, unconfirmed: true });
  vi.resetAllMocks();
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(422, undefined, 'Invalid title'));
  expect(await updateEvent(scope, { title: 'Renamed' })).toMatchObject({
    ok: false,
    error: 'Invalid title',
  });
});
