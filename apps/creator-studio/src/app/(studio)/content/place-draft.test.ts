import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { createPost } from './actions';
import { checkedPlaceDraft, finalizedPlaceName, matchingPlaceReceipt } from './place-draft';
import { createDraft, checkedDraft, saveDraft, readDraft } from './draft-storage';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  page = '00000000-0000-4000-8000-000000000002',
  post = '00000000-0000-4000-8000-000000000003';
const place = 'Synthetic public plaza';
const profile = { userId: owner, isSelf: true };
const wire = {
  id: post,
  authorId: owner,
  isOwn: true,
  state: 'PUBLISHED',
  audience: 'PRIVATE',
  body: 'Synthetic post',
  location: { name: place, lat: null, lon: null },
};
function form(name?: string, overrides: Record<string, string> = {}) {
  const f = new FormData();
  for (const [key, value] of Object.entries({
    draftOwner: owner,
    publicationIdentity: 'personal',
    publicationIntent: 'now',
    audience: 'PRIVATE',
    body: 'Synthetic post',
    ...overrides,
  }))
    f.set(key, value);
  if (name !== undefined) f.append('postLocationName', name);
  return f;
}
beforeEach(() => vi.resetAllMocks());
it('native Unicode code-point bound and UTF-16 storage backstop; no control characters or automatic location', () => {
  expect(finalizedPlaceName('  ' + place + '  ')).toBe(place);
  expect(finalizedPlaceName('😀'.repeat(160))).toBe('😀'.repeat(160));
  expect(finalizedPlaceName('😀'.repeat(161))).toBeNull();
  expect(finalizedPlaceName('x'.repeat(161))).toBeNull();
  expect(finalizedPlaceName(' ')).toBe('');
  expect(checkedPlaceDraft('place\nname')).toBeNull();
});
it('personal native201 contains exactly typed name and no coordinates/device lookup', async () => {
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(wire);
  expect(await createPost({}, form(' ' + place + ' '))).toEqual({ createdId: post });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
    method: 'POST',
    expectedStatus: 201,
    body: { body: 'Synthetic post', audience: 'PRIVATE', location: { name: place } },
  });
});
it('current page byline and scheduled personal native exact place receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({
      ...wire,
      authorId: null,
      authorPage: { pageId: page },
      audience: 'PUBLIC',
    });
  expect(
    await createPost({}, form(place, { publicationIdentity: 'page', authorPageId: page })),
  ).toEqual({ createdId: post });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
    method: 'POST',
    expectedStatus: 201,
    body: { authorPageId: page, body: 'Synthetic post', location: { name: place } },
  });
  vi.resetAllMocks();
  const scheduledFor = '2040-12-25T12:00:00.000Z';
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...wire, state: 'SCHEDULED', scheduledFor });
  expect(await createPost({}, form(place, { publicationIntent: 'later', scheduledFor }))).toEqual({
    createdId: post,
    scheduledFor,
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
    method: 'POST',
    expectedStatus: 201,
    body: { body: 'Synthetic post', audience: 'PRIVATE', location: { name: place }, scheduledFor },
  });
});
it('invalid, duplicate and location-only draft refused before network', async () => {
  expect((await createPost({}, form('x'.repeat(161)))).error).toBeTruthy();
  const duplicate = form(place);
  duplicate.append('postLocationName', place);
  expect((await createPost({}, duplicate)).error).toBeTruthy();
  expect((await createPost({}, form(place, { body: '' }))).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});
it.each([
  null,
  { name: 'Other place' },
  { name: place, lat: 1, lon: 2 },
  { name: place, lat: null, lon: 0 },
])(
  'missing/mismatched name or any coordinate cannot confirm and never auto replay',
  async (location) => {
    vi.mocked(api)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce({ ...wire, location });
    const state = await createPost({}, form(place));
    expect(state.unconfirmed).toBe(true);
    expect(await createPost(state, form(place))).toEqual(state);
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('omitted/blank name keeps native absence; unexpected returned location not acknowledged', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...wire, location: null });
  expect(await createPost({}, form(' '))).toEqual({ createdId: post });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
    method: 'POST',
    expectedStatus: 201,
    body: { body: 'Synthetic post', audience: 'PRIVATE' },
  });
  expect(matchingPlaceReceipt(wire.location, undefined)).toBe(false);
  expect(matchingPlaceReceipt({ name: place }, place)).toBe(true);
});
it('owner draft preserves minimal raw name only, never coordinates or extra location data', () => {
  const draft = createDraft('', 'PRIVATE', '', false, '', [], false, null, null, ' ' + place);
  expect(draft?.placeName).toBe(' ' + place);
  expect(checkedDraft({ ...draft, rawCoordinates: { lat: 1, lon: 2 } })).toEqual(draft);
  const storage = {
    getItem: vi.fn().mockReturnValue(JSON.stringify(draft)),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  };
  expect(saveDraft(storage, 'synthetic', draft)).toBe(true);
  expect(readDraft(storage, 'synthetic')).toEqual({ status: 'ready', draft });
  expect(storage.removeItem).not.toHaveBeenCalled();
});
