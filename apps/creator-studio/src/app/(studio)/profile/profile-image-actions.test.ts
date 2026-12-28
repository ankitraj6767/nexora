import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import {
  requestImageTicket,
  completeProfileImage,
  readProfileImageAsset,
  attachProfileImage,
  removeProfileImage,
  readProfileImage,
} from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const userId = '00000000-0000-4000-8000-000000000001';
const old = '00000000-0000-4000-8000-000000000002';
const fresh = '00000000-0000-4000-8000-000000000003';
const cover = '00000000-0000-4000-8000-000000000004';
const url = 'https://storage.example.test/photo';
const ready = {
  id: fresh,
  kind: 'IMAGE',
  status: 'READY',
  renditions: [{ variant: 'MEDIUM', url }],
};
const original = {
  userId,
  isSelf: true,
  avatarMediaId: old,
  avatar: { id: old, kind: 'IMAGE', status: 'READY' },
  coverMediaId: cover,
  cover: { id: cover, kind: 'IMAGE', status: 'READY' },
};
const replaced = { ...original, avatarMediaId: fresh, avatar: ready };
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
beforeEach(() => vi.resetAllMocks());

it('validates exact upload ticket and direct image types; rejects non-image types', async () => {
  const ticket = {
    assetId: fresh,
    ticketId: old,
    url: 'https://storage.example.test/signed',
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  vi.mocked(api).mockResolvedValueOnce(original).mockResolvedValueOnce(ticket);
  expect(await requestImageTicket(userId, 'image/png', 123)).toEqual({
    ticket: { assetId: fresh, url: ticket.url, method: 'PUT', headers: ticket.headers },
  });
  expect(await requestImageTicket(userId, 'video/mp4', 123)).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/media/tickets', {
    method: 'POST',
    body: { contentType: 'image/png', byteSize: 123 },
    expectedStatus: 201,
  });
});
it('complete upload and read status return exact image ID, no profile patch', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({ ...ready, status: 'UPLOADED' })
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(ready);
  expect(await completeProfileImage(userId, fresh)).toEqual({
    asset: { assetId: fresh, status: 'UPLOADED' },
  });
  expect(await readProfileImageAsset(userId, fresh)).toEqual({
    asset: { assetId: fresh, status: 'READY' },
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [`/api/v1/media/${fresh}/complete`, { method: 'POST', cache: 'no-store', expectedStatus: 200 }],
    ['/api/v1/users/me', read],
    [`/api/v1/media/${fresh}`, read],
  ]);
});
it.each(['PENDING', 'UPLOADED', 'PROCESSING', 'FAILED', 'REJECTED'])(
  'does not replace old profile image while new state is %s',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce({ ...ready, status });
    expect((await attachProfileImage(userId, 'avatar', fresh, old)).error).toContain(
      'existing image has not been changed',
    );
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('only attaches when exact own slot unchanged and new image is READY', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce(replaced);
  expect(await attachProfileImage(userId, 'avatar', fresh, old)).toEqual({
    image: { userId, assetId: fresh, status: 'READY', kind: 'IMAGE', url },
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [`/api/v1/media/${fresh}`, read],
    [
      '/api/v1/users/me/profile',
      { method: 'PATCH', body: { avatarMediaId: fresh }, expectedStatus: 200 },
    ],
  ]);
});
it('refuses stale slot, wrong owner image or wrong kind before changing profile', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({
      ...original,
      avatarMediaId: cover,
      avatar: { id: cover, kind: 'IMAGE', status: 'READY' },
    })
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({ ...ready, id: old })
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({ ...ready, kind: 'VIDEO' });
  expect((await attachProfileImage(userId, 'avatar', fresh, old)).check).toBe(true);
  expect(await attachProfileImage(userId, 'avatar', fresh, old)).toHaveProperty('error');
  expect(await attachProfileImage(userId, 'avatar', fresh, old)).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(5);
  expect(vi.mocked(api).mock.calls.some(([, opts]) => opts?.method === 'PATCH')).toBe(false);
});
it.each([
  original,
  { ...replaced, isSelf: false },
  { ...replaced, avatar: { ...ready, status: 'PROCESSING' } },
  null,
])('does not confirm mismatched attachment receipt %j', async (raw) => {
  vi.mocked(api)
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce(raw);
  const result = await attachProfileImage(userId, 'avatar', fresh, old);
  expect(result.check).toBe(true);
  expect(result.image).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('exact cover removal only; ambiguous receipt cannot claim removed, readback is separate', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(original)
    .mockRejectedValueOnce(Error('transport'))
    .mockResolvedValueOnce({ ...original, coverMediaId: null, cover: null });
  expect((await removeProfileImage(userId, 'cover', cover)).check).toBe(true);
  expect(await readProfileImage(userId, 'cover')).toEqual({
    image: { userId, assetId: null, status: null },
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/users/me/profile', {
    method: 'PATCH',
    body: { clearCover: true },
    expectedStatus: 200,
  });
  expect(vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method === 'PATCH')).toHaveLength(1);
});

it.each([{ ...original, userId: cover }, { ...original, isSelf: false }, {}])(
  'original account must still be current before any image ticket, completion, status, slot read or patch',
  async (current) => {
    vi.mocked(api).mockResolvedValue(current);
    expect(await requestImageTicket(userId, 'image/png', 123)).toHaveProperty('error');
    expect(await completeProfileImage(userId, fresh)).toHaveProperty('error');
    expect(await readProfileImageAsset(userId, fresh)).toHaveProperty('error');
    expect(await readProfileImage(userId, 'avatar')).toHaveProperty('error');
    expect(await attachProfileImage(userId, 'avatar', fresh, old)).toHaveProperty('error');
    expect(await removeProfileImage(userId, 'cover', cover)).toHaveProperty('error');
    expect(vi.mocked(api).mock.calls).toEqual(
      Array.from({ length: 6 }, () => ['/api/v1/users/me', read]),
    );
  },
);
it('unknown originating identity makes no native read or write', async () => {
  expect(await requestImageTicket('invalid', 'image/png', 123)).toHaveProperty('error');
  expect(await completeProfileImage('invalid', fresh)).toHaveProperty('error');
  expect(await readProfileImageAsset('invalid', fresh)).toHaveProperty('error');
  expect(await readProfileImage('invalid', 'avatar')).toHaveProperty('error');
  expect(await attachProfileImage('invalid', 'avatar', fresh, old)).toHaveProperty('error');
  expect(await removeProfileImage('invalid', 'cover', cover)).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});
