import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { editPublishedCaption, readPublishedCaption } from './published-caption-actions';
import {
  editLimits,
  normalizedCaption,
  publishedCaption,
  samePublishedSnapshot,
} from './published-caption-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const postId = '00000000-0000-4000-8000-000000000003',
  authorId = '00000000-0000-4000-8000-000000000001',
  assetId = '00000000-0000-4000-8000-000000000002';
const createdAt = new Date(Date.now() - 1000).toISOString(),
  editedAt = new Date().toISOString();
const config = { postBodyMaxChars: 300, postEditWindowSeconds: 3600 };
const limits = editLimits(config);
if (!limits) throw Error('fixture limits');
const native = {
  id: postId,
  authorId,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  kind: 'IMAGE',
  body: 'Synthetic original',
  audience: 'PRIVATE',
  media: [{ id: assetId }],
  createdAt,
};
const base = publishedCaption(native, postId, authorId, limits);
if (!base) throw Error('fixture snapshot');
const edited = { ...native, body: 'Synthetic edited', editedAt };
beforeEach(() => vi.resetAllMocks());
function preflight(raw: unknown = native, cfg = config, actor = authorId) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor, isSelf: true })
    .mockResolvedValueOnce(cfg)
    .mockResolvedValueOnce(raw);
}
it('native published editor snapshot requires exact personal own author and current window', () => {
  expect(base.editable).toBe(true);
  expect(
    publishedCaption({ ...native, authorPage: { pageId: assetId } }, postId, authorId, limits),
  ).toBeNull();
  expect(
    publishedCaption({ ...native, communityId: assetId }, postId, authorId, limits),
  ).toBeNull();
  expect(publishedCaption({ ...native, state: 'SCHEDULED' }, postId, authorId, limits)).toBeNull();
  expect(
    publishedCaption({ ...native, archivedAt: createdAt }, postId, authorId, limits),
  ).toBeNull();
  expect(
    publishedCaption(
      { ...native, media: [{ id: assetId }, { id: assetId }] },
      postId,
      authorId,
      limits,
    ),
  ).toBeNull();
  expect(
    publishedCaption(native, postId, authorId, { ...limits, windowSeconds: 0 })?.editable,
  ).toBe(false);
  expect(editLimits({ postBodyMaxChars: 300 })).toBeNull();
  expect(normalizedCaption('a'.repeat(301), 300)).toBeNull();
});
it('sends exactly sparse caption and independently reads exact native receipt with audience/media unchanged', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(edited).mockResolvedValueOnce(edited);
  const result = await editPublishedCaption(base, ' Synthetic edited ');
  expect(result.snapshot?.body).toBe('Synthetic edited');
  expect(result.snapshot?.mediaIds).toEqual([assetId]);
  expect(result.snapshot?.audience).toBe('PRIVATE');
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/posts/' + postId, {
    method: 'PATCH',
    body: { body: 'Synthetic edited' },
    expectedStatus: 200,
  });
  expect(api).toHaveBeenNthCalledWith(5, '/api/v1/posts/' + postId, {
    method: 'GET',
    cache: 'no-store',
    expectedStatus: 200,
  });
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([
  { ...native, body: 'Other device text' },
  { ...native, audience: 'PUBLIC' },
  { ...native, media: [] },
  { ...native, editedAt },
])('stale current context prevents mutation %j', (raw) => {
  return (async () => {
    preflight(raw);
    expect((await editPublishedCaption(base, 'Synthetic edited')).check).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  })();
});
it('native closed edit window prevents mutation and permits read-only review', async () => {
  preflight(native, { ...config, postEditWindowSeconds: 0 });
  expect((await editPublishedCaption(base, 'Synthetic edited')).error).toContain(
    'window has closed',
  );
  expect(api).toHaveBeenCalledTimes(3);
  preflight(native, { ...config, postEditWindowSeconds: 0 });
  expect((await readPublishedCaption(postId)).snapshot?.editable).toBe(false);
});
it('wrong current actor or returned media/audience does not claim success or replay', async () => {
  preflight(native, config, assetId);
  expect((await editPublishedCaption(base, 'Synthetic edited')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  preflight();
  vi.mocked(api).mockResolvedValueOnce({ ...edited, audience: 'PUBLIC' });
  expect((await editPublishedCaption(base, 'Synthetic edited')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(4);
});
it('ambiguous post-write readback retains unknown, no second mutation', async () => {
  preflight();
  vi.mocked(api)
    .mockResolvedValueOnce(edited)
    .mockResolvedValueOnce({ ...edited, body: 'Different current text' });
  expect((await editPublishedCaption(base, 'Synthetic edited')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(5);
  expect(vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method === 'PATCH')).toHaveLength(1);
});
it('definite native refusal stays readable; transport ambiguous remains review-only', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(422, undefined, 'Synthetic refusal'));
  expect((await editPublishedCaption(base, 'Synthetic edited')).error).toBe('Synthetic refusal');
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  preflight();
  vi.mocked(api).mockRejectedValueOnce(Error('Synthetic transport'));
  expect((await editPublishedCaption(base, 'Synthetic edited')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(4);
});
it('no-op exact current caption does not write', async () => {
  preflight();
  const result = await editPublishedCaption(base, base.body);
  expect(result.snapshot && samePublishedSnapshot(result.snapshot, base)).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});

it('native published caption receipt compares exact durable microsecond rounding without losing selection', async () => {
  preflight();
  const t = new Date().toISOString().slice(0, 19);
  const written = { ...edited, editedAt: t + '.552001786Z' };
  const durable = { ...edited, editedAt: t + '.552002Z' };
  vi.mocked(api).mockResolvedValueOnce(written).mockResolvedValueOnce(durable);
  const result = await editPublishedCaption(base, 'Synthetic edited');
  expect(result.snapshot?.editedAt).toBe(durable.editedAt);
  expect(result.snapshot?.body).toBe(durable.body);
  expect(api).toHaveBeenCalledTimes(5);
});
it('wrong neighboring edit instant remains unknown; strict stale preflight is unchanged', async () => {
  preflight();
  const t = new Date().toISOString().slice(0, 19);
  const written = { ...edited, editedAt: t + '.552001786Z' };
  vi.mocked(api)
    .mockResolvedValueOnce(written)
    .mockResolvedValueOnce({ ...edited, editedAt: t + '.552001Z' });
  expect((await editPublishedCaption(base, 'Synthetic edited')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(5);
  vi.resetAllMocks();
  const stale = publishedCaption(written, postId, authorId, limits);
  if (!stale) throw Error('synthetic target');
  preflight({ ...edited, editedAt: t + '.552002Z' });
  expect((await editPublishedCaption(stale, 'Another caption')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});
