import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import { checkedCaseNotes, readCaseNotes } from './case-notes';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const row = {
  noteId: id(2),
  authorId: id(3),
  authorHandle: 'synthetic',
  byYou: true,
  kind: 'COMMENT',
  body: 'Synthetic note',
  createdAt: '2026-12-27T12:00:00.123456Z',
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
beforeEach(() => vi.clearAllMocks());
it('exact native oldest-first UUID timestamp tuple, authorized note fields only', () => {
  const tied = { ...row, noteId: id(4) };
  expect(checkedCaseNotes(page([{ ...row, otherCaseId: id(90) }, tied]))).toEqual(
    page([row, tied]),
  );
  expect(checkedCaseNotes(page([tied, row]))).toBeNull();
  expect(checkedCaseNotes(page([row, row]))).toBeNull();
  const escalation = {
    ...row,
    noteId: id(5),
    kind: 'ESCALATION',
    fromQueue: 'SEV_STANDARD',
    toQueue: 'SEV_HIGH',
  };
  expect(checkedCaseNotes(page([escalation]))).not.toBeNull();
});
it.each([
  { ...row, noteId: 'bad' },
  { ...row, authorId: 'bad' },
  { ...row, byYou: 'true' },
  { ...row, body: '' },
  { ...row, body: 'x'.repeat(1001) },
  { ...row, kind: 'UNKNOWN' },
  { ...row, kind: 'ESCALATION' },
  { ...row, fromQueue: 'SEV_STANDARD' },
  { ...row, createdAt: '2026-02-31T12:00:00Z' },
])('refuses malformed note metadata %s', (raw) => expect(checkedCaseNotes(page([raw]))).toBeNull());
it('genuine empty continuation and no inferred total, cycles/overlimit refused', () => {
  expect(checkedCaseNotes(page([], 'next'), 'prior')).toEqual(page([], 'next'));
  expect(checkedCaseNotes(page([], 'prior'), 'prior')).toBeNull();
  expect(checkedCaseNotes({ ...page([]), totalCount: 10 })).toBeNull();
  expect(
    checkedCaseNotes(page(Array.from({ length: 51 }, (_, i) => ({ ...row, noteId: id(i + 10) })))),
  ).toBeNull();
});
it('exact case-bound native200 permissioned GET, opaque selected input preserved to native validator', async () => {
  expect(await readCaseNotes('bad')).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce(page([row], 'next'));
  expect(await readCaseNotes(id(1), 'opaque+cursor=')).toEqual({
    status: 'ok',
    data: page([row], 'next'),
  });
  expect(vi.mocked(api).mock.calls[0]).toEqual([
    '/api/v1/moderation/cases/' + id(1) + '/notes?cursor=opaque%2Bcursor%3D&limit=50',
    { expectedStatus: 200, cache: 'no-store' },
  ]);
});
it('native403/404/unavailable/malformed never fake notes', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Missing' } }, 'Missing'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'))
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce(page([]));
  expect(await readCaseNotes(id(1))).toEqual({ status: 'forbidden' });
  expect(await readCaseNotes(id(1))).toEqual({ status: 'not-found' });
  expect(await readCaseNotes(id(1))).toMatchObject({ status: 'error' });
  expect(await readCaseNotes(id(1))).toMatchObject({ status: 'error' });
  expect(await readCaseNotes(id(1))).toEqual({ status: 'ok', data: page([]) });
});
