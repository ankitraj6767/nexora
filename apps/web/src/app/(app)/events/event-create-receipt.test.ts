import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  eventCreateBody,
  exactEventCreateReceipt,
  type EventCreateDraft,
} from '@/lib/event-create-receipt';
import { createEvent } from './event-actions';
import type { EventView } from '@/lib/types';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const host = '11111111-1111-4111-8111-111111111111';
const event = '22222222-2222-4222-8222-222222222222';
const community = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const draft: EventCreateDraft = {
  expectedViewerId: host,
  title: ' Synthetic event ',
  description: ' Details ',
  visibility: 'COMMUNITY',
  communityId: community,
  startsAt: '2026-12-28T19:00:00.000Z',
  endsAt: '2026-12-28T20:00:00.000Z',
  timezone: 'Asia/Kolkata',
  online: true,
  onlineUrl: ' https://example.invalid/synthetic ',
  locationName: ' Venue ',
};
const body = eventCreateBody(draft)!;
const receipt: EventView = {
  id: event,
  hostId: host,
  canManage: true,
  title: body.title,
  description: body.description,
  visibility: body.visibility,
  communityId: community,
  startsAt: '2026-12-28T19:00:00Z',
  endsAt: '2026-12-28T20:00:00Z',
  timezone: body.timezone,
  online: true,
  onlineUrl: body.onlineUrl,
  locationName: body.locationName,
  goingCount: 1,
  interestedCount: 0,
  state: 'SCHEDULED',
  cohostIds: [],
  viewerRsvp: 'GOING',
  viewerInvited: false,
  createdAt: '2026-12-26T12:00:00.123456Z',
};
beforeEach(() => vi.resetAllMocks());

it('confirms exact host 201, audience/venue/zone, equivalent timestamp bytes, and only returns ID', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: host }).mockResolvedValueOnce(receipt);
  expect(await createEvent(draft)).toEqual({ ok: true, eventId: event });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/events', {
    method: 'POST',
    body: {
      title: 'Synthetic event',
      description: 'Details',
      visibility: 'COMMUNITY',
      communityId: community,
      startsAt: draft.startsAt,
      endsAt: draft.endsAt,
      timezone: 'Asia/Kolkata',
      online: true,
      onlineUrl: 'https://example.invalid/synthetic',
      locationName: 'Venue',
    },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  undefined,
  { ...receipt, id: '../other' },
  { ...receipt, hostId: other },
  { ...receipt, canManage: false },
  { ...receipt, state: 'CANCELLED' },
  { ...receipt, viewerRsvp: undefined },
  { ...receipt, goingCount: 0 },
  { ...receipt, visibility: 'PUBLIC' },
  { ...receipt, communityId: other },
  { ...receipt, title: 'Wrong' },
  { ...receipt, startsAt: '2026-12-28T19:00:00.000000001Z' },
  { ...receipt, endsAt: undefined },
  { ...receipt, timezone: 'UTC' },
  { ...receipt, onlineUrl: undefined },
  { ...receipt, onlineUrl: 'https://other.invalid' },
  { ...receipt, locationName: 'Other place' },
  { ...receipt, description: undefined },
  { ...receipt, pageId: other },
])('malformed or mismatched exact receipt is unconfirmed and not retried: %j', async (bad) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: host }).mockResolvedValueOnce(bad);
  expect(await createEvent(draft)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(2);
});
it('requires exact community/visibility, refuses invalid clock and never silently changes audience', async () => {
  for (const invalid of [
    { ...draft, communityId: undefined },
    { ...draft, visibility: 'PUBLIC' as const },
    { ...draft, startsAt: '2026-02-30T18:00:00.000Z' },
    { ...draft, endsAt: draft.startsAt },
    { ...draft, timezone: 'Invalid/Zone' },
    { ...draft, onlineUrl: '' },
  ]) {
    expect(await createEvent(invalid)).toEqual({ ok: false });
  }
  expect(api).not.toHaveBeenCalled();
});
it('old owner or lost POST does not create again, definite backend validation is distinguishable', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await createEvent(draft)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: host })
    .mockRejectedValueOnce(new TypeError('lost'));
  expect(await createEvent(draft)).toEqual({ ok: false, unconfirmed: true });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: host })
    .mockRejectedValueOnce(new ApiError(422, undefined, 'Invalid fixture'));
  expect(await createEvent(draft)).toMatchObject({ ok: false });
  expect(api).toHaveBeenCalledTimes(2);
});
it('offline event omits old online URL and optional blanks; unknown returned link is not accepted', () => {
  const offline = {
    ...draft,
    visibility: 'PRIVATE' as const,
    communityId: undefined,
    online: false,
    description: ' ',
    locationName: ' ',
  };
  const request = eventCreateBody(offline)!;
  expect(request).not.toHaveProperty('onlineUrl');
  expect(request).not.toHaveProperty('communityId');
  expect(request).not.toHaveProperty('description');
  const response = {
    ...receipt,
    visibility: 'PRIVATE' as const,
    communityId: undefined,
    online: false,
    onlineUrl: undefined,
    description: undefined,
    locationName: undefined,
  };
  expect(exactEventCreateReceipt(response, host, request)).toBe(true);
  expect(
    exactEventCreateReceipt({ ...response, onlineUrl: 'https://other.invalid' }, host, request),
  ).toBe(false);
});
