import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { verifyCurrentStepUpScope } from './settings/security/step-up-actions';
import { readOwnedInterests, saveInterests } from './interests-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('./settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
const owner = { userId: 'owner', binding: 'session' };
const topics = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    key: 'music',
    category: 'arts',
    sortOrder: 1,
    hashtags: ['music'],
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    key: 'cricket',
    category: 'sport',
    sortOrder: 2,
    hashtags: ['cricket'],
  },
];
const selected = (keys: string[]) => ({
  maxInterests: 30,
  interests: keys.map((key) => {
    const topic = topics.find((row) => row.key === key)!;
    return { topicId: topic.id, key, category: topic.category, chosenAt: '2026-12-26T00:00:00Z' };
  }),
});
function receipt(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
function baseline(keys: string[] = ['music']) {
  vi.mocked(api)
    .mockImplementationOnce(receipt(topics))
    .mockImplementationOnce(receipt(selected(keys)));
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it('uses exact canonical current own full replacement and durable set-valued receipt without route revalidation', async () => {
  baseline();
  vi.mocked(api)
    .mockImplementationOnce(receipt(selected(['music', 'cricket'])))
    .mockImplementationOnce(receipt(selected(['cricket', 'music'])));
  expect(await saveInterests(owner, ['music'], ['cricket', 'music'])).toEqual({
    ok: true,
    interests: selected(['cricket', 'music']),
  });
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/users/me/interests',
    expect.objectContaining({
      method: 'PUT',
      body: { keys: ['cricket', 'music'] },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
  expect(api).toHaveBeenCalledTimes(4);
});
it('clears explicitly and leaves unchanged choices as an exact current read without mutation', async () => {
  baseline();
  vi.mocked(api)
    .mockImplementationOnce(receipt(selected([])))
    .mockImplementationOnce(receipt(selected([])));
  expect(await saveInterests(owner, ['music'], [])).toEqual({ ok: true, interests: selected([]) });
  expect(api).toHaveBeenNthCalledWith(
    3,
    '/api/v1/users/me/interests',
    expect.objectContaining({ method: 'PUT', body: { keys: [] } }),
  );
  vi.mocked(api).mockClear();
  baseline();
  expect(await saveInterests(owner, ['music'], ['music'])).toEqual({
    ok: true,
    interests: selected(['music']),
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  ['music', 'music'],
  [' cricket'],
  ['UNKNOWN'],
  [''],
  Array.from({ length: 31 }, () => 'music'),
])(
  'never silently drops, truncates, deduplicates or canonicalizes supplied invalid choices',
  async (...keys) => {
    baseline();
    expect(await saveInterests(owner, ['music'], keys)).toMatchObject({
      ok: false,
      code: 'INTEREST_REVIEW',
    });
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('retires stale owner or stale rendered full baseline before PUT', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await saveInterests(owner, ['music'], ['cricket'])).toMatchObject({
    ok: false,
    code: 'INTEREST_REVIEW',
  });
  expect(api).not.toHaveBeenCalled();
  baseline(['cricket']);
  expect(await saveInterests(owner, ['music'], [])).toMatchObject({
    ok: false,
    code: 'INTEREST_REVIEW',
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('withholds malformed catalogue or missing/foreign own list rather than returning a blank draft', async () => {
  vi.mocked(api).mockImplementationOnce(receipt([topics[0], topics[0]]));
  expect(await readOwnedInterests(owner)).toBeNull();
  vi.mocked(api).mockImplementationOnce(receipt(topics)).mockImplementationOnce(receipt(null));
  expect(await readOwnedInterests(owner)).toBeNull();
  const foreign = {
    ...selected(['music']),
    interests: [{ ...selected(['music']).interests[0], topicId: topics[1]!.id }],
  };
  vi.mocked(api).mockImplementationOnce(receipt(topics)).mockImplementationOnce(receipt(foreign));
  expect(await readOwnedInterests(owner)).toBeNull();
});
it('never reports saved for incomplete or mismatched receipt and never repeats PUT', async () => {
  for (const value of [null, selected(['music']), { ...selected(['cricket']), maxInterests: 29 }]) {
    vi.mocked(api).mockClear();
    baseline();
    vi.mocked(api).mockImplementationOnce(receipt(value));
    expect(await saveInterests(owner, ['music'], ['cricket'])).toMatchObject({
      ok: false,
      code: 'INTEREST_REVIEW',
    });
    expect(api).toHaveBeenCalledTimes(3);
  }
});
it('does not acknowledge a successful response if durable own readback disagrees', async () => {
  baseline();
  vi.mocked(api)
    .mockImplementationOnce(receipt(selected(['cricket'])))
    .mockImplementationOnce(receipt(selected(['music'])));
  expect(await saveInterests(owner, ['music'], ['cricket'])).toMatchObject({
    ok: false,
    code: 'INTEREST_REVIEW',
  });
  expect(api).toHaveBeenCalledTimes(4);
});
