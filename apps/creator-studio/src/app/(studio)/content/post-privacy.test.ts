import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { createPost } from './actions';
import {
  checkedPrivacy,
  DEFAULT_PRIVACY,
  pageReplyScopeAllowed,
  type PostPrivacy,
} from './post-privacy';
import { createDraft, checkedDraft, saveDraft, readDraft } from './draft-storage';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  page = '00000000-0000-4000-8000-000000000002',
  post = '00000000-0000-4000-8000-000000000003';
const privacy: PostPrivacy = { replySettings: 'FRIENDS', allowReshare: false };
const profile = { userId: owner, isSelf: true };
const wire = {
  id: post,
  authorId: owner,
  isOwn: true,
  state: 'PUBLISHED',
  audience: 'PRIVATE',
  body: 'Synthetic post',
  ...privacy,
};
function form(p?: unknown, overrides: Record<string, string> = {}) {
  const f = new FormData();
  for (const [key, value] of Object.entries({
    draftOwner: owner,
    publicationIdentity: 'personal',
    publicationIntent: 'now',
    audience: 'PRIVATE',
    body: 'Synthetic post',
    ...overrides,
  }))
    f.set(key, value);
  if (p !== undefined) f.append('postPrivacy', JSON.stringify(p));
  return f;
}
beforeEach(() => vi.resetAllMocks());
it('actual native defaults stay untouched for legacy absent fields; explicit choices are exact', async () => {
  expect(DEFAULT_PRIVACY).toEqual({ replySettings: 'EVERYONE', allowReshare: true });
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...wire, ...DEFAULT_PRIVACY });
  expect(await createPost({}, form())).toEqual({ createdId: post });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
    method: 'POST',
    expectedStatus: 201,
    body: { body: 'Synthetic post', audience: 'PRIVATE' },
  });
  vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(wire);
  expect(await createPost({}, form(privacy))).toEqual({ createdId: post });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/posts', {
    expectedStatus: 201,
    method: 'POST',
    body: { body: 'Synthetic post', audience: 'PRIVATE', ...privacy },
  });
});
it('page reply policy avoids operator graph; no auto-widening, valid explicit page reply preserves public byline', async () => {
  expect(pageReplyScopeAllowed('FRIENDS')).toBe(false);
  expect(pageReplyScopeAllowed('FOLLOWERS')).toBe(false);
  const context = { publicationIdentity: 'page', authorPageId: page };
  expect((await createPost({}, form(privacy, context))).error).toContain('page posts');
  expect(api).not.toHaveBeenCalled();
  const selected = { replySettings: 'MENTIONED', allowReshare: false } as const;
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({
      ...wire,
      ...selected,
      authorId: null,
      authorPage: { pageId: page },
      audience: 'PUBLIC',
    });
  expect(await createPost({}, form(selected, context))).toEqual({ createdId: post });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
    expectedStatus: 201,
    method: 'POST',
    body: { body: 'Synthetic post', authorPageId: page, ...selected },
  });
});
it('invalid fields/duplicate hidden values never default or attempt a post', async () => {
  for (const value of [
    { replySettings: 'UNKNOWN', allowReshare: false },
    { replySettings: 'NO_ONE', allowReshare: 'false' },
    null,
  ]) {
    expect(checkedPrivacy(value)).toBeNull();
    expect((await createPost({}, form(value))).error).toBeTruthy();
  }
  const duplicate = form(privacy);
  duplicate.append('postPrivacy', JSON.stringify(privacy));
  expect((await createPost({}, duplicate)).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { replySettings: 'EVERYONE' },
  { allowReshare: true },
  { allowReshare: undefined },
  { replySettings: undefined },
])('mismatched restrictive receipt keeps unknown draft and no blind replay', async (delta) => {
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...wire, ...delta });
  const state = await createPost({}, form(privacy));
  expect(state.unconfirmed).toBe(true);
  expect(await createPost(state, form(privacy))).toEqual(state);
  expect(api).toHaveBeenCalledTimes(2);
});
it('explicit restrictive scheduled settings are checked on native scheduled receipt', async () => {
  const scheduledFor = '2040-12-25T12:00:00.000Z';
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce({ ...wire, state: 'SCHEDULED', scheduledFor });
  expect(await createPost({}, form(privacy, { publicationIntent: 'later', scheduledFor }))).toEqual(
    { createdId: post, scheduledFor },
  );
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
    expectedStatus: 201,
    method: 'POST',
    body: { body: 'Synthetic post', audience: 'PRIVATE', ...privacy, scheduledFor },
  });
});
it('owner tab draft persists explicitly selected fields even without text; preserves page-incompatible private choice for review', () => {
  const draft = createDraft('', 'PRIVATE', page, false, '', [], false, null, privacy);
  expect(draft?.privacy).toEqual(privacy);
  const storage = {
    getItem: vi.fn().mockReturnValue(JSON.stringify(draft)),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  };
  expect(saveDraft(storage, 'synthetic', draft)).toBe(true);
  expect(readDraft(storage, 'synthetic')).toEqual({ status: 'ready', draft });
  expect(storage.removeItem).not.toHaveBeenCalled();
  expect(
    checkedDraft({ ...draft, privacy: { replySettings: 'UNKNOWN', allowReshare: true } }),
  ).toBeNull();
});
