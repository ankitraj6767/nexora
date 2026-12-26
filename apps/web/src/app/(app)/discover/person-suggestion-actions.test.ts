import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import {
  acceptSuggestion,
  dismissSuggestion,
  dismissPerson,
  followFromSuggestion,
} from './discover-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('../settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
const owner = { userId: 'owner', binding: 'session' };
const target = '00000000-0000-4000-8000-000000000001';
const review = { ok: false, code: 'SUGGESTION_REVIEW' };
const relation = (following: boolean, followPending: boolean) => ({ following, followPending });
function response(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, opts?: Parameters<typeof api>[1]) => {
    opts?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it.each([
  [true, false],
  [false, true],
])(
  'already known following/requested edge returns current receipt without another mutation or analytics',
  async (following, pending) => {
    vi.mocked(api).mockImplementationOnce(response(relation(following, pending)));
    expect(await followFromSuggestion(owner, 'PEOPLE', target)).toEqual({
      ok: true,
      pending,
      changed: false,
    });
    expect(api).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/graph/relationship/${target}`,
      expect.objectContaining({
        method: 'GET',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      }),
    );
  },
);
it.each([
  [true, false],
  [false, true],
])(
  'exact own native follow receipt and current relationship agree, optional accept only after confirmed transition',
  async (following, pending) => {
    vi.mocked(api)
      .mockImplementationOnce(response(relation(false, false)))
      .mockImplementationOnce(response({ following, pending }))
      .mockImplementationOnce(response(relation(following, pending)))
      .mockResolvedValueOnce(undefined);
    expect(await followFromSuggestion(owner, 'PEOPLE', target)).toEqual({
      ok: true,
      pending,
      changed: true,
    });
    expect(api).toHaveBeenNthCalledWith(
      2,
      `/api/v1/graph/follows/${target}`,
      expect.objectContaining({
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      }),
    );
    expect(api).toHaveBeenNthCalledWith(4, `/api/v1/recommendations/PEOPLE/${target}/accept`, {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenCalledTimes(4);
  },
);
it('bookkeeping failure is not a fake unfollow, while ambiguous relationship receipt cannot be accepted', async () => {
  vi.mocked(api)
    .mockImplementationOnce(response(relation(false, false)))
    .mockImplementationOnce(response({ following: true, pending: false }))
    .mockImplementationOnce(response(relation(true, false)))
    .mockRejectedValueOnce(new ApiError(503, undefined, 'unavailable'));
  expect(await followFromSuggestion(owner, 'CREATORS', target)).toEqual({
    ok: true,
    pending: false,
    changed: true,
  });
  vi.mocked(api)
    .mockClear()
    .mockImplementationOnce(response(relation(false, false)))
    .mockImplementationOnce(response({ following: true, pending: false }))
    .mockImplementationOnce(response(relation(false, true)));
  expect(await followFromSuggestion(owner, 'CREATORS', target)).toEqual(review);
  expect(api).toHaveBeenCalledTimes(3);
});
it('does not accept malformed or incomplete exact follow response, no duplicate POST', async () => {
  for (const v of [
    { pending: false },
    { following: false, pending: false },
    { following: true, pending: true },
  ]) {
    vi.mocked(api)
      .mockClear()
      .mockImplementationOnce(response(relation(false, false)))
      .mockImplementationOnce(response(v));
    expect(await followFromSuggestion(owner, 'PEOPLE', target)).toEqual(review);
    expect(api).toHaveBeenCalledTimes(2);
  }
  vi.mocked(api)
    .mockClear()
    .mockImplementationOnce(response(relation(false, false)))
    .mockImplementationOnce(
      response(
        { following: true, pending: false },
        new Headers({ 'content-range': 'bytes 0-99/200', 'content-type': 'application/json' }),
      ),
    );
  expect(await followFromSuggestion(owner, 'PEOPLE', target)).toEqual(review);
  expect(api).toHaveBeenCalledTimes(2);
});
it('stale owner and wrong domain dispatch nothing, legacy unscoped person feedback cannot mutate', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: false });
  expect(await followFromSuggestion(owner, 'PEOPLE', target)).toEqual(review);
  expect(await dismissPerson(owner, 'PEOPLE', target)).toEqual(review);
  expect(await acceptSuggestion('PEOPLE', target)).toEqual(review);
  expect(await dismissSuggestion('CREATORS', target)).toEqual(review);
  expect(await followFromSuggestion(owner, 'COMMUNITIES', target)).toEqual(review);
  expect(api).not.toHaveBeenCalled();
});
it('dismissal requires one exact native owner204, no capped absence inference or replay after uncertainty', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await dismissPerson(owner, 'CREATORS', target)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/recommendations/CREATORS/${target}/dismiss`,
    { method: 'POST', expectedStatus: 204, noRetry: true, rejectRedirect: true },
  );
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await dismissPerson(owner, 'PEOPLE', target)).toEqual(review);
  vi.mocked(api).mockRejectedValueOnce(new ApiError(202, undefined, 'wrong status'));
  expect(await dismissPerson(owner, 'PEOPLE', target)).toEqual(review);
  expect(api).toHaveBeenCalledTimes(3);
});
