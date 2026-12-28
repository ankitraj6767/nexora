import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { saveAltText, deleteMedia, readMediaMutation } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const ownerId = '00000000-0000-4000-8000-000000000009';
const self = { userId: ownerId, isSelf: true };
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
const asset = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const media = { id: asset, kind: 'IMAGE', status: 'READY', altText: 'Fixture description' };
function form(text = 'Fixture description', id = asset) {
  const value = new FormData();
  value.set('assetId', id);
  value.set('altText', text);
  return value;
}
beforeEach(() => vi.resetAllMocks());

it('saves exact verified asset and normalized alt text only', async () => {
  vi.mocked(api).mockResolvedValueOnce(self).mockResolvedValueOnce(media);
  expect(await saveAltText(ownerId, {}, form('  Fixture description  '))).toEqual({
    saved: 'Fixture description',
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/media/${asset}/alt-text`, {
    method: 'PATCH',
    body: { altText: 'Fixture description' },
    expectedStatus: 200,
  });
});
it('clears exact alt description using an empty value and exact owner receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(self)
    .mockResolvedValueOnce({ ...media, altText: null });
  expect(await saveAltText(ownerId, {}, form('  '))).toEqual({ saved: '' });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...media, id: other },
  { ...media, altText: 'Different' },
  { ...media, kind: 'AUDIO' },
  { ...media, status: 'UNKNOWN' },
  null,
])('does not claim failed receipt %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(self).mockResolvedValueOnce(raw);
  expect((await saveAltText(ownerId, {}, form())).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('requires exact 204 and performs no revalidation or retry', async () => {
  vi.mocked(api).mockResolvedValueOnce(self).mockResolvedValueOnce(undefined);
  expect(await deleteMedia(ownerId, {}, form())).toEqual({ done: 'Deleted' });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/media/${asset}`, {
    method: 'DELETE',
    expectedStatus: 204,
  });
});
it('uncertain delete is not claimed deleted, a separate unavailable read is not proof', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(self)
    .mockRejectedValueOnce(new ApiError(502, undefined, 'test'))
    .mockResolvedValueOnce(self)
    .mockRejectedValueOnce(new ApiError(404, undefined, 'test'));
  expect((await deleteMedia(ownerId, {}, form())).check).toBe(true);
  expect(await readMediaMutation(ownerId, asset)).toEqual({ unavailable: true });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [`/api/v1/media/${asset}`, { method: 'DELETE', expectedStatus: 204 }],
    ['/api/v1/users/me', read],
    [`/api/v1/media/${asset}`, { method: 'GET', expectedStatus: 200, cache: 'no-store' }],
  ]);
});
it('uses only exact owner media status read; malformed or wrong ID cannot confirm', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(self)
    .mockResolvedValueOnce({ ...media, id: other })
    .mockResolvedValueOnce(self)
    .mockResolvedValueOnce(media);
  expect(await readMediaMutation(ownerId, asset)).toHaveProperty('error');
  expect(await readMediaMutation(ownerId, asset)).toEqual({ current: 'Fixture description' });
});
it('rejects invalid ID or oversized draft before mutation', async () => {
  expect(await saveAltText(ownerId, {}, form('x'.repeat(1001)))).toHaveProperty('error');
  expect(await deleteMedia(ownerId, {}, form('', 'bad-id'))).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});

it.each([{ userId: other, isSelf: true }, { userId: ownerId, isSelf: false }, {}])(
  'origin account must be current before existing alt/delete/status native action',
  async (current) => {
    vi.mocked(api).mockResolvedValue(current);
    expect(await saveAltText(ownerId, {}, form())).toHaveProperty('error');
    expect(await deleteMedia(ownerId, {}, form())).toHaveProperty('error');
    expect(await readMediaMutation(ownerId, asset)).toHaveProperty('error');
    expect(vi.mocked(api).mock.calls).toEqual(
      Array.from({ length: 3 }, () => ['/api/v1/users/me', read]),
    );
  },
);
it('invalid originating owner has no native read or write', async () => {
  expect(await saveAltText('invalid', {}, form())).toHaveProperty('error');
  expect(await deleteMedia('invalid', {}, form())).toHaveProperty('error');
  expect(await readMediaMutation('invalid', asset)).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});
