import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { saveAltText, deleteMedia, readMediaMutation } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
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
  vi.mocked(api).mockResolvedValue(media);
  expect(await saveAltText({}, form('  Fixture description  '))).toEqual({
    saved: 'Fixture description',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/media/${asset}/alt-text`, {
    method: 'PATCH',
    body: { altText: 'Fixture description' },
    expectedStatus: 200,
  });
});
it('clears exact alt description using an empty value and exact owner receipt', async () => {
  vi.mocked(api).mockResolvedValue({ ...media, altText: null });
  expect(await saveAltText({}, form('  '))).toEqual({ saved: '' });
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { ...media, id: other },
  { ...media, altText: 'Different' },
  { ...media, kind: 'AUDIO' },
  { ...media, status: 'UNKNOWN' },
  null,
])('does not claim failed receipt %j', async (raw) => {
  vi.mocked(api).mockResolvedValue(raw);
  expect((await saveAltText({}, form())).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it('requires exact 204 and performs no revalidation or retry', async () => {
  vi.mocked(api).mockResolvedValue(undefined);
  expect(await deleteMedia({}, form())).toEqual({ done: 'Deleted' });
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/media/${asset}`, {
    method: 'DELETE',
    expectedStatus: 204,
  });
});
it('uncertain delete is not claimed deleted, a separate unavailable read is not proof', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(new ApiError(502, undefined, 'test'))
    .mockRejectedValueOnce(new ApiError(404, undefined, 'test'));
  expect((await deleteMedia({}, form())).check).toBe(true);
  expect(await readMediaMutation(asset)).toEqual({ unavailable: true });
  expect(vi.mocked(api).mock.calls).toEqual([
    [`/api/v1/media/${asset}`, { method: 'DELETE', expectedStatus: 204 }],
    [`/api/v1/media/${asset}`, { method: 'GET', expectedStatus: 200, cache: 'no-store' }],
  ]);
});
it('uses only exact owner media status read; malformed or wrong ID cannot confirm', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ ...media, id: other })
    .mockResolvedValueOnce(media);
  expect(await readMediaMutation(asset)).toHaveProperty('error');
  expect(await readMediaMutation(asset)).toEqual({ current: 'Fixture description' });
});
it('rejects invalid ID or oversized draft before mutation', async () => {
  expect(await saveAltText({}, form('x'.repeat(1001)))).toHaveProperty('error');
  expect(await deleteMedia({}, form('', 'bad-id'))).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});
