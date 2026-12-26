import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { setPostArchived } from './post-actions';
import { deletePost } from '../(public)/p/[postId]/comment-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/people', () => ({ hydratePeople: vi.fn(), personName: vi.fn() }));
vi.mock('@/lib/conversations', () => ({ conversationTitle: vi.fn(), isIncomingRequest: vi.fn() }));
vi.mock('@/lib/seo', () => ({ absoluteUrl: vi.fn() }));
vi.mock('../(app)/messages/messaging-actions', () => ({ sendMessage: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));

const id = '11111111-1111-4111-8111-111111111111';
const viewer = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const pageId = '44444444-4444-4444-8444-444444444444';
const own = { userId: viewer };
const post = {
  id,
  authorId: viewer,
  isOwn: true,
  state: 'PUBLISHED',
  archivedAt: '2026-12-25T12:00:00Z',
};
const pagePost = {
  ...post,
  authorId: undefined,
  authorPage: { pageId, slug: 'fixture', name: 'Fixture', verified: false },
};
const unknown = { ok: false, code: 'POST_LIFECYCLE_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());

describe('exact own post lifecycle receipts', () => {
  it('requires the current author and exact 200 archive receipt without competing RSC revalidation', async () => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(post);
    expect(await setPostArchived(id, true, viewer)).toEqual({ ok: true, post });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${id}/archive`, {
      method: 'PUT',
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it('restores only an exact unarchived receipt, not a community moderation removal', async () => {
    const restored = { ...post, archivedAt: undefined };
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(restored);
    expect(await setPostArchived(id, false, viewer)).toEqual({ ok: true, post: restored });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${id}/archive`, {
      method: 'DELETE',
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce({ ...restored, communityRemoval: { reason: 'RULE_VIOLATION' } });
    expect(await setPostArchived(id, false, viewer)).toEqual(unknown);
  });
  it('accepts an exact current page-author receipt without revealing personal author id', async () => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(pagePost);
    expect(await setPostArchived(id, true, viewer, pageId)).toEqual({ ok: true, post: pagePost });
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce({
        ...pagePost,
        authorPage: { ...pagePost.authorPage, pageId: other },
      });
    expect(await setPostArchived(id, true, viewer, pageId)).toEqual(unknown);
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(pagePost);
    expect(await setPostArchived(id, true, viewer)).toEqual(unknown);
  });
  it.each([
    null,
    {},
    { ...post, id: other },
    { ...post, authorId: other },
    { ...post, isOwn: false },
    { ...post, archivedAt: undefined },
    { ...post, archivedAt: 'bad' },
  ])('locks malformed or contradictory archive response %j', async (bad) => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await setPostArchived(id, true, viewer)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('does not mutate a previous account draft', async () => {
    vi.mocked(api).mockResolvedValueOnce({ userId: other });
    expect(await setPostArchived(id, true, viewer)).toEqual({
      ok: false,
      code: 'POST_LIFECYCLE_SCOPE_CHANGED',
    });
    expect(api).toHaveBeenCalledTimes(1);
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce({ userId: other });
    expect(await deletePost(id, viewer)).toEqual({
      ok: false,
      code: 'POST_LIFECYCLE_SCOPE_CHANGED',
    });
    expect(api).toHaveBeenCalledTimes(1);
  });
  it('requires exact irreversible DELETE204 and never automatically repeats a lost response', async () => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(undefined);
    expect(await deletePost(id, viewer)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${id}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce(own).mockRejectedValueOnce(new Error('lost'));
    expect(await deletePost(id, viewer)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('keeps definitive moderation refusal distinct from uncertain write', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(
        new ApiError(
          403,
          { error: { code: 'FORBIDDEN', message: 'This post cannot be restored.' } },
          'Denied',
        ),
      );
    expect(await setPostArchived(id, false, viewer)).toEqual({
      ok: false,
      code: 'FORBIDDEN',
      error: 'This post cannot be restored.',
    });
    expect(api).toHaveBeenCalledTimes(2);
  });
});
