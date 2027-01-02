import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readOwnHighlights, renameHighlight } from './actions';
import { checkedHighlight, checkedHighlights, renameTitle } from './receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const me = { userId: owner, isSelf: true };
const raw = {
  id,
  ownerId: owner,
  title: 'Original',
  position: 0,
  audience: 'FRIENDS',
  storyCount: 1,
  cover: {
    storyId: other,
    kind: 'PHOTO',
    media: { renditions: [{ url: 'https://fixture.invalid/signed' }] },
    background: 'private',
  },
  createdAt: '2027-01-01T00:30:00Z',
  updatedAt: '2027-01-01T00:30:00Z',
};
const base = checkedHighlight(raw, owner)!;
const changed = { ...raw, title: 'Revised', updatedAt: '2027-01-02T00:30:00.123456789Z' };
const durable = { ...changed, updatedAt: '2027-01-02T00:30:00.123457Z' };
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' },
  list = '/api/v1/stories/users/' + owner + '/highlights',
  path = '/api/v1/stories/highlights/' + id;
beforeEach(() => vi.resetAllMocks());
function current(rows: unknown = [raw]) {
  return vi
    .mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce(me);
}
it('current owner before/after native bounded list; metadata only and no signed payload', async () => {
  current();
  expect(await readOwnHighlights()).toEqual({ status: 'ready', owner, items: [base] });
  expect(JSON.stringify(base)).not.toContain('fixture.invalid');
  expect(JSON.stringify(base)).not.toContain('private');
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [list, read],
    ['/api/v1/users/me', read],
  ]);
});
it('exact owner empty native list; missing/foreign/invalid/duplicate/out-of-order receipts unavailable', async () => {
  current([]);
  expect(await readOwnHighlights()).toEqual({ status: 'ready', owner, items: [] });
  for (const rows of [
    null,
    [{ ...raw, ownerId: other }],
    [raw, raw],
    [{ ...raw, position: 1 }],
    [{ ...raw, audience: null }],
    [{ ...raw, storyCount: 101 }],
    [{ ...raw, storyCount: 0 }],
    [{ ...raw, cover: null }],
    [{ ...raw, updatedAt: 'bad' }],
    Array(101).fill(raw),
  ])
    expect(checkedHighlights(rows, owner)).toBeNull();
  expect(
    checkedHighlights([{ ...raw, storyCount: 0, cover: null }], owner)?.[0]?.coverStoryId,
  ).toBeNull();
});
it('native Java strip, ISOControl and raw UTF16 size; nonbreaking stored title valid', () => {
  expect(renameTitle(' \u2000Revised\u3000 ')).toBe('Revised');
  expect(renameTitle('\u00a0')).toBe('\u00a0');
  for (const s of ['\u2000\u3000', '\t', 'a\nb', 'a\u0080b', '😀'.repeat(21)])
    expect(renameTitle(s)).toBeNull();
  expect(renameTitle('😀'.repeat(20))).toBe('😀'.repeat(20));
  expect(checkedHighlight({ ...raw, title: '😀'.repeat(40) }, owner)?.title).toBe('😀'.repeat(40));
});
it('native owner changes before or after list; no unscoped read', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await readOwnHighlights(owner)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([raw])
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await readOwnHighlights(owner)).status).toBe('unavailable');
  expect(api).toHaveBeenCalledTimes(3);
});
it('one sparse native title-only PATCH200 noRetry; exact durable current own list receipt with canonical updatedAt', async () => {
  current()
    .mockResolvedValueOnce(changed)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([durable])
    .mockResolvedValueOnce(me);
  expect(await renameHighlight(base, ' Revised ')).toEqual({
    saved: checkedHighlight(durable, owner),
  });
  expect(api).toHaveBeenNthCalledWith(4, path, {
    method: 'PATCH',
    body: { title: 'Revised' },
    expectedStatus: 200,
    noRetry: true,
  });
  expect(vi.mocked(api).mock.calls.slice(4)).toEqual([
    ['/api/v1/users/me', read],
    [list, read],
    ['/api/v1/users/me', read],
  ]);
});
it.each([
  { title: 'Current' },
  { audience: 'PUBLIC' },
  { storyCount: 2 },
  { cover: { storyId: id, kind: 'TEXT' } },
  { createdAt: '2026-12-31T00:00:00Z' },
  { updatedAt: '2027-01-02T00:00:00Z' },
])('stale selected baseline %j no write', async (delta) => {
  current([{ ...raw, ...delta }]);
  expect((await renameHighlight(base, 'Revised')).check).toBe(true);
  expect(vi.mocked(api).mock.calls.every(([, opts]) => opts?.method === 'GET')).toBe(true);
});
it.each([
  { ...changed, title: 'Wrong' },
  { ...changed, id: other },
  { ...changed, audience: 'PUBLIC' },
  new ApiError(503, undefined, 'Unknown'),
])('wrong/ambiguous native PATCH never replays', async (result) => {
  const m = current();
  if (result instanceof Error) m.mockRejectedValueOnce(result);
  else m.mockResolvedValueOnce(result);
  const out = await renameHighlight(base, 'Revised');
  expect(out.check).toBe(true);
  expect(out.saved).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  { ...durable, updatedAt: '2027-01-02T00:30:00.123456Z' },
  { ...durable, updatedAt: '2027-01-02T00:30:00.123458Z' },
  { ...durable, title: 'Concurrent' },
  { ...durable, storyCount: 2 },
])('independent current native mismatch remains unknown', async (reply) => {
  current()
    .mockResolvedValueOnce(changed)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([reply])
    .mockResolvedValueOnce(me);
  expect((await renameHighlight(base, 'Revised')).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(7);
});
it('no-op, native deny and invalid draft are distinct from actual success', async () => {
  expect((await renameHighlight(base, '')).error).toContain('valid highlight name');
  expect(api).not.toHaveBeenCalled();
  current();
  expect((await renameHighlight(base, 'Original')).error).toContain('No name changes');
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect((await readOwnHighlights()).status).toBe('denied');
});
