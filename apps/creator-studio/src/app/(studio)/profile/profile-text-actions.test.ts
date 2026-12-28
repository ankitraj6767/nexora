import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { updateProfile, readProfileText } from './actions';
import { profileText } from './profile-text-receipt';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const userId = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const full = {
  userId,
  isSelf: true,
  displayName: 'Name',
  bio: 'Original',
  websiteUrl: 'https://example.test/first',
  links: [
    { url: 'https://example.test/first', label: 'First' },
    { url: 'https://example.test/second', label: 'Second' },
  ],
};
const base = profileText(full)!;
beforeEach(() => vi.resetAllMocks());

it('sends only dirty profile text after fresh own read and preserves unrelated link fields', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(full)
    .mockResolvedValueOnce({ ...full, bio: 'New bio', locationText: 'Changed elsewhere' });
  const result = await updateProfile(base, { ...base.values, bio: ' New bio ' });
  expect(result.saved?.values.bio).toBe('New bio');
  expect(result.saved?.values.locationText).toBe('Changed elsewhere');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', { method: 'GET', cache: 'no-store', expectedStatus: 200 }],
    [
      '/api/v1/users/me/profile',
      { method: 'PATCH', body: { bio: 'New bio' }, expectedStatus: 200 },
    ],
  ]);
});
it('verifies clearing first website promotes exact next link and preserves label', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(full)
    .mockResolvedValueOnce({ ...full, websiteUrl: full.links[1]?.url, links: full.links.slice(1) });
  const result = await updateProfile(base, { ...base.values, websiteUrl: '' });
  expect(result.saved?.values.websiteUrl).toBe(full.links[1]?.url);
  expect(result.saved?.links).toEqual(full.links.slice(1));
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/users/me/profile', {
    method: 'PATCH',
    body: { websiteUrl: '' },
    expectedStatus: 200,
  });
});
it('requires exact own account, detects stale changed field and refuses write', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ ...full, userId: other })
    .mockResolvedValueOnce({ ...full, bio: 'Other tab' });
  expect((await updateProfile(base, { ...base.values, bio: 'Draft' })).check).toBe(true);
  expect((await updateProfile(base, { ...base.values, bio: 'Draft' })).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...full, bio: 'Wrong' },
  { ...full, userId: other, bio: 'New' },
  { ...full, isSelf: false, bio: 'New' },
  null,
])('rejects inaccurate write receipt %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(full).mockResolvedValueOnce(raw);
  expect((await updateProfile(base, { ...base.values, bio: 'New' })).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('ambiguous write performs no retry; exact current self-read is independent', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(full)
    .mockRejectedValueOnce(Error('transport'))
    .mockResolvedValueOnce({ ...full, bio: 'New' });
  expect((await updateProfile(base, { ...base.values, bio: 'New' })).check).toBe(true);
  expect((await readProfileText(userId)).saved?.values.bio).toBe('New');
  expect(
    vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'PATCH'),
  ).toHaveLength(1);
});
it('blank name or malformed baseline cannot touch profile', async () => {
  expect(await updateProfile(base, { ...base.values, displayName: ' ' })).toHaveProperty(
    'fieldErrors',
  );
  expect(
    await updateProfile({ ...base, userId: 'bad' }, { ...base.values, bio: 'new' }),
  ).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});

it('readback returns no other current profile even when it is a valid self receipt; invalid origin no request', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ ...full, userId: other })
    .mockResolvedValueOnce({ ...full, isSelf: false });
  expect(await readProfileText(userId)).not.toHaveProperty('saved');
  expect(await readProfileText(userId)).not.toHaveProperty('saved');
  expect(await readProfileText('invalid')).not.toHaveProperty('saved');
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    method: 'GET',
    cache: 'no-store',
    expectedStatus: 200,
  });
});
