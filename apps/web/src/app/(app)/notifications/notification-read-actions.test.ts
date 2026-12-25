import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { markAllNotificationsRead, markNotificationRead } from './notification-read-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '0191bedb-95c0-7000-8000-000000000001';
const viewer = '0191bedb-95c0-7000-8000-000000000009';
const other = '0191bedb-95c0-7000-8000-000000000008';
const focus = `#notification-description-${id}`;
const scope = { expectedStatus: 200, rejectRedirect: true };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
});
it('confirms exact own 204 then returns same tab and focus anchor without Flight redirect', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await markNotificationRead(id, 'security', undefined, viewer)).toEqual({
    acknowledged: true,
    href: '/notifications?tab=security' + focus,
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', scope);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/notifications/${id}/read`, {
    method: 'POST',
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([401, 403, 404, 503, 202])(
  'does not claim success or replay after API denial or wrong status %s',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Fixture refusal'));
    expect(await markNotificationRead(id, 'requests', undefined, viewer)).toEqual({
      acknowledged: false,
      href: '/notifications?tab=requests&readError=1' + focus,
    });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it.each(['', 'not-an-id', `${id}/more`, ` ${id}`, null, { id }])(
  'invalid id never writes or creates unsafe hash %#',
  async (input) => {
    expect(await markNotificationRead(input as string, 'all', undefined, viewer)).toEqual({
      acknowledged: false,
      href: '/notifications?readError=1',
    });
    expect(api).not.toHaveBeenCalled();
  },
);
it('unknown tab cannot become navigation destination', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await markNotificationRead(id, 'https://invalid.example', undefined, viewer)).toEqual({
    acknowledged: true,
    href: '/notifications' + focus,
  });
});
it.each([0, 2])('confirms whole tray exact 200 count %s and keeps tab', async (marked) => {
  vi.mocked(api).mockResolvedValueOnce({ marked });
  expect(await markAllNotificationsRead('security', undefined, viewer)).toEqual({
    acknowledged: true,
    href: '/notifications?tab=security',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/notifications/read-all', {
    method: 'POST',
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([null, {}, { marked: '2' }, { marked: -1 }, { marked: 2.5 }])(
  'malformed bulk receipt unconfirmed, not success %#',
  async (receipt) => {
    vi.mocked(api).mockResolvedValueOnce(receipt);
    expect(await markAllNotificationsRead('requests', undefined, viewer)).toEqual({
      acknowledged: false,
      href: '/notifications?tab=requests&readError=all',
    });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('transport loss retains exact older-page read position without replay', async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error('lost'));
  expect(await markNotificationRead(id, 'requests', 'older_token', viewer)).toEqual({
    acknowledged: false,
    href: '/notifications?tab=requests&cursor=older_token&readError=1' + focus,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('preserves older-page exact cursor for confirmed row and bulk receipts', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ marked: 1 });
  expect(await markNotificationRead(id, 'security', 'older_token', viewer)).toEqual({
    acknowledged: true,
    href: '/notifications?tab=security&cursor=older_token' + focus,
  });
  expect(await markAllNotificationsRead('security', 'older_token', viewer)).toEqual({
    acknowledged: true,
    href: '/notifications?tab=security&cursor=older_token',
  });
});
it('changed current viewer cannot mark another account or an entire new tray', async () => {
  vi.mocked(api)
    .mockReset()
    .mockResolvedValueOnce({ userId: other })
    .mockResolvedValueOnce({ userId: other });
  expect(await markNotificationRead(id, 'security', 'older_token', viewer)).toEqual({
    acknowledged: false,
    href: '/notifications?tab=security&cursor=older_token&readError=1' + focus,
  });
  expect(await markAllNotificationsRead('requests', 'a&tab=all', viewer)).toEqual({
    acknowledged: false,
    href: '/notifications?tab=requests&readError=all',
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', scope);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/users/me', scope);
  expect(api).toHaveBeenCalledTimes(2);
});
