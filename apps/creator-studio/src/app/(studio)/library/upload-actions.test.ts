import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { issueLibraryUpload, finishLibraryUpload, readLibraryUpload } from './upload-actions';
import { checkedTicket, checkedUpload } from './upload-receipt';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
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
  vi.mocked(api).mockResolvedValue(ticket);
  await expect(issueLibraryUpload('image/png', 123)).resolves.toEqual({
    ticket: {
      assetId: ASSET,
      url: ticket.url,
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
    },
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/media/tickets', {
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
  expect(await issueLibraryUpload(type, size)).toHaveProperty('error');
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
  vi.mocked(api).mockResolvedValue(bad);
  expect(await issueLibraryUpload('image/png', 123)).toHaveProperty('error');
});
it.each(['PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED'])(
  'returns exact %s own status without any attach or publish',
  async (status) => {
    vi.mocked(api).mockResolvedValue({ id: ASSET, status, kind: 'IMAGE' });
    expect(await finishLibraryUpload(ASSET)).toEqual({ upload: { assetId: ASSET, status } });
    expect(await readLibraryUpload(ASSET)).toEqual({ upload: { assetId: ASSET, status } });
    expect(vi.mocked(api).mock.calls).toEqual([
      [
        `/api/v1/media/${ASSET}/complete`,
        { method: 'POST', cache: 'no-store', expectedStatus: 200 },
      ],
      [`/api/v1/media/${ASSET}`, { method: 'GET', cache: 'no-store', expectedStatus: 200 }],
    ]);
  },
);
it('rejects another asset, nonvisual kind and unknown state or failed completion without retry', async () => {
  expect(checkedUpload({ id: OTHER, kind: 'IMAGE', status: 'READY' }, ASSET)).toBeNull();
  expect(checkedUpload({ id: ASSET, kind: 'AUDIO', status: 'READY' }, ASSET)).toBeNull();
  expect(checkedUpload({ id: ASSET, kind: 'IMAGE', status: 'MADE_UP' }, ASSET)).toBeNull();
  vi.mocked(api).mockRejectedValue(new Error('network'));
  expect(await finishLibraryUpload(ASSET)).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(1);
  expect(await readLibraryUpload('not-id')).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(1);
});
