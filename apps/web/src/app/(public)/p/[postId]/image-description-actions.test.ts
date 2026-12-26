import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { savePublishedImageDescription } from './image-description-actions';
import { confirmedImageDescription, postImageAttachment } from '@/lib/post-image-description';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const postId = '11111111-1111-4111-8111-111111111111';
const viewerId = '22222222-2222-4222-8222-222222222222';
const assetId = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';
const pageId = '55555555-5555-4555-8555-555555555555';
const image = { id: assetId, kind: 'IMAGE', status: 'READY', altText: 'Original' };
const scope = { postId, viewerId, assetId, base: 'Original' };
const post = { id: postId, isOwn: true, authorId: viewerId, state: 'PUBLISHED', media: [image] };
const current = { userId: viewerId };
const unknown = { ok: false };

beforeEach(() => vi.resetAllMocks());

it('requires fresh owner, exact attached own ready image and exact server receipt without replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(post)
    .mockResolvedValueOnce(image)
    .mockResolvedValueOnce({ ...image, altText: 'New' });
  expect(await savePublishedImageDescription(scope, ' New ')).toEqual({
    ok: true,
    description: 'New',
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${postId}`, {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/media/${assetId}`, {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(4, `/api/v1/media/${assetId}/alt-text`, {
    method: 'PATCH',
    body: { altText: 'New' },
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
});

it('accepts explicit clearing without inventing an alternative description', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(post)
    .mockResolvedValueOnce(image)
    .mockResolvedValueOnce({ ...image, altText: undefined });
  expect(await savePublishedImageDescription(scope, '   ')).toEqual({ ok: true, description: '' });
  expect(api).toHaveBeenNthCalledWith(
    4,
    `/api/v1/media/${assetId}/alt-text`,
    expect.objectContaining({ body: { altText: '' } }),
  );
});

it('requires the exact page author and exact own uploaded asset without personal author disclosure', async () => {
  const pagePost = { ...post, authorId: undefined, authorPage: { pageId } };
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(pagePost)
    .mockResolvedValueOnce(image)
    .mockResolvedValueOnce({ ...image, altText: 'New' });
  expect(await savePublishedImageDescription({ ...scope, authorPageId: pageId }, 'New')).toEqual({
    ok: true,
    description: 'New',
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(pagePost)
    .mockRejectedValueOnce(new Error('not own'));
  expect(await savePublishedImageDescription({ ...scope, authorPageId: pageId }, 'New')).toEqual(
    unknown,
  );
  expect(api).toHaveBeenCalledTimes(3);
});

it.each([
  { ...post, id: otherId },
  { ...post, isOwn: false },
  { ...post, authorId: otherId },
  { ...post, state: 'SCHEDULED' },
  { ...post, communityRemoval: {} },
  { ...post, media: [] },
  { ...post, media: [image, image] },
  { ...post, media: [{ ...image, altText: 'Changed elsewhere' }] },
  { ...post, media: [{ ...image, kind: 'VIDEO' }] },
])('rejects wrong, retired or changed post association %j before mutation', async (bad) => {
  vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(bad);
  expect(await savePublishedImageDescription(scope, 'New')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});

it.each([
  null,
  { ...image, id: otherId },
  { ...image, kind: 'VIDEO' },
  { ...image, status: 'FAILED' },
  { ...image, altText: 'Different' },
  { ...image, altText: 1 },
])('rejects ambiguous or mismatched receipt %j without replay', async (bad) => {
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(post)
    .mockResolvedValueOnce(image)
    .mockResolvedValueOnce(bad);
  expect(await savePublishedImageDescription(scope, 'New')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});

it('retired owner and lost result fail closed; known stale media cannot overwrite', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: otherId });
  expect(await savePublishedImageDescription(scope, 'New')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(post)
    .mockResolvedValueOnce({ ...image, altText: 'Changed elsewhere' });
  expect(await savePublishedImageDescription(scope, 'New')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(post)
    .mockResolvedValueOnce(image)
    .mockRejectedValueOnce(new Error('lost response'));
  expect(await savePublishedImageDescription(scope, 'New')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});

it('rejects malformed input and unchanged text before any network work', async () => {
  expect(await savePublishedImageDescription(scope, ' Original ')).toEqual(unknown);
  expect(await savePublishedImageDescription({ ...scope, assetId: 'bad' }, 'New')).toEqual(unknown);
  expect(await savePublishedImageDescription(scope, 'x'.repeat(1001))).toEqual(unknown);
  expect(api).not.toHaveBeenCalled();
  expect(confirmedImageDescription(image, assetId, 'Original')).toBe(true);
  expect(postImageAttachment([image, image], assetId, 'Original')).toBe(false);
});
