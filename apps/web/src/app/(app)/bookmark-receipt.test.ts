import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { savePost, unsavePost } from './bookmark-actions';

vi.mock('@/lib/api', () => ({
  api: vi.fn(),
  ApiError: class extends Error {
    readonly code: string;
    constructor(
      readonly status: number,
      body: { error?: { code?: string; message?: string } } | undefined,
      message: string,
    ) {
      super(body?.error?.message ?? message);
      this.code = body?.error?.code ?? 'UNKNOWN';
    }
  },
}));
const viewer = '00000000-0000-0000-0000-000000000001';
const post = '00000000-0000-0000-0000-000000000002';
const wrong = '00000000-0000-0000-0000-000000000003';
const own = { userId: viewer };
const receipt = {
  postId: post,
  savedAt: '2026-01-01T00:00:00Z',
  created: false,
  collection: 'Learning',
};
const unknown = { ok: false, code: 'BOOKMARK_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());

describe('exact own bookmark receipt', () => {
  it('ordinary save atomically preserves an extant named collection', async () => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(receipt);
    expect(await savePost(post, viewer)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${post}/bookmark`, {
      method: 'PUT',
      body: { preserveExisting: true },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('ordinary save accepts exact created default bookmark with null or omitted collection', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce({ ...receipt, created: true, collection: null });
    expect(await savePost(post, viewer)).toEqual({ ok: true });
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce({ ...receipt, created: true, collection: undefined });
    expect(await savePost(post, viewer)).toEqual({ ok: true });
  });
  it('explicit named collection move keeps legacy behavior and requires exact returned collection', async () => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(receipt);
    expect(await savePost(post, viewer, ' Learning ')).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${post}/bookmark`, {
      method: 'PUT',
      body: { collection: 'Learning' },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
    });
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockResolvedValueOnce({ ...receipt, collection: 'Other' });
    expect(await savePost(post, viewer, 'Learning')).toEqual(unknown);
  });
  it.each([
    null,
    {},
    { ...receipt, postId: wrong },
    { ...receipt, savedAt: 'invalid' },
    { ...receipt, created: true },
    { ...receipt, created: 'false' },
    { ...receipt, collection: '' },
  ])('rejects ambiguous/malformed saved receipt %j', async (bad) => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(bad);
    expect(await savePost(post, viewer)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('does not mutate stale owner or invalid identifier', async () => {
    vi.mocked(api).mockResolvedValueOnce({ userId: wrong });
    expect(await unsavePost(post, viewer)).toEqual({ ok: false, code: 'BOOKMARK_SCOPE_CHANGED' });
    expect(api).toHaveBeenCalledTimes(1);
    expect(await savePost('invalid', viewer)).toEqual({
      ok: false,
      code: 'BOOKMARK_SCOPE_CHANGED',
    });
    expect(api).toHaveBeenCalledTimes(1);
  });
  it('requires exact 204 owner removal and never repeats an ambiguous action', async () => {
    vi.mocked(api).mockResolvedValueOnce(own).mockResolvedValueOnce(undefined);
    expect(await unsavePost(post, viewer)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${post}/bookmark`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce(own).mockRejectedValueOnce(new Error('lost'));
    expect(await unsavePost(post, viewer)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('keeps definite pre-write validation denial distinct from unknown', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(own)
      .mockRejectedValueOnce(
        new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Denied' } }, 'Denied'),
      );
    expect(await savePost(post, viewer)).toEqual({
      ok: false,
      error: 'Denied',
      code: 'VALIDATION_FAILED',
    });
    expect(api).toHaveBeenCalledTimes(2);
  });
});
