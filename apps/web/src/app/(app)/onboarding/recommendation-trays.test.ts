import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import { readPeopleTray, readCommunitiesTray } from './recommendation-trays';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('../settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
const owner = { userId: 'owner', binding: 'session' };
const one = '00000000-0000-4000-8000-000000000001',
  two = '00000000-0000-4000-8000-000000000002',
  three = '00000000-0000-4000-8000-000000000003';
function pick(candidateId: string, domain: 'PEOPLE' | 'COMMUNITIES') {
  return { candidateId, domain, score: 10, reasonCode: 'FALLBACK_POPULAR', explainable: true };
}
const person = {
  userId: one,
  handle: 'fixture-person',
  displayName: 'Fixture person',
  verified: false,
};
function group(id: string) {
  return {
    id,
    slug: 'fixture-community',
    name: 'Fixture community',
    visibility: 'PUBLIC',
    ownerId: one,
    memberCount: 1,
    postCount: 0,
    approvalRequired: false,
    postApprovalRequired: false,
    memberInviteEnabled: true,
    viewerRole: null,
    viewerRequestPending: false,
    viewerBanned: false,
    canRead: true,
    quarantined: false,
    createdAt: '2026-12-26T00:00:00Z',
  };
}
function receipt(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it('distinguishes exact empty recommendation from unavailable or malformed native response', async () => {
  vi.mocked(api).mockImplementationOnce(receipt([]));
  expect(await readPeopleTray(owner)).toEqual({ state: 'empty' });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/recommendations/people?limit=8',
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, undefined, 'unavailable'));
  expect(await readPeopleTray(owner)).toEqual({ state: 'error' });
  vi.mocked(api).mockImplementationOnce(
    receipt(
      [],
      new Headers({ 'content-range': 'bytes 0-99/200', 'content-type': 'application/json' }),
    ),
  );
  expect(await readPeopleTray(owner)).toEqual({ state: 'error' });
});
it('withheld summary is neutral with no identifier or count; real summary failure is not empty', async () => {
  vi.mocked(api)
    .mockImplementationOnce(receipt([pick(one, 'PEOPLE')]))
    .mockImplementationOnce(receipt([]));
  expect(await readPeopleTray(owner)).toEqual({ state: 'withheld' });
  vi.mocked(api)
    .mockImplementationOnce(receipt([pick(one, 'PEOPLE')]))
    .mockRejectedValueOnce(new ApiError(503, undefined, 'unavailable'));
  expect(await readPeopleTray(owner)).toEqual({ state: 'error' });
});
it('projects only fresh visible exact summary and never carries withheld candidate metadata', async () => {
  vi.mocked(api)
    .mockImplementationOnce(receipt([pick(one, 'PEOPLE'), pick(two, 'PEOPLE')]))
    .mockImplementationOnce(receipt([{ ...person, privateProbe: 'do not carry' }]));
  const result = await readPeopleTray(owner);
  expect(result).toEqual({
    state: 'rows',
    partial: false,
    rows: [{ pick: pick(one, 'PEOPLE'), person }],
  });
  expect(JSON.stringify(result)).not.toContain(two);
  expect(JSON.stringify(result)).not.toContain('privateProbe');
  expect(api).toHaveBeenNthCalledWith(
    2,
    `/api/v1/users/summaries?ids=${one},${two}`,
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
});
it('rejects unexpected summary identity or duplicate candidate, never renders guessed names', async () => {
  vi.mocked(api)
    .mockImplementationOnce(receipt([pick(one, 'PEOPLE')]))
    .mockImplementationOnce(receipt([{ ...person, userId: two }]));
  expect(await readPeopleTray(owner)).toEqual({ state: 'error' });
  vi.mocked(api).mockImplementationOnce(receipt([pick(one, 'PEOPLE'), pick(one, 'PEOPLE')]));
  expect(await readPeopleTray(owner)).toEqual({ state: 'error' });
});
it('withholds stale current owner before requests or after completed protected detail', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await readPeopleTray(owner)).toEqual({ state: 'error' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api)
    .mockImplementationOnce(receipt([pick(one, 'PEOPLE')]))
    .mockImplementationOnce(receipt([person]));
  expect(await readPeopleTray(owner)).toEqual({ state: 'error' });
});
it('communities preserves visible row through partial transient failure, excludes authority-withheld rows', async () => {
  vi.mocked(api)
    .mockImplementationOnce(
      receipt([pick(one, 'COMMUNITIES'), pick(two, 'COMMUNITIES'), pick(three, 'COMMUNITIES')]),
    )
    .mockImplementationOnce(receipt({ ...group(one), secret: 'unused' }))
    .mockRejectedValueOnce(new ApiError(404, undefined, 'withheld'))
    .mockRejectedValueOnce(new ApiError(503, undefined, 'unavailable'));
  const result = await readCommunitiesTray(owner);
  expect(result).toMatchObject({
    state: 'rows',
    partial: true,
    rows: [{ pick: pick(one, 'COMMUNITIES'), community: { id: one, name: 'Fixture community' } }],
  });
  expect(JSON.stringify(result)).not.toContain(two);
  expect(JSON.stringify(result)).not.toContain(three);
  expect(JSON.stringify(result)).not.toContain('secret');
});
it('communities does not mistake all unavailable or malformed detail for an empty selection', async () => {
  vi.mocked(api).mockImplementationOnce(receipt([]));
  expect(await readCommunitiesTray(owner)).toEqual({ state: 'empty' });
  vi.mocked(api)
    .mockImplementationOnce(receipt([pick(one, 'COMMUNITIES')]))
    .mockRejectedValueOnce(new ApiError(403, undefined, 'withheld'));
  expect(await readCommunitiesTray(owner)).toEqual({ state: 'withheld' });
  vi.mocked(api)
    .mockImplementationOnce(receipt([pick(one, 'COMMUNITIES')]))
    .mockImplementationOnce(receipt({ ...group(one), canRead: false }));
  expect(await readCommunitiesTray(owner)).toEqual({ state: 'withheld' });
  vi.mocked(api)
    .mockImplementationOnce(receipt([pick(one, 'COMMUNITIES')]))
    .mockImplementationOnce(receipt(group(two)));
  expect(await readCommunitiesTray(owner)).toEqual({ state: 'error' });
});
