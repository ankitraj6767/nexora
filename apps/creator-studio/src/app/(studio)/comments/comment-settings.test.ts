import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { updateCommentControls, readCommentControls } from './actions';
import { exactControls, normalizedKeywords } from './comment-settings-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const saved = {
  whoCanComment: 'FOLLOWERS',
  holdForReviewFrom: 'EVERYONE',
  blockedKeywords: ['spoiler', 'buy now'],
};
function form(keywords = ' Spoiler \nspoiler\nBuy Now ', who = 'FOLLOWERS', hold = 'EVERYONE') {
  const value = new FormData();
  value.set('whoCanComment', who);
  value.set('holdForReviewFrom', hold);
  value.set('blockedKeywords', keywords);
  return value;
}
beforeEach(() => vi.resetAllMocks());
it('normalizes deterministic distinct order, preserves legacy trusted EVERYONE and exact receipt', async () => {
  expect(normalizedKeywords(' Spoiler \nspoiler\nBuy Now ')).toEqual(saved.blockedKeywords);
  vi.mocked(api).mockResolvedValue(saved);
  expect(await updateCommentControls({}, form())).toEqual({ saved });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/comments/controls', {
    method: 'PATCH',
    body: saved,
    expectedStatus: 200,
  });
});
it.each([
  { ...saved, whoCanComment: 'EVERYONE' },
  { ...saved, holdForReviewFrom: 'NO_ONE' },
  { ...saved, blockedKeywords: ['spoiler'] },
  { ...saved, blockedKeywords: ['buy now', 'spoiler'] },
  null,
])('requires exact intended privacy/keywords, rejects %j', async (raw) => {
  vi.mocked(api).mockResolvedValue(raw);
  expect((await updateCommentControls({}, form())).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it('refuses more than 100 distinct entries rather than silently truncating', async () => {
  const keywords = Array.from({ length: 101 }, (_, i) => 'keyword' + i).join('\n');
  const result = await updateCommentControls({}, form(keywords));
  expect(result.error).toContain('No settings were changed');
  expect(api).not.toHaveBeenCalled();
});
it('rejects malformed levels and read responses without defaulting to public', async () => {
  expect(await updateCommentControls({}, form('', 'garbage', 'EVERYONE'))).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
  expect(exactControls({ ...saved, blockedKeywords: ['UPPER'] })).toBeNull();
  expect(exactControls({ ...saved, blockedKeywords: ['spoiler', 'spoiler'] })).toBeNull();
});
it('ambiguous write does not replay; separate current settings read confirms exact state', async () => {
  vi.mocked(api).mockRejectedValueOnce(Error('transport')).mockResolvedValueOnce(saved);
  expect((await updateCommentControls({}, form())).check).toBe(true);
  expect(await readCommentControls()).toEqual({ saved });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/comments/controls', { method: 'PATCH', body: saved, expectedStatus: 200 }],
    ['/api/v1/comments/controls', { method: 'GET', expectedStatus: 200, cache: 'no-store' }],
  ]);
});

it('a malformed missing keyword list cannot silently clear saved settings', async () => {
  const malformed = form();
  malformed.delete('blockedKeywords');
  expect((await updateCommentControls({}, malformed)).error).toContain('No settings were changed');
  expect(api).not.toHaveBeenCalled();
});
