import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { markAllNotificationsRead, markNotificationRead } from './notification-read-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(path);
  }),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const id = '0191bedb-95c0-7000-8000-000000000001';
const focus = `#notification-description-${id}`;
beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(revalidatePath).mockClear();
  vi.mocked(redirect).mockClear();
});

it('writes one recipient-scoped notification before revalidating and returning to the same Security tab', async () => {
  vi.mocked(api).mockImplementation(() => {
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    return Promise.resolve(undefined);
  });
  await expect(markNotificationRead(id, 'security')).rejects.toThrow(
    `/notifications?tab=security${focus}`,
  );
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/notifications/${id}/read`, {
    method: 'POST',
  });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/notifications');
});

it.each([401, 403, 404, 503])(
  'does not claim success, retry or revalidate after API denial %s',
  async (status) => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Fixture refusal.'));
    await expect(markNotificationRead(id, 'requests')).rejects.toThrow(
      `/notifications?tab=requests&readError=1${focus}`,
    );
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it.each(['', 'not-an-id', `${id}/more`, ` ${id}`, null, { id }])(
  'does not send an API request for a non-UUID input %#',
  async (input) => {
    await expect(markNotificationRead(input as string, 'all')).rejects.toThrow(
      '/notifications?readError=1',
    );
    expect(api).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('does not treat an unknown tab as a redirect destination', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  await expect(markNotificationRead(id, 'unknown')).rejects.toThrow(`/notifications${focus}`);
});

it.each([0, 2])(
  'confirms the whole-tray acknowledgement with count %s and keeps the current tab',
  async (marked) => {
    vi.mocked(api).mockResolvedValueOnce({ marked });
    await expect(markAllNotificationsRead('security')).rejects.toThrow(
      '/notifications?tab=security',
    );
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/notifications/read-all', {
      method: 'POST',
    });
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/notifications');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/notifications?tab=security');
  },
);

it.each([null, {}, { marked: '2' }, { marked: -1 }, { marked: 2.5 }])(
  'does not assume success on an unconfirmed acknowledgement %#',
  async (receipt) => {
    vi.mocked(api).mockResolvedValueOnce(receipt);
    await expect(markAllNotificationsRead('requests')).rejects.toThrow(
      '/notifications?tab=requests&readError=all',
    );
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('shows receipt uncertainty after a failed bulk write without retry or an arbitrary redirect', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, undefined, 'Fixture refusal.'));
  await expect(markAllNotificationsRead('https://invalid.example')).rejects.toThrow(
    '/notifications?readError=all',
  );
  expect(api).toHaveBeenCalledTimes(1);
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(redirect).toHaveBeenCalledExactlyOnceWith('/notifications?readError=all');
});

it('preserves the active older page for both confirmed row and bulk acknowledgements', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined).mockResolvedValueOnce({ marked: 1 });
  await expect(markNotificationRead(id, 'security', 'older_token')).rejects.toThrow(
    '/notifications?tab=security&cursor=older_token' + focus,
  );
  await expect(markAllNotificationsRead('security', 'older_token')).rejects.toThrow(
    '/notifications?tab=security&cursor=older_token',
  );
});

it('preserves the older page on failure without accepting query injection as a cursor', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Fixture refusal.'))
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Fixture refusal.'));
  await expect(markNotificationRead(id, 'requests', 'older_token')).rejects.toThrow(
    '/notifications?tab=requests&cursor=older_token&readError=1' + focus,
  );
  await expect(markAllNotificationsRead('requests', 'a&tab=all')).rejects.toThrow(
    '/notifications?tab=requests&readError=all',
  );
});
