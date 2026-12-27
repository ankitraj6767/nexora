import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { GET } from './route';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '0191bedb-95c0-7000-8000-000000000001';
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());

it.each([0, 7])(
  'returns exact current own native count %s and private no-store response',
  async (unread) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce({ unread });
    const reply = await GET();
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toBe('private, no-store');
    expect(reply.headers.get('vary')).toBe('Cookie');
    expect(await reply.json()).toEqual({ viewerId: owner, unread });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', scope);
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/notifications/unread-count', scope);
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it.each([undefined, null, {}, { userId: 'not-current-uuid' }])(
  'malformed current viewer never reads count %#',
  async (me) => {
    vi.mocked(api).mockResolvedValueOnce(me);
    const reply = await GET();
    expect(reply.status).toBe(503);
    expect(await reply.text()).toBe('');
    expect(api).toHaveBeenCalledOnce();
  },
);
it.each([null, {}, { unread: '2' }, { unread: 1.5 }, { unread: -1 }])(
  'malformed native count never returns zero/success %#',
  async (count) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(count);
    const reply = await GET();
    expect(reply.status).toBe(503);
    expect(await reply.text()).toBe('');
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it.each([401, 403, 404, 503])(
  'denied/unavailable current count remains empty non-success %s',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: owner })
      .mockRejectedValueOnce(new ApiError(status, undefined, 'private fixture'));
    const reply = await GET();
    expect(reply.status).toBe([401, 403].includes(status) ? status : 503);
    expect(await reply.text()).toBe('');
    expect(api).toHaveBeenCalledTimes(2);
  },
);
