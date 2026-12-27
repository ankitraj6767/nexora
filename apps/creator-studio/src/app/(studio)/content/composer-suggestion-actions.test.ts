import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { suggestComposer } from './composer-suggestion-actions';
import {
  checkedSuggestions,
  insertSuggestion,
  tokenAt,
  tokenKey,
} from './composer-suggestion-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002';
const user = {
  type: 'USER',
  id,
  handle: 'synthetic_user',
  title: 'Synthetic user',
  matchedTerms: ['syn'],
  snippet: 'Synthetic private fixture not projected',
  popularity: 100,
};
const page = { results: [user], hasMore: false, degraded: false, nextCursor: null };
beforeEach(() => vi.resetAllMocks());
it('current caret token is exact, excludes emails/URL fragments/selection and incomplete suffix', () => {
  const body = 'Draft @syn rest';
  expect(tokenAt(body, 10, 10)).toEqual({
    sigil: '@',
    query: 'syn',
    start: 6,
    end: 10,
    text: body,
  });
  for (const text of [
    'x@syn',
    'https://example.invalid/#tag',
    '@s',
    '#12',
    '@sy..',
    '@synthetic_' + 'x'.repeat(30),
  ])
    expect(tokenAt(text, text.length, text.length)).toBeNull();
  expect(tokenAt('@synthetic', 4, 4)).toBeNull();
  expect(tokenAt('@syn', 1, 4)).toBeNull();
  expect(tokenAt('#भारत', '#भारत'.length, '#भारत'.length)?.sigil).toBe('#');
});
it('explicit insertion preserves surrounding text and refuses over-limit draft', () => {
  const body = 'Draft @syn rest',
    token = tokenAt(body, 10, 10);
  if (!token) throw Error('fixture token');
  expect(insertSuggestion(token, { value: 'synthetic_user' }, 300)).toEqual({
    body: 'Draft @synthetic_user rest',
    caret: 22,
  });
  expect(insertSuggestion(token, { value: 'synthetic_user' }, 10)).toBeNull();
  expect(tokenKey(token, owner)).not.toBe(tokenKey(token, id));
});
it('native USER exact current query and metadata-only projection', () => {
  expect(checkedSuggestions(page, '@', 'syn')).toEqual({
    items: [{ value: 'synthetic_user', name: 'Synthetic user' }],
    partial: false,
  });
  expect(checkedSuggestions({ ...page, degraded: true }, '@', 'syn')?.partial).toBe(true);
  expect(
    checkedSuggestions({ ...page, results: [{ ...user, handle: 'other_user' }] }, '@', 'syn'),
  ).toBeNull();
  expect(
    checkedSuggestions({ ...page, results: [{ ...user, matchedTerms: ['other'] }] }, '@', 'syn'),
  ).toBeNull();
  expect(checkedSuggestions({ ...page, results: [user, user] }, '@', 'syn')).toBeNull();
  expect(checkedSuggestions({ ...page, nextCursor: 'unexpected' }, '@', 'syn')).toBeNull();
});
it('exact native hashtag query may include typo-tolerant matches, never raw IDs or popularity', () => {
  const hit = {
    type: 'HASHTAG',
    id,
    title: '#SyntheticTag',
    matchedTerms: ['syntag'],
    popularity: 20,
  };
  expect(checkedSuggestions({ ...page, results: [hit], hasMore: true }, '#', 'syntag')).toEqual({
    items: [{ value: 'synthetictag' }],
    partial: true,
  });
  expect(
    checkedSuggestions({ ...page, results: [{ ...hit, title: '#123' }] }, '#', 'syntag'),
  ).toBeNull();
});
it('current exact actor required, one bounded native suggestion read, no anonymous fallback', async () => {
  vi.mocked(api).mockResolvedValueOnce({ isSelf: true, userId: owner }).mockResolvedValueOnce(page);
  expect(await suggestComposer(owner, '@', 'syn')).toEqual({
    items: [{ value: 'synthetic_user', name: 'Synthetic user' }],
    partial: false,
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/search/users/suggest?q=syn&limit=6', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  vi.mocked(api).mockResolvedValueOnce({ isSelf: true, userId: id });
  expect((await suggestComposer(owner, '@', 'syn')).items).toEqual([]);
  expect(api).toHaveBeenCalledTimes(3);
  expect((await suggestComposer(owner, '@', 's')).items).toEqual([]);
  expect(api).toHaveBeenCalledTimes(3);
});
it('native refusal/unavailable or malformed response offers no results without retry', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ isSelf: true, userId: owner })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'));
  expect((await suggestComposer(owner, '#', 'syn')).items).toEqual([]);
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/search/hashtags?q=syn&limit=6', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenCalledTimes(2);
});
