import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { editPost } from './post-actions';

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
const postPath = `/api/v1/posts/${id}`;
const viewer = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const own = { userId: viewer };
const unknown = { ok: false, code: 'POST_EDIT_UNCONFIRMED' };

beforeEach(() => vi.resetAllMocks());

it('returns one confirmed edit receipt without embedding any route revalidation', async () => {
  const receipt = {
    id,
    isOwn: true,
    authorId: viewer,
    state: 'PUBLISHED',
    body: 'Revised fixture',
    locationName: 'Pune',
    feeling: 'GRATEFUL',
    entities: [],
    editedAt: '2026-12-25T15:00:00Z',
  };
  vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(receipt);
  expect(
    await editPost(
      id,
      {
        body: ' Revised fixture ',
        location: { name: 'Pune' },
        feeling: 'GRATEFUL',
      },
      viewer,
      'PUBLISHED',
    ),
  ).toEqual({ ok: true, post: receipt });
  expect(api).toHaveBeenNthCalledWith(2, postPath, {
    method: 'PATCH',
    body: { body: 'Revised fixture', location: { name: 'Pune' }, feeling: 'GRATEFUL' },
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('retains explicit clear flags and never sends an extra action', async () => {
  const receipt = {
    id,
    isOwn: true,
    authorId: viewer,
    state: 'PUBLISHED',
    body: 'Unchanged fixture',
    entities: [],
    editedAt: '2026-12-25T15:00:00Z',
  };
  vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(receipt);
  expect(
    await editPost(id, { clearLocation: true, clearFeeling: true }, viewer, 'PUBLISHED'),
  ).toEqual({
    ok: true,
    post: receipt,
  });
  expect(api).toHaveBeenNthCalledWith(2, postPath, {
    method: 'PATCH',
    body: { clearLocation: true, clearFeeling: true },
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps the backend refusal authoritative and does not invalidate any route', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Fixture edit refusal' } }, ''),
    );
  expect(await editPost(id, { body: 'Synthetic change' }, viewer, 'PUBLISHED')).toEqual({
    ok: false,
    error: 'Fixture edit refusal',
    code: 'FORBIDDEN',
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not make an unauthorized or empty edit request', async () => {
  expect((await editPost('not-a-post', { body: 'Synthetic change' }, viewer, 'PUBLISHED')).ok).toBe(
    false,
  );
  expect((await editPost(id, {}, viewer, 'PUBLISHED')).ok).toBe(false);
  expect(api).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

const published = {
  id,
  authorId: viewer,
  isOwn: true,
  state: 'PUBLISHED',
  body: 'Edited',
  entities: [],
  editedAt: '2026-12-25T15:00:00.000123Z',
};
it('supports canonical body normalization while preserving exact latest revision', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ ...published, body: 'Edited\n\nSecond' });
  expect(
    (
      await editPost(
        id,
        { body: ' Edited\n\n\nSecond ' },
        viewer,
        'PUBLISHED',
        '2026-12-25T15:00:00.000122Z',
      )
    ).ok,
  ).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  null,
  {},
  { ...published, authorId: other },
  { ...published, id: other },
  { ...published, body: 'Wrong' },
  { ...published, editedAt: 'invalid' },
  { ...published, editedAt: '2026-12-25T15:00:00.000121Z' },
  { ...published, entities: [null] },
  { ...published, state: 'SCHEDULED' },
])('treats a malformed, stale or contradictory edit receipt as unconfirmed %j', async (bad) => {
  vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
  expect(
    await editPost(id, { body: 'Edited' }, viewer, 'PUBLISHED', '2026-12-25T15:00:00.000122Z'),
  ).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('does not retry an ambiguous transport outcome or write a previous account draft', async () => {
  vi.mocked(api).mockResolvedValueOnce(own).mockRejectedValueOnce(new Error('lost'));
  expect(await editPost(id, { body: 'Edited' }, viewer, 'PUBLISHED')).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await editPost(id, { body: 'Edited' }, viewer, 'PUBLISHED')).toEqual({
    ok: false,
    code: 'POST_EDIT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledTimes(1);
});
it('accepts a real scheduled edit without inventing an edited-at marker', async () => {
  const scheduled = { ...published, state: 'SCHEDULED', editedAt: undefined };
  vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(scheduled);
  expect(await editPost(id, { body: 'Edited' }, viewer, 'SCHEDULED')).toEqual({
    ok: true,
    post: scheduled,
  });
});
it('rejects inconsistent changed or cleared location and feeling', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ ...published, locationName: 'Still here' });
  expect(await editPost(id, { clearLocation: true }, viewer, 'PUBLISHED')).toEqual(unknown);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ ...published, feeling: 'HAPPY' });
  expect(await editPost(id, { feeling: 'GRATEFUL' }, viewer, 'PUBLISHED')).toEqual(unknown);
});

it('accepts the exact own page post without requesting or inventing the hidden personal author', async () => {
  const pageId = '55555555-5555-4555-8555-555555555555';
  const pagePost = {
    ...published,
    authorId: undefined,
    authorPage: { pageId, slug: 'fixture-page', name: 'Fixture Page', verified: false },
  };
  vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(pagePost);
  expect(await editPost(id, { body: 'Edited' }, viewer, 'PUBLISHED', undefined, pageId)).toEqual({
    ok: true,
    post: pagePost,
  });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ ...pagePost, authorPage: { ...pagePost.authorPage, pageId: other } });
  expect(await editPost(id, { body: 'Edited' }, viewer, 'PUBLISHED', undefined, pageId)).toEqual(
    unknown,
  );
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ ...pagePost, authorId: viewer });
  expect(await editPost(id, { body: 'Edited' }, viewer, 'PUBLISHED', undefined, pageId)).toEqual(
    unknown,
  );
});
