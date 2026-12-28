import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedProfile, readProfile } from './profile-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001';
const avatarId = '00000000-0000-4000-8000-000000000002';
const coverId = '00000000-0000-4000-8000-000000000003';
const now = Date.parse('2026-12-26T00:00:00Z');
const rendition = {
  variant: 'MEDIUM',
  url: 'https://synthetic.example/photo?signature=fixture',
  expiresAt: '2026-12-26T00:05:00Z',
};
const me = {
  userId: actor,
  isSelf: true,
  displayName: 'Synthetic creator',
  handle: 'fixture',
  verified: false,
  joinedAt: '2026-12-25T00:00:00Z',
  canSchedulePosts: true,
  links: [],
  avatarMediaId: avatarId,
  avatar: { id: avatarId, kind: 'IMAGE', status: 'READY', renditions: [rendition] },
  coverMediaId: null,
  cover: null,
};
beforeEach(() => vi.resetAllMocks());
it('exact native owner self profile with current image and actual scheduling permission', () => {
  expect(checkedProfile(me, now)).toMatchObject({
    ownerId: actor,
    summary: { displayName: me.displayName, verified: false, canSchedule: true },
    text: { userId: actor },
    avatar: { assetId: avatarId, url: rendition.url, processing: false },
    cover: { assetId: null, processing: false },
  });
});
it('permission true/false/missing stays actual, never inferred account type', () => {
  expect(checkedProfile({ ...me, canSchedulePosts: false }, now)?.summary?.canSchedule).toBe(false);
  expect(checkedProfile({ ...me, canSchedulePosts: null }, now)?.summary?.canSchedule).toBeNull();
  expect(checkedProfile({ ...me, canSchedulePosts: 'true' }, now)?.summary).toBeNull();
});
it('nonself or invalid ID never renders profile images or text', () => {
  expect(checkedProfile({ ...me, isSelf: false }, now)).toBeNull();
  expect(checkedProfile({ ...me, userId: 'bad' }, now)).toBeNull();
});
it('wrong slot ID or unexpected media without slot ID fails only that slot', () => {
  const result = checkedProfile(
    { ...me, avatar: { ...me.avatar, id: coverId }, cover: { ...me.avatar, id: coverId } },
    now,
  );
  expect(result).toMatchObject({ avatar: null, cover: null, text: { userId: actor } });
});
it('legitimate existing ID but no rendered media retains current image controls and truthful unavailable preview', () => {
  expect(checkedProfile({ ...me, avatar: null }, now)?.avatar).toEqual({
    assetId: avatarId,
    processing: false,
    note: 'The current image preview is unavailable.',
  });
  expect(
    checkedProfile({ ...me, avatar: { ...me.avatar, status: 'FAILED', renditions: [] } }, now)
      ?.avatar,
  ).toEqual({ assetId: avatarId, processing: false, note: 'This image could not be processed.' });
  expect(
    checkedProfile({ ...me, avatar: { ...me.avatar, status: 'PROCESSING', renditions: [] } }, now)
      ?.avatar,
  ).toEqual({ assetId: avatarId, processing: true });
});
it.each([
  { ...rendition, expiresAt: '2026-12-25T23:59:59Z' },
  { ...rendition, expiresAt: null },
  { ...rendition, url: 'javascript:synthetic' },
  { ...rendition, url: 'https://user@synthetic.example/photo' },
  { ...rendition, url: 'https://synthetic.example/photo#fragment' },
  { ...rendition, url: 'https://synthetic.example/photo"quoted' },
])('unsafe/expired current rendition not shown, exact asset identity preserved %j', (preview) => {
  expect(
    checkedProfile({ ...me, avatar: { ...me.avatar, renditions: [preview] } }, now)?.avatar,
  ).toEqual({
    assetId: avatarId,
    processing: false,
    note: 'The current image preview is unavailable.',
  });
});
it('malformed summary does not erase valid independent text/image state; malformed text does not erase summary', () => {
  expect(checkedProfile({ ...me, verified: 'true' }, now)).toMatchObject({
    summary: null,
    text: { userId: actor },
    avatar: { assetId: avatarId },
  });
  expect(checkedProfile({ ...me, links: null }, now)).toMatchObject({
    summary: { canSchedule: true },
    text: null,
    avatar: { assetId: avatarId },
  });
});
it('native exact current profile request, denied and malformed unavailable distinct', async () => {
  vi.mocked(api).mockResolvedValueOnce(me);
  expect((await readProfile()).status).toBe('ready');
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
  );
  expect(await readProfile()).toEqual({ status: 'denied' });
  vi.mocked(api).mockResolvedValueOnce({ ...me, isSelf: false });
  expect(await readProfile()).toEqual({ status: 'unavailable' });
});
