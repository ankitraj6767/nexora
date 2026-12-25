import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { readConversationSettings, setMuted, setNotificationLevel } from '../../messaging-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const chat = '0191bedb-95c0-7000-8000-000000000001';
const viewer = '0191bedb-95c0-7000-8000-000000000002';
const foreign = '0191bedb-95c0-7000-8000-000000000003';
const root = '/api/v1/conversations/' + chat;
const now = '2026-12-25T12:00:00.000Z';
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const unknown = { ok: false, code: 'CONVERSATION_SETTING_UNCONFIRMED' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
afterEach(() => vi.useRealTimers());

it.each([
  ['HOUR', '2026-12-25T13:00:00Z'],
  ['DAY', '2026-12-26T12:00:00Z'],
  ['WEEK', '2027-01-01T12:00:00Z'],
] as const)(
  'finite %s uses an actual current-time request and confirms only the exact server instant',
  async (duration, until) => {
    vi.mocked(api).mockResolvedValueOnce({ id: chat, muted: true, mutedUntil: until });
    expect(await setMuted(chat, duration, viewer)).toEqual({
      ok: true,
      muted: true,
      mutedUntil: until,
    });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me');
    expect(api).toHaveBeenNthCalledWith(2, root + '/mute', {
      method: 'PATCH',
      body: { until: new Date(until).toISOString() },
      ...exact,
    });
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it('explicit null unmute returns actual false/null receipt only', async () => {
  vi.mocked(api).mockResolvedValueOnce({ id: chat, muted: false });
  expect(await setMuted(chat, null, viewer)).toEqual({ ok: true, muted: false, mutedUntil: null });
  expect(api).toHaveBeenNthCalledWith(2, root + '/mute', {
    method: 'PATCH',
    body: { until: null },
    ...exact,
  });
});
it.each([
  { id: foreign, muted: true, mutedUntil: '2026-12-25T13:00:00Z' },
  { id: chat, muted: false, mutedUntil: null },
  { id: chat, muted: true, mutedUntil: '2026-12-25T13:01:00Z' },
  { id: chat, muted: true, mutedUntil: '2026-12-25T13:00:00.000001Z' },
  { id: chat, muted: true, mutedUntil: null },
])('wrong mute receipt cannot confirm or repeat %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await setMuted(chat, 'HOUR', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('exact notification level receipt is owned and matches the requested enum', async () => {
  vi.mocked(api).mockResolvedValueOnce({ id: chat, notificationLevel: 'MENTIONS' });
  expect(await setNotificationLevel(chat, 'MENTIONS', viewer)).toEqual({
    ok: true,
    notificationLevel: 'MENTIONS',
  });
  expect(api).toHaveBeenNthCalledWith(2, root + '/notification-level', {
    method: 'PATCH',
    body: { level: 'MENTIONS' },
    ...exact,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([
  { id: foreign, notificationLevel: 'MENTIONS' },
  { id: chat, notificationLevel: 'NONE' },
  null,
])('mismatched level receipt never pre-confirms %j', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await setNotificationLevel(chat, 'MENTIONS', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('a wrong success status or transport failure leaves the old setting unconfirmed, without replay', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(202, undefined, 'Unconfirmed'));
  expect(await setMuted(chat, 'HOUR', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api)
    .mockReset()
    .mockResolvedValueOnce({ userId: viewer })
    .mockRejectedValueOnce(new Error('Lost'));
  expect(await setNotificationLevel(chat, 'NONE', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('a different current account receives no write and no stale receipt', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: foreign });
  expect(await setMuted(chat, 'DAY', viewer)).toEqual({ ok: false, code: 'DRAFT_SCOPE_CHANGED' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
it('backend-clock expiry reconciles via authorized GET only, never repeats PATCH', async () => {
  vi.mocked(api).mockResolvedValueOnce({ id: chat, muted: false, mutedUntil: null });
  expect(await readConversationSettings(chat, viewer)).toEqual({
    ok: true,
    muted: false,
    mutedUntil: null,
  });
  expect(api).toHaveBeenNthCalledWith(2, root, { expectedStatus: 200, rejectRedirect: true });
  expect(api).toHaveBeenCalledTimes(2);
});
