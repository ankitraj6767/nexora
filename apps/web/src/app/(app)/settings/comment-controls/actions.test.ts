import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { readCommentControls, saveCommentControls } from './actions';
import { exactControls, normalizedKeywords, reviewLevels } from './receipt';
import type { Controls } from './receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('../security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
const read = vi.mocked(api),
  scope = vi.mocked(verifyCurrentStepUpScope);
const user = '11111111-1111-4111-8111-111111111111',
  binding = 'fixture-binding';
const path = '/api/v1/comments/controls';
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true, cache: 'no-store' };
const original: Controls = {
  whoCanComment: 'EVERYONE',
  holdForReviewFrom: 'EVERYONE',
  blockedKeywords: ['one\nphrase', '\u00a0literal\u00a0'],
};
const desired: Controls = { ...original, whoCanComment: 'FRIENDS' };
beforeEach(() => {
  vi.resetAllMocks();
  scope.mockResolvedValue({ ok: true });
});
it('exact native Java strip preserves nonbreaking space and embedded words, normalized case/distinct order', () => {
  expect(
    normalizedKeywords([
      '\u2003SPOILER\u001c',
      'spoiler',
      'One\nPhrase',
      '\u00a0LITERAL\u00a0',
      '\u2007',
      '\u3000',
    ]),
  ).toEqual(['spoiler', 'one\nphrase', '\u00a0literal\u00a0', '\u2007']);
  expect(exactControls(original)).toEqual(original);
  expect(exactControls({ ...original, blockedKeywords: ['\u2003not-stripped'] })).toBeNull();
  expect(reviewLevels('NO_ONE', 'NO_ONE')).not.toContain('EVERYONE');
  expect(reviewLevels('EVERYONE', 'FRIENDS')).toContain('EVERYONE');
});
it('current owner retrieval exact native read and second scope verification, no defaults', async () => {
  read.mockResolvedValueOnce(original);
  await expect(readCommentControls(user, binding)).resolves.toEqual({
    kind: 'ready',
    value: original,
  });
  expect(read.mock.calls).toEqual([[path, exact]]);
  expect(scope.mock.calls).toEqual([
    [user, binding],
    [user, binding],
  ]);
});
it('old/unavailable owner does not read or expose settings', async () => {
  scope.mockResolvedValueOnce({ ok: false, code: 'STEP_UP_OWNER_STALE' });
  await expect(readCommentControls(user, binding)).resolves.toEqual({ kind: 'retired' });
  expect(read).not.toHaveBeenCalled();
  scope.mockResolvedValueOnce({ ok: false, code: 'STEP_UP_READ_UNAVAILABLE' });
  await expect(readCommentControls(user, binding)).resolves.toEqual({ kind: 'unavailable' });
  expect(read).not.toHaveBeenCalled();
});
it('owner changes after exact native read retires the response', async () => {
  scope
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, code: 'STEP_UP_OWNER_STALE' });
  read.mockResolvedValueOnce(original);
  await expect(readCommentControls(user, binding)).resolves.toEqual({ kind: 'retired' });
});
it('native 403 not a zero/default receipt', async () => {
  read.mockRejectedValueOnce(new ApiError(403, undefined, 'Synthetic denied'));
  await expect(readCommentControls(user, binding)).resolves.toEqual({ kind: 'denied' });
});
it('sparse native write compares selected field only and returns independent exact readback preserving unrelated concurrent changes', async () => {
  const fresh: Controls = {
    ...original,
    blockedKeywords: ['different\nphrase'],
    holdForReviewFrom: 'CLOSE_FRIENDS',
  };
  const saved: Controls = { ...fresh, whoCanComment: 'FRIENDS' };
  read.mockResolvedValueOnce(fresh).mockResolvedValueOnce(saved).mockResolvedValueOnce(saved);
  await expect(saveCommentControls(user, binding, original, desired)).resolves.toEqual({
    kind: 'saved',
    value: saved,
  });
  expect(read.mock.calls).toEqual([
    [path, exact],
    [path, { ...exact, method: 'PATCH', body: { whoCanComment: 'FRIENDS' } }],
    [path, exact],
  ]);
  expect(scope).toHaveBeenCalledTimes(4);
});
it('selected stale field explicit review no write, unrelated values not inferred', async () => {
  read.mockResolvedValueOnce({ ...original, whoCanComment: 'FOLLOWERS' });
  await expect(saveCommentControls(user, binding, original, desired)).resolves.toEqual({
    kind: 'review',
  });
  expect(read.mock.calls).toEqual([[path, exact]]);
});
it('lost write receipt no replay, only later explicit owner read returns current settings', async () => {
  read.mockResolvedValueOnce(original).mockRejectedValueOnce(new Error('Synthetic lost receipt'));
  await expect(saveCommentControls(user, binding, original, desired)).resolves.toEqual({
    kind: 'review',
  });
  expect(read.mock.calls).toEqual([
    [path, exact],
    [path, { ...exact, method: 'PATCH', body: { whoCanComment: 'FRIENDS' } }],
  ]);
  read.mockResolvedValueOnce(desired);
  await expect(readCommentControls(user, binding)).resolves.toEqual({
    kind: 'ready',
    value: desired,
  });
  expect(read).toHaveBeenCalledTimes(3);
});
it('malformed patch receipt never claims saved even when later read could match', async () => {
  read.mockResolvedValueOnce(original).mockResolvedValueOnce({ ...desired, blockedKeywords: null });
  await expect(saveCommentControls(user, binding, original, desired)).resolves.toEqual({
    kind: 'review',
  });
  expect(read).toHaveBeenCalledTimes(2);
});
it('confirmed full receipt but independent current selected field differs returns review without replay', async () => {
  read
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(desired)
    .mockResolvedValueOnce({ ...original, whoCanComment: 'NO_ONE' });
  await expect(saveCommentControls(user, binding, original, desired)).resolves.toEqual({
    kind: 'review',
  });
  expect(read).toHaveBeenCalledTimes(3);
});
it('owner retired before or after write never returns stale private receipt', async () => {
  scope.mockResolvedValueOnce({ ok: false, code: 'STEP_UP_OWNER_STALE' });
  await expect(saveCommentControls(user, binding, original, desired)).resolves.toEqual({
    kind: 'retired',
  });
  expect(read).not.toHaveBeenCalled();
  scope
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, code: 'STEP_UP_OWNER_STALE' });
  read.mockResolvedValueOnce(original).mockResolvedValueOnce(desired);
  await expect(saveCommentControls(user, binding, original, desired)).resolves.toEqual({
    kind: 'retired',
  });
  expect(read).toHaveBeenCalledTimes(2);
});
it('explicit clear of keyword array sends only [] and preserves exact legacy review level', async () => {
  const cleared: Controls = { ...original, blockedKeywords: [] };
  read
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(cleared)
    .mockResolvedValueOnce(cleared);
  await expect(saveCommentControls(user, binding, original, cleared)).resolves.toEqual({
    kind: 'saved',
    value: cleared,
  });
  expect(read.mock.calls[1]).toEqual([
    path,
    { ...exact, method: 'PATCH', body: { blockedKeywords: [] } },
  ]);
});
it.each([
  { ...original, whoCanComment: 'INVALID' },
  { ...original, blockedKeywords: Array.from({ length: 101 }, (_, i) => `term-${i}`) },
  { ...original, blockedKeywords: ['duplicate', 'duplicate'] },
  { ...original, blockedKeywords: ['Unnormalized'] },
  { ...original, blockedKeywords: null },
  original,
])('malformed/no-change draft %j never writes', async (draft) => {
  await expect(saveCommentControls(user, binding, original, draft as Controls)).resolves.toEqual({
    kind: 'invalid',
  });
  expect(read).not.toHaveBeenCalled();
});
