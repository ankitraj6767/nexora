import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { createPost } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const USER = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const PAGE = '00000000-0000-4000-8000-000000000003';
const POST = '00000000-0000-4000-8000-000000000004';
const WHEN = '2027-01-01T12:00:00.000Z';
const profile = { userId: USER, isSelf: true };
const receipt = {
  id: POST,
  isOwn: true,
  authorId: USER,
  body: 'Synthetic private draft',
  audience: 'PRIVATE',
  state: 'PUBLISHED',
};

function form(overrides: Record<string, string | null> = {}) {
  const data = new FormData();
  const fields = {
    body: receipt.body,
    publicationIdentity: 'personal',
    publicationIntent: 'now',
    audience: 'PRIVATE',
    ...overrides,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== null) data.set(key, value);
  }
  return data;
}

beforeEach(() => vi.resetAllMocks());

describe('explicit creator identity, audience and publication intent', () => {
  it.each<Record<string, string | null>>([
    { audience: null },
    { audience: '' },
    { audience: 'UNKNOWN' },
    { audience: 'CUSTOM' },
    { publicationIdentity: null },
    { publicationIdentity: 'page', authorPageId: null },
    { publicationIdentity: 'page', authorPageId: 'invalid' },
    { publicationIdentity: 'personal', authorPageId: PAGE },
    { publicationIntent: null },
    { publicationIntent: 'later', scheduledFor: null },
    { publicationIntent: 'later', scheduledFor: '2027-01-01T12:00' },
    { publicationIntent: 'later', scheduledFor: 'invalid' },
    { publicationIntent: 'now', scheduledFor: WHEN },
    {
      publicationIdentity: 'page',
      authorPageId: PAGE,
      publicationIntent: 'later',
      scheduledFor: WHEN,
    },
  ])('fails closed before doing any read or write (%s)', async (change) => {
    const outcome = await createPost({}, form(change));
    expect(outcome.error).toBeTruthy();
    expect(outcome.createdId).toBeUndefined();
    expect(api).not.toHaveBeenCalled();
  });

  it('requires an authenticated own-profile read before a personal write', async () => {
    vi.mocked(api).mockResolvedValueOnce({ userId: USER, isSelf: false });
    expect((await createPost({}, form())).error).toContain('publishing identity');
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
  });

  it('confirms one personal post only when the actual receipt matches the private audience and identity', async () => {
    vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(receipt);
    expect(await createPost({}, form())).toEqual({ createdId: POST });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me');
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
      method: 'POST',
      body: { body: receipt.body, audience: 'PRIVATE' },
    });
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/content');
  });

  it('keeps legitimate page publication public using the exact selected page, not a personal identity', async () => {
    vi.mocked(api).mockResolvedValueOnce({
      ...receipt,
      authorId: null,
      authorPage: { pageId: PAGE },
      audience: 'PUBLIC',
    });
    expect(await createPost({}, form({ publicationIdentity: 'page', authorPageId: PAGE }))).toEqual(
      { createdId: POST },
    );
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/posts', {
      method: 'POST',
      body: { body: receipt.body, authorPageId: PAGE },
    });
  });

  it('confirms the exact requested scheduled time, not a published post or a guessed local time', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce({
        ...receipt,
        state: 'SCHEDULED',
        scheduledFor: WHEN,
      });
    expect(await createPost({}, form({ publicationIntent: 'later', scheduledFor: WHEN }))).toEqual({
      createdId: POST,
      scheduledFor: WHEN,
    });
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
      method: 'POST',
      body: { body: receipt.body, audience: 'PRIVATE', scheduledFor: WHEN },
    });
    expect(revalidatePath).toHaveBeenNthCalledWith(1, '/content');
    expect(revalidatePath).toHaveBeenNthCalledWith(2, '/content/scheduled');
  });
});

describe('uncertain creator write receipts', () => {
  it.each([
    null,
    { ...receipt, id: 'invalid' },
    { ...receipt, authorId: OTHER },
    { ...receipt, authorPage: { pageId: PAGE } },
    { ...receipt, isOwn: false },
    { ...receipt, audience: 'PUBLIC' },
    { ...receipt, body: 'Another post' },
    { ...receipt, communityId: OTHER },
    { ...receipt, state: 'PENDING_APPROVAL' },
    { ...receipt, state: undefined },
    { ...receipt, scheduledFor: WHEN },
  ])(
    'keeps the draft and requires readback on an unverified personal receipt (%s)',
    async (response) => {
      vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(response);
      const outcome = await createPost({}, form());
      expect(outcome.unconfirmed).toBe(true);
      expect(outcome.createdId).toBeUndefined();
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...receipt, authorId: null, authorPage: { pageId: OTHER }, audience: 'PUBLIC' },
    { ...receipt, authorPage: { pageId: PAGE }, audience: 'PUBLIC' },
    { ...receipt, authorId: null, authorPage: { pageId: PAGE }, audience: 'PRIVATE' },
  ])('does not acknowledge a mismatched page receipt (%s)', async (response) => {
    vi.mocked(api).mockResolvedValueOnce(response);
    const outcome = await createPost({}, form({ publicationIdentity: 'page', authorPageId: PAGE }));
    expect(outcome.unconfirmed).toBe(true);
    expect(outcome.createdId).toBeUndefined();
  });

  it.each([
    receipt,
    { ...receipt, state: 'SCHEDULED', scheduledFor: '2027-01-01T12:15:00.000Z' },
    { ...receipt, state: 'SCHEDULED' },
  ])('does not claim a different or missing scheduled outcome (%s)', async (response) => {
    vi.mocked(api).mockResolvedValueOnce(profile).mockResolvedValueOnce(response);
    const outcome = await createPost({}, form({ publicationIntent: 'later', scheduledFor: WHEN }));
    expect(outcome.unconfirmed).toBe(true);
    expect(outcome.scheduledFor).toBeUndefined();
  });

  it.each([
    new Error('Lost connection'),
    new ApiError(408, undefined, 'Request timeout'),
    new ApiError(503, undefined, 'Transient outage'),
    new ApiError(200, undefined, 'Unexpected receipt status'),
  ])('does not retry a possibly committed write automatically (%s)', async (error) => {
    vi.mocked(api).mockResolvedValueOnce(profile).mockRejectedValueOnce(error);
    const outcome = await createPost({}, form());
    expect(outcome.unconfirmed).toBe(true);
    expect(await createPost(outcome, form())).toEqual(outcome);
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
