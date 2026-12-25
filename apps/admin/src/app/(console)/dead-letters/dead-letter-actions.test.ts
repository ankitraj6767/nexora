import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { DeadLetterTarget } from './dead-letter-receipt';
import { discardDeadLetter, replayDeadLetter } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001';
const event = '00000000-0000-4000-8000-000000000002';
const aggregate = '00000000-0000-4000-8000-000000000003';
const actor = '00000000-0000-4000-8000-000000000004';
const other = '00000000-0000-4000-8000-000000000005';
const createdAt = '2026-12-24T00:00:00Z',
  resolvedAt = '2026-12-25T00:00:00Z';
const note = 'Synthetic resolution note, no handler invoked';
const target: DeadLetterTarget = {
  entry: {
    id,
    originalEventId: event,
    eventType: 'Synthetic.Fixture',
    aggregateType: 'Synthetic',
    aggregateId: aggregate,
    consumerName: 'fixture-handler',
    attempts: 5,
    error: 'Synthetic failure',
    createdAt,
  },
  outboxRowExists: true,
  outboxPublished: false,
  outboxAttempts: 5,
  replayable: true,
};
const replayed = {
  ...target.entry,
  resolvedBy: actor,
  resolvedAt,
  resolutionNote: `REPLAYED: ${note}`,
};
const discarded = {
  ...target.entry,
  resolvedBy: actor,
  resolvedAt,
  resolutionNote: `DISCARDED: ${note}`,
};
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const path = `/api/v1/admin/dead-letters/${id}`;
beforeEach(() => vi.resetAllMocks());
function preflight(value: unknown = target) {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(value);
}
it.each([
  [replayDeadLetter, 'replay', replayed, 'Delivery is not yet confirmed'],
  [discardDeadLetter, 'discard', discarded, 'without scheduling a replay'],
] as const)(
  'requires current actor, exact pending target and outcome receipt %s',
  async (action, verb, receipt, success) => {
    preflight({ ...target, payload: { syntheticPrivateData: 'never returned' } });
    vi.mocked(api).mockResolvedValueOnce(receipt);
    const result = await action(target, ` ${note} `);
    expect(result.entry).toEqual(receipt);
    expect(result.success).toContain(success);
    expect(JSON.stringify(result)).not.toContain('syntheticPrivateData');
    expect(vi.mocked(api).mock.calls).toEqual([
      ['/api/v1/users/me', read],
      [path, read],
      [`${path}/${verb}`, { method: 'POST', expectedStatus: 200, body: { note } }],
    ]);
  },
);
it.each([
  { ...target, entry: { ...target.entry, id: other } },
  { ...target, entry: { ...target.entry, originalEventId: other } },
  { ...target, entry: { ...target.entry, eventType: 'Other' } },
  { ...target, entry: { ...target.entry, aggregateId: other } },
  { ...target, entry: { ...target.entry, consumerName: 'other' } },
  { ...target, entry: { ...target.entry, attempts: 6 } },
  { ...target, entry: { ...target.entry, resolvedAt, resolvedBy: other } },
  { ...target, entry: { ...target.entry, resolutionNote: 'Reopened after another replay' } },
  { ...target, outboxPublished: true, replayable: false },
  { ...target, outboxAttempts: 0 },
  null,
])('stale exact entry/outbox state never triggers a replay: %j', async (raw) => {
  preflight(raw);
  const result = await replayDeadLetter(target, note);
  expect(result.check).toBe(true);
  expect(result.error).toContain('No resolution was attempted');
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...replayed, id: other },
  { ...replayed, originalEventId: other },
  { ...replayed, aggregateId: other },
  { ...replayed, resolvedBy: other },
  { ...replayed, resolvedAt: null },
  { ...replayed, resolvedAt: '2026-12-01T00:00:00Z' },
  { ...replayed, resolutionNote: `DISCARDED: ${note}` },
  { ...replayed, resolutionNote: 'REPLAYED: Other note' },
  null,
])('never claims wrong actor/event/outcome/note receipt: %j', async (raw) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(raw);
  const result = await replayDeadLetter(target, note);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('missing or published outbox cannot replay, but an unresolved entry can be discarded', async () => {
  const missing = {
    ...target,
    outboxRowExists: false,
    outboxAttempts: undefined,
    replayable: false,
  };
  expect((await replayDeadLetter(missing, note)).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
  preflight(missing);
  vi.mocked(api).mockResolvedValueOnce(discarded);
  expect((await discardDeadLetter(missing, note)).entry).toEqual(discarded);
});
it('replay with malformed actor or short note never writes', async () => {
  expect((await replayDeadLetter(target, '')).error).toBeTruthy();
  vi.mocked(api).mockResolvedValueOnce({ userId: 'wrong' });
  expect((await replayDeadLetter(target, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it('permission denial and explicit MFA response are preserved', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Refused' } }, 'fixture'),
  );
  expect((await replayDeadLetter(target, note)).error).toContain('admin:dead-letter:resolve');
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'MFA_REQUIRED', message: 'Stronger factor' } }, 'fixture'),
  );
  expect((await discardDeadLetter(target, note)).needsPasskey).toBe(true);
  expect(api).toHaveBeenCalledTimes(6);
});
it.each([404, 408, 409, 503])(
  'ambiguous result %i is not a successful replay or automatic retry',
  async (status) => {
    preflight();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(status, { error: { code: 'TEST', message: 'Synthetic failure' } }, 'fixture'),
    );
    expect((await replayDeadLetter(target, note)).check).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('transport ambiguity never retries', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(Error('transport'));
  expect((await discardDeadLetter(target, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});
