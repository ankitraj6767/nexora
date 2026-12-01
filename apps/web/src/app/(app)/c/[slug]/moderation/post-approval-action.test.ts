import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { approveCommunityPost, rejectCommunityPost } from '../../../communities/community-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const community = '11111111-1111-4111-8111-111111111111';
const post = '22222222-2222-4222-8222-222222222222';
const slug = 'fixture';
const approve = `/api/v1/posts/community/${community}/pending/${post}/approve`;
const reject = `/api/v1/posts/community/${community}/pending/${post}/reject`;

beforeEach(() => vi.resetAllMocks());

it('acknowledges the exact approval without attaching a revalidated page to its receipt', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await approveCommunityPost(community, slug, post)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith(approve, { method: 'POST' });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not fabricate an approval receipt or invalidate after an existing denial', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Action refused.' } }, ''),
  );
  expect(await approveCommunityPost(community, slug, post)).toEqual({
    ok: false,
    code: 'FORBIDDEN',
    error: 'Action refused.',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(approve, { method: 'POST' });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps the separately confirmed rejection and its prior invalidations unchanged', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await rejectCommunityPost(community, slug, post)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith(reject, { method: 'POST' });
  expect(vi.mocked(revalidatePath).mock.calls.map(([path]) => path)).toEqual([
    '/communities',
    '/c/fixture',
    '/c/fixture/moderation',
  ]);
});
