import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { issueLibraryUpload, finishLibraryUpload, readLibraryUpload } from './upload-actions';
import { checkedTicket, checkedUpload } from './upload-receipt';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const OWNER = '00000000-0000-4000-8000-000000000009';
const SELF = { userId: OWNER, isSelf: true };
const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
const ASSET = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const ticket = {
  assetId: ASSET,
  ticketId: OTHER,
  url: 'https://storage.example.test/signed?key=fixture',
  method: 'PUT',
  headers: { 'Content-Type': 'image/png', 'Content-Length': '123', Host: 'storage.example.test' },
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};
beforeEach(() => vi.resetAllMocks());

it('requests one authenticated exact type and length ticket for supported visual media', async () => {
  vi.mocked(api).mockResolvedValueOnce(SELF).mockResolvedValueOnce(ticket);
  await expect(issueLibraryUpload(OWNER, 'image/png', 123)).resolves.toEqual({
    ticket: {
      assetId: ASSET,
      url: ticket.url,
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
    },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', READ);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/media/tickets', {
    method: 'POST',
    body: { contentType: 'image/png', byteSize: 123 },
    expectedStatus: 201,
  });
});
it.each([
  ['image/svg+xml', 123],
  ['audio/mpeg', 123],
  ['image/png', 0],
  ['image/png', 1.5],
  ['video/mp4', Infinity],
])('rejects unsupported or invalid file %s/%s before API', async (type, size) => {
  expect(await issueLibraryUpload(OWNER, type, size)).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { method: 'POST' },
  { url: 'javascript:void(0)' },
  { url: 'https://user:pass@example.test' },
  { headers: { Authorization: 'secret' } },
  { headers: { 'X-Test': 'a\r\nb' } },
  { assetId: 'bad' },
  { expiresAt: '2000-01-01T00:00:00Z' },
])('rejects malformed ticket %j', async (patch) => {
  const bad = { ...ticket, ...patch };
  expect(checkedTicket(bad)).toBeNull();
  vi.mocked(api).mockResolvedValueOnce(SELF).mockResolvedValueOnce(bad);
  expect(await issueLibraryUpload(OWNER, 'image/png', 123)).toHaveProperty('error');
});
it.each(['PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED'])(
  'returns exact %s own status without any attach or publish',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce(SELF)
      .mockResolvedValueOnce({ id: ASSET, status, kind: 'IMAGE' })
      .mockResolvedValueOnce(SELF)
      .mockResolvedValueOnce({ id: ASSET, status, kind: 'IMAGE' });
    expect(await finishLibraryUpload(OWNER, ASSET)).toEqual({ upload: { assetId: ASSET, status } });
    expect(await readLibraryUpload(OWNER, ASSET)).toEqual({ upload: { assetId: ASSET, status } });
    expect(vi.mocked(api).mock.calls).toEqual([
      ['/api/v1/users/me', READ],
      [
        `/api/v1/media/${ASSET}/complete`,
        { method: 'POST', cache: 'no-store', expectedStatus: 200 },
      ],
      ['/api/v1/users/me', READ],
      [`/api/v1/media/${ASSET}`, { method: 'GET', cache: 'no-store', expectedStatus: 200 }],
    ]);
  },
);
it('rejects another asset, nonvisual kind and unknown state or failed completion without retry', async () => {
  expect(checkedUpload({ id: OTHER, kind: 'IMAGE', status: 'READY' }, ASSET)).toBeNull();
  expect(checkedUpload({ id: ASSET, kind: 'AUDIO', status: 'READY' }, ASSET)).toBeNull();
  expect(checkedUpload({ id: ASSET, kind: 'IMAGE', status: 'MADE_UP' }, ASSET)).toBeNull();
  vi.mocked(api).mockResolvedValueOnce(SELF).mockRejectedValueOnce(new Error('network'));
  expect(await finishLibraryUpload(OWNER, ASSET)).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/media/${ASSET}/complete`, {
    method: 'POST',
    cache: 'no-store',
    expectedStatus: 200,
  });
  expect(await readLibraryUpload(OWNER, 'not-id')).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(2);
});

it.each([{ userId: OTHER, isSelf: true }, { userId: OWNER, isSelf: false }, {}])(
  'originating owner must still be current before ticket or any asset request',
  async (self) => {
    vi.mocked(api).mockResolvedValue(self);
    expect(await issueLibraryUpload(OWNER, 'image/png', 123)).toHaveProperty('error');
    expect(await finishLibraryUpload(OWNER, ASSET)).toHaveProperty('error');
    expect(await readLibraryUpload(OWNER, ASSET)).toHaveProperty('error');
    expect(vi.mocked(api).mock.calls).toEqual(
      Array.from({ length: 3 }, () => ['/api/v1/users/me', READ]),
    );
  },
);
it('missing originating actor makes no request', async () => {
  expect(await issueLibraryUpload('invalid', 'image/png', 123)).toHaveProperty('error');
  expect(await finishLibraryUpload('invalid', ASSET)).toHaveProperty('error');
  expect(await readLibraryUpload('invalid', ASSET)).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});
