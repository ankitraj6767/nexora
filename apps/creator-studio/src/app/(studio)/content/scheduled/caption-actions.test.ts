import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { readScheduledCaption, editScheduledCaption } from './caption-actions';
import { captionSnapshot } from './caption-receipt';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001';
const author = '00000000-0000-4000-8000-000000000002';
const media = '00000000-0000-4000-8000-000000000003';
const another = '00000000-0000-4000-8000-000000000004';
const initial = {
  id,
  authorId: author,
  isOwn: true,
  state: 'SCHEDULED',
  audience: 'PRIVATE',
  pendingApproval: false,
  scheduledFor: '2040-12-13T10:00:00Z',
  body: 'Before',
  media: [{ id: media }],
};
const expected = captionSnapshot(initial, id, author)!;
const updated = { ...initial, body: 'After' };
const prep = (raw: unknown = initial) =>
  vi.mocked(api).mockResolvedValueOnce({ userId: author, isSelf: true }).mockResolvedValueOnce(raw);
beforeEach(() => vi.resetAllMocks());

it('loads exact owner current scheduled caption and preserves attachment order', async () => {
  prep();
  expect(await readScheduledCaption(author, id)).toEqual({ snapshot: expected });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', { method: 'GET', cache: 'no-store', expectedStatus: 200 }],
    [`/api/v1/posts/${id}`, { method: 'GET', cache: 'no-store', expectedStatus: 200 }],
  ]);
});
it('only patches the intended caption, never audience, media or scheduled time', async () => {
  prep().mockResolvedValueOnce(updated);
  expect(await editScheduledCaption(expected, '  After  ')).toEqual({
    snapshot: { ...expected, body: 'After' },
  });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/posts/${id}/scheduled-caption`, {
    method: 'PATCH',
    body: { body: 'After', expectedBody: 'Before', expectedScheduledFor: initial.scheduledFor },
    expectedStatus: 200,
  });
});
it.each([
  { ...initial, body: 'Changed by other tab' },
  { ...initial, audience: 'PUBLIC' },
  { ...initial, media: [{ id: another }] },
  { ...initial, state: 'PUBLISHED', scheduledFor: null },
  { ...initial, authorId: another },
  { ...initial, scheduledFor: '2040-12-13T11:00:00Z' },
])('rejects changes or non-owned state prior to writes %j', async (raw) => {
  prep(raw);
  const result = await editScheduledCaption(expected, 'After');
  expect(result.check).toBe(true);
  expect(result.error).toContain('No change was attempted');
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...updated, body: 'Different' },
  { ...updated, audience: 'PUBLIC' },
  { ...updated, media: [] },
  { ...updated, media: [{ id: another }] },
  { ...updated, state: 'PUBLISHED', scheduledFor: null },
  { ...updated, scheduledFor: '2040-12-13T10:00:00.000001Z' },
  { ...updated, authorId: another },
  null,
])('refuses inaccurate write receipt %j', async (raw) => {
  prep().mockResolvedValueOnce(raw);
  const result = await editScheduledCaption(expected, 'After');
  expect(result.check).toBe(true);
  expect(typeof result.error).toBe('string');
  expect(api).toHaveBeenCalledTimes(3);
});
it('does not replay an ambiguous PATCH; separate read verifies exact new state', async () => {
  prep().mockRejectedValueOnce(Error('network'));
  expect(await editScheduledCaption(expected, 'After')).toHaveProperty('check', true);
  prep(updated);
  expect(await readScheduledCaption(author, id)).toEqual({
    snapshot: { ...expected, body: 'After' },
  });
  expect(
    vi.mocked(api).mock.calls.filter(([, options]) => options?.method === 'PATCH'),
  ).toHaveLength(1);
});
it('rejects blank and overlong edits before requests', async () => {
  expect(await editScheduledCaption(expected, '  ')).toHaveProperty('error');
  expect(await editScheduledCaption(expected, 'x'.repeat(5001))).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});

it('does not return a newly signed-in account caption to the originating queue or edit draft', async () => {
  vi.mocked(api).mockResolvedValue({ userId: another, isSelf: true });
  expect(await readScheduledCaption(author, id)).not.toHaveProperty('snapshot');
  expect(await editScheduledCaption(expected, 'After')).not.toHaveProperty('snapshot');
  expect(await readScheduledCaption('invalid', id)).not.toHaveProperty('snapshot');
  expect(api).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api).mock.calls.every(([path]) => path === '/api/v1/users/me')).toBe(true);
});
