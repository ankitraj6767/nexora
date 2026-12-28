import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { PollView } from '@/lib/types';
import { revalidatePath } from 'next/cache';
import { votePoll, withdrawPollVote } from './post-actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('../(app)/messages/messaging-actions', () => ({
  sendMessage: vi.fn(),
  checkSentMessage: vi.fn(),
  retryKeyedMessage: vi.fn(),
  readKeyedMessageReplay: vi.fn(),
}));
const post = '0191bedb-95c0-7000-8000-000000000001',
  viewer = '0191bedb-95c0-7000-8000-000000000002',
  pollId = '0191bedb-95c0-7000-8000-000000000003',
  a = '0191bedb-95c0-7000-8000-000000000004',
  b = '0191bedb-95c0-7000-8000-000000000005';
const hidden: PollView = {
  id: pollId,
  question: 'Fixture',
  multipleChoice: true,
  closesAt: '2027-01-01T00:00:00Z',
  closed: false,
  canVote: true,
  resultsVisible: false,
  totalVotes: 0,
  options: [
    { id: a, label: 'A' },
    { id: b, label: 'B' },
  ],
  viewerOptionIds: [],
};
const voted: PollView = {
  ...hidden,
  resultsVisible: true,
  totalVotes: 1,
  options: [
    { id: a, label: 'A', voteCount: 1 },
    { id: b, label: 'B', voteCount: 1 },
  ],
  viewerOptionIds: [a, b],
};
const scope = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
const endpoint = `/api/v1/posts/${post}/polls/${pollId}/vote`;
const unknown = { ok: false, code: 'POLL_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());
function preflight(poll = hidden) {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ id: post, poll });
}
it('exact current desired multi-choice receipt, same actor after result, no Flight invalidation', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(voted).mockResolvedValueOnce({ userId: viewer });
  expect(await votePoll(post, pollId, [b, a], viewer)).toEqual({ ok: true, poll: voted });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', scope);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${post}`, scope);
  expect(api).toHaveBeenNthCalledWith(3, endpoint, {
    ...scope,
    method: 'PUT',
    body: { optionIds: [b, a] },
  });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/users/me', scope);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('withdraw exact empty current ballot with withheld counts', async () => {
  preflight(voted);
  vi.mocked(api).mockResolvedValueOnce(hidden).mockResolvedValueOnce({ userId: viewer });
  expect(await withdrawPollVote(post, pollId, viewer)).toEqual({ ok: true, poll: hidden });
  expect(api).toHaveBeenNthCalledWith(3, endpoint, { ...scope, method: 'DELETE' });
});
it('retired principal never writes', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: b });
  expect(await votePoll(post, pollId, [a], viewer)).toEqual({
    ok: false,
    code: 'POLL_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([[[a, a]], [[a, 'malformed']], [[] as string[]]])(
  'invalid desired array no write %j',
  async (ids) => {
    expect(await votePoll(post, pollId, ids, viewer)).toEqual({
      ok: false,
      code: 'VALIDATION_FAILED',
    });
    expect(api).not.toHaveBeenCalled();
  },
);
it.each([
  null,
  { ...hidden, id: b },
  {
    ...hidden,
    closed: true,
    canVote: false,
    resultsVisible: true,
    options: [
      { id: a, label: 'A', voteCount: 0 },
      { id: b, label: 'B', voteCount: 0 },
    ],
  },
  { ...hidden, multipleChoice: false },
])('current scope/closure protects before write %j', async (poll) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ id: post, poll });
  expect((await votePoll(post, pollId, [a, b], viewer)).ok).toBe(false);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  null,
  hidden,
  { ...voted, id: b },
  { ...voted, question: 'Other definition' },
  { ...voted, viewerOptionIds: [a] },
  { ...voted, resultsVisible: false },
])('mismatched result is unconfirmed no replay %j', async (result) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(result);
  expect(await votePoll(post, pollId, [a, b], viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('lost committed response is unknown never replayed', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(new Error('ambiguous'));
  expect(await votePoll(post, pollId, [a], viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('closed native error is explicit and does not invent final results', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(410, { error: { code: 'POLL_CLOSED', message: 'Closed' } }, 'Closed'),
  );
  expect(await votePoll(post, pollId, [a], viewer)).toEqual({ ok: false, code: 'POLL_CLOSED' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('retired actor after write cannot receive old own ballot', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(voted).mockResolvedValueOnce({ userId: b });
  expect(await votePoll(post, pollId, [a, b], viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
