import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { createPersonalEvent, checkEventOwner } from './actions';
import { createBody, type EventDraft } from '../event-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const draft: EventDraft = {
  title: ' Synthetic event ',
  description: ' Description ',
  visibility: 'PRIVATE',
  startsAt: '2027-01-05T00:30',
  endsAt: '2027-01-05T01:30',
  locationName: ' General venue ',
};
const body = createBody(draft)!;
const created = {
  ...body,
  id,
  hostId: owner,
  state: 'SCHEDULED',
  goingCount: 1,
  interestedCount: 0,
  viewerRsvp: 'GOING',
  viewerInvited: false,
  canManage: true,
  cohostIds: [],
  createdAt: '2027-01-02T00:00:00Z',
};
const me = { userId: owner, isSelf: true };
beforeEach(() => vi.resetAllMocks());
it('exact explicit native offline payload UTC and current-host native201 receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...created, startsAt: '2027-01-05T00:30:00.000Z' });
  expect(await createPersonalEvent(owner, draft)).toEqual({
    saved: { id, title: 'Synthetic event', startsAt: '2027-01-05T00:30:00Z', state: 'SCHEDULED' },
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', { method: 'GET', expectedStatus: 200, cache: 'no-store' }],
    [
      '/api/v1/events',
      {
        method: 'POST',
        expectedStatus: 201,
        noRetry: true,
        body: {
          title: 'Synthetic event',
          description: 'Description',
          visibility: 'PRIVATE',
          startsAt: '2027-01-05T00:30:00Z',
          endsAt: '2027-01-05T01:30:00Z',
          timezone: 'UTC',
          online: false,
          locationName: 'General venue',
        },
      },
    ],
  ]);
});
it('native actual completed receipt accepted truthfully, optional end/place omitted by native projection', async () => {
  const noEnd = {
    ...draft,
    startsAt: '2027-01-01T23:58',
    endsAt: '',
    description: '',
    locationName: '',
    title: '\u00a0',
  };
  const expected = createBody(noEnd);
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({
      ...created,
      ...expected,
      description: null,
      locationName: null,
      state: 'COMPLETED',
    });
  expect(await createPersonalEvent(owner, noEnd)).toEqual({
    saved: { id, title: '\u00a0', startsAt: '2027-01-01T23:58:00Z', state: 'COMPLETED' },
  });
});
it.each([
  { title: '\u2003' },
  { title: 'x'.repeat(161) },
  { description: 'x'.repeat(5001) },
  { locationName: 'x'.repeat(201) },
  { visibility: '' },
  { startsAt: '2027-02-30T00:30' },
  { startsAt: '2027-01-05T24:00' },
  { startsAt: '2027-01-05T00:30Z' },
  { endsAt: '2027-01-05T00:30' },
  { endsAt: '2027-01-04T00:30' },
])('invalid draft %j never reads or writes', async (patch) => {
  expect(await createPersonalEvent(owner, { ...draft, ...patch } as EventDraft)).toHaveProperty(
    'error',
  );
  expect(api).not.toHaveBeenCalled();
});
it.each([{ userId: other, isSelf: true }, { userId: owner, isSelf: false }, null])(
  'wrong current actor %j no write',
  async (raw) => {
    vi.mocked(api).mockResolvedValueOnce(raw);
    expect(await createPersonalEvent(owner, draft)).toMatchObject({ check: true });
    expect(api).toHaveBeenCalledTimes(1);
  },
);
it.each([
  { hostId: other },
  { id: 'bad' },
  { visibility: 'PUBLIC' },
  { title: 'Other title' },
  { startsAt: '2027-01-05T00:31:00Z' },
  { endsAt: null },
  { timezone: 'Asia/Kolkata' },
  { online: true },
  { onlineUrl: 'https://example.test/unsafe' },
  { communityId: other },
  { pageId: other },
  { coverMediaId: other },
  { locationLat: 1 },
  { locationName: 'Different venue' },
  { state: 'CANCELLED' },
  { viewerRsvp: 'INTERESTED' },
  { goingCount: 0 },
  { viewerInvited: true },
  { canManage: false },
  { cohostIds: [other] },
])('wrong exact native receipt %j remains ambiguous', async (patch) => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...created, ...patch });
  expect(await createPersonalEvent(owner, draft)).toMatchObject({ check: true });
  expect(api).toHaveBeenCalledTimes(2);
});
it('unknown transport one write only, explicit current actor review does not infer creation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(Error('transport'))
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect(await createPersonalEvent(owner, draft)).toMatchObject({ check: true });
  expect(await checkEventOwner(owner)).toBe(true);
  expect(await checkEventOwner(owner)).toBe(false);
  expect(vi.mocked(api).mock.calls.filter(([path]) => path === '/api/v1/events')).toHaveLength(1);
});
it('native timing validation remains authoritative, ordinary known error is correctable', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(new ApiError(400, undefined, 'That start time has already passed.'));
  expect(await createPersonalEvent(owner, draft)).toEqual({
    error: 'That start time has already passed.',
    fieldErrors: {},
  });
});
