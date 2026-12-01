import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { approveJoinRequest, denyJoinRequest } from '../../../communities/community-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const community = '11111111-1111-4111-8111-111111111111';
const request = '22222222-2222-4222-8222-222222222222';
// Keep these as whole routes: the existing web endpoint inventory checks every API literal.
const approveEndpoint = `/api/v1/communities/${community}/join-requests/${request}/approve`;
const denyEndpoint = `/api/v1/communities/${community}/join-requests/${request}/deny`;

beforeEach(() => vi.resetAllMocks());

it('acknowledges the approval independently of document rendering, preserving the exact single write', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await approveJoinRequest(community, request)).toEqual({ ok: true });
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledExactlyOnceWith(approveEndpoint, { method: 'POST' });
});

it('keeps the existing authority/business refusal and does not infer success', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'This action is unavailable.' } }, ''),
  );
  expect(await approveJoinRequest(community, request)).toEqual({
    ok: false,
    code: 'FORBIDDEN',
    error: 'This action is unavailable.',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(approveEndpoint, { method: 'POST' });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('retains denial independently, including moderation note and scoped invalidations', async () => {
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await denyJoinRequest(community, 'fixture', request, '  internal note  ')).toEqual({
    ok: true,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(denyEndpoint, {
    method: 'POST',
    body: { reason: 'internal note' },
  });
  expect(vi.mocked(revalidatePath).mock.calls.map(([path]) => path)).toEqual([
    '/communities',
    '/c/fixture',
    '/c/fixture/moderation',
  ]);
});
