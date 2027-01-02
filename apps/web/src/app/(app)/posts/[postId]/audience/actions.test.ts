import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentStepUpScope } from '../../../settings/security/step-up-actions';
import { readStandaloneAudience, saveStandaloneAudience } from './actions';
import { createHash } from 'node:crypto';
import { standaloneSnapshot, standaloneContentKey } from '@/lib/standalone-audience';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('../../../settings/security/step-up-actions', () => ({
  verifyCurrentStepUpScope: vi.fn(),
}));
const read = vi.mocked(api),
  scope = vi.mocked(verifyCurrentStepUpScope);
const postId = '11111111-1111-4111-8111-111111111111',
  owner = '22222222-2222-4222-8222-222222222222',
  binding = 'fixture-binding';
const path = `/api/v1/posts/${postId}`,
  patch = path + '/standalone-audience';
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true, cache: 'no-store' };
const media1 = '33333333-3333-4333-8333-333333333333',
  media2 = '44444444-4444-4444-8444-444444444444';
const original = {
  id: postId,
  authorId: owner,
  isOwn: true,
  viewerCanChangeStandaloneAudience: true,
  state: 'PUBLISHED',
  kind: 'GALLERY',
  pendingApproval: false,
  audience: 'FRIENDS',
  body: 'Synthetic body',
  createdAt: '2026-12-01T00:00:00.123456Z',
  editedAt: '2026-12-01T00:01:00.123457Z',
  media: [
    { id: media1, renditions: [{ url: 'https://fixture.invalid/synthetic-1' }] },
    { id: media2 },
  ],
  reactionCount: 1,
};
const initialSnapshot = standaloneSnapshot(original, postId, owner);
if (!initialSnapshot) throw Error('Synthetic snapshot');
const revision = createHash('sha256').update(standaloneContentKey(initialSnapshot)).digest('hex');
const saved = { ...original, audience: 'CLOSE_FRIENDS' };
beforeEach(() => {
  vi.resetAllMocks();
  scope.mockResolvedValue({ ok: true });
});
it('current exact own read returns minimal audience, never content/media URLs', async () => {
  read.mockResolvedValueOnce(original);
  await expect(readStandaloneAudience(postId, owner, binding)).resolves.toEqual({
    kind: 'ready',
    audience: 'FRIENDS',
    revision,
  });
  expect(read.mock.calls).toEqual([[path, exact]]);
  expect(scope.mock.calls).toEqual([
    [owner, binding],
    [owner, binding],
  ]);
});
it('exact native conditional sparse PATCH and durable own readback preserve ordered content while refreshed URLs/counters vary', async () => {
  read
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({
      ...saved,
      media: [
        { id: media1, renditions: [{ url: 'https://fixture.invalid/synthetic-2' }] },
        { id: media2 },
      ],
      reactionCount: 2,
    })
    .mockResolvedValueOnce({ ...saved, media: [{ id: media1 }, { id: media2 }], reactionCount: 3 });
  await expect(
    saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
  ).resolves.toEqual({ kind: 'saved', audience: 'CLOSE_FRIENDS' });
  expect(read.mock.calls).toEqual([
    [path, exact],
    [
      patch,
      {
        ...exact,
        method: 'PATCH',
        body: { expectedAudience: 'FRIENDS', audience: 'CLOSE_FRIENDS' },
      },
    ],
    [path, exact],
  ]);
  expect(scope).toHaveBeenCalledTimes(4);
});
it.each(['FRIENDS', 'PRIVATE'])(
  'actual effective %s may narrow or remain current under standing ceiling, never asserted requested PUBLIC',
  async (audience) => {
    read
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce({ ...original, audience })
      .mockResolvedValueOnce({ ...original, audience });
    await expect(
      saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'PUBLIC', revision),
    ).resolves.toEqual({ kind: 'saved', audience });
    expect(read.mock.calls[1]).toEqual([
      patch,
      { ...exact, method: 'PATCH', body: { expectedAudience: 'FRIENDS', audience: 'PUBLIC' } },
    ]);
  },
);
it('stale reviewed expected audience requires fresh review without a write', async () => {
  read.mockResolvedValueOnce({ ...original, audience: 'PRIVATE' });
  await expect(
    saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
  ).resolves.toEqual({ kind: 'review' });
  expect(read.mock.calls).toEqual([[path, exact]]);
});
it.each([409, 422, 503])(
  'conditional native refusal/uncertain %i never retries the mutation',
  async (status) => {
    read
      .mockResolvedValueOnce(original)
      .mockRejectedValueOnce(new ApiError(status, undefined, 'Synthetic refusal'));
    await expect(
      saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
    ).resolves.toEqual({ kind: 'review' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]?.[0]).toBe(patch);
    read.mockResolvedValueOnce(saved);
    await expect(readStandaloneAudience(postId, owner, binding)).resolves.toEqual({
      kind: 'ready',
      audience: 'CLOSE_FRIENDS',
      revision,
    });
    expect(read.mock.calls[2]).toEqual([path, exact]);
  },
);
it.each(
  [
    { ...original, viewerCanChangeStandaloneAudience: undefined },
    { ...original, viewerCanChangeStandaloneAudience: false },
    { ...original, viewerCanChangeStandaloneAudience: 'true' },
    { ...original, body: 123 },
    { ...original, media: null },
    { ...original, media: [{ id: 'bad' }] },
    { ...original, media: [{ id: media1 }, { id: media1 }] },
    {
      ...original,
      media: Array.from({ length: 51 }, (_, i) => ({
        id: `${String(i).padStart(8, '0')}-3333-4333-8333-333333333333`,
      })),
    },
    { ...original, editedAt: '2026-12-01T00:00:00.123455Z' },
    { ...original, state: 'SCHEDULED' },
    { ...original, audience: 'CUSTOM' },
    { ...original, authorId: media1 },
    { ...original, communityId: media1 },
    { ...original, kind: 'SHORT_VIDEO' },
  ].map((value) => ({ value })),
)(
  'malformed/mixed version own receipt %j has no action and no guessed eligibility',
  async ({ value }) => {
    expect(standaloneSnapshot(value, postId, owner)).toBeNull();
    read.mockResolvedValueOnce(value);
    await expect(
      saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
    ).resolves.toEqual({ kind: 'review' });
    expect(read.mock.calls).toEqual([[path, exact]]);
  },
);
it.each(
  [
    { ...saved, audience: 'PUBLIC' },
    { ...saved, body: 'Other edit' },
    { ...saved, createdAt: '2026-12-01T00:00:00.123457Z' },
    { ...saved, editedAt: '2026-12-01T00:01:00.123458Z' },
    { ...saved, media: [{ id: media2 }, { id: media1 }] },
    { ...saved, media: [{ id: media1 }] },
    { ...saved, viewerCanChangeStandaloneAudience: false },
    { ...saved, id: media1 },
  ].map((value) => ({ value })),
)(
  'unexpected effective/content receipt %j requires review, no invented result',
  async ({ value }) => {
    read.mockResolvedValueOnce(original).mockResolvedValueOnce(value);
    await expect(
      saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
    ).resolves.toEqual({ kind: 'review' });
    expect(read).toHaveBeenCalledTimes(2);
  },
);
it('durable readback differing after confirmed native receipt returns review rather than stale displayed success', async () => {
  read
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(saved)
    .mockResolvedValueOnce({ ...saved, audience: 'PRIVATE' });
  await expect(
    saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
  ).resolves.toEqual({ kind: 'review' });
  expect(read).toHaveBeenCalledTimes(3);
});
it('stale owner before or after native write retires with no private snapshot or replay', async () => {
  scope.mockResolvedValueOnce({ ok: false, code: 'STEP_UP_OWNER_STALE' });
  await expect(
    saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
  ).resolves.toEqual({ kind: 'retired' });
  expect(read).not.toHaveBeenCalled();
  scope
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, code: 'STEP_UP_OWNER_STALE' });
  read.mockResolvedValueOnce(original).mockResolvedValueOnce(saved);
  await expect(
    saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
  ).resolves.toEqual({ kind: 'retired' });
  expect(read).toHaveBeenCalledTimes(2);
});
it('same selected current value is not a change, no native request', async () => {
  await expect(
    saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'FRIENDS', revision),
  ).resolves.toEqual({ kind: 'invalid' });
  expect(read).not.toHaveBeenCalled();
});

it('initial reviewed content drift with unchanged audience sends no PATCH and requires explicit new view', async () => {
  read.mockResolvedValueOnce({
    ...original,
    body: 'Later content',
    editedAt: '2026-12-01T00:02:00Z',
  });
  await expect(
    saveStandaloneAudience(postId, owner, binding, 'FRIENDS', 'CLOSE_FRIENDS', revision),
  ).resolves.toEqual({ kind: 'contentChanged' });
  expect(read.mock.calls).toEqual([[path, exact]]);
});
