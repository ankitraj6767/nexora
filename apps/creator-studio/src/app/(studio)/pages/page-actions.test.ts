import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  createPage,
  checkCreatedPage,
  updatePage,
  setPageState,
  requestVerification,
} from './actions';
import { managedPage } from './page-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const requested = {
  slug: 'synthetic-page',
  name: 'Synthetic page',
  category: 'Creator',
  description: 'Synthetic description',
};
const raw = {
  ...requested,
  id,
  ownerUserId: owner,
  viewerRole: 'ADMIN',
  state: 'DRAFT',
  contactEmail: 'fixture@example.test',
  contactPhone: '+1234567890',
  websiteUrl: 'https://example.test',
};
const base = managedPage(raw)!;
const published = { ...raw, state: 'PUBLISHED' };
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
beforeEach(() => vi.resetAllMocks());
function actor() {
  return vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: true });
}
it('creates exact own draft founder ADMIN, no unverified redirect', async () => {
  actor().mockResolvedValueOnce(raw);
  expect(await createPage(requested)).toEqual({ saved: base });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    ['/api/v1/pages', { method: 'POST', body: requested, expectedStatus: 201 }],
  ]);
});
it.each([
  { ...raw, ownerUserId: other },
  { ...raw, state: 'PUBLISHED' },
  { ...raw, viewerRole: 'EDITOR' },
  { ...raw, id: 'bad' },
  { ...raw, slug: 'different' },
  null,
])('rejects mismatched creation receipt %j', async (response) => {
  actor().mockResolvedValueOnce(response);
  expect((await createPage(requested)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('ambiguous create resolves only exact own unique draft through by-slug GET', async () => {
  actor().mockRejectedValueOnce(Error('transport'));
  expect((await createPage(requested)).check).toBe(true);
  actor().mockResolvedValueOnce(raw);
  expect(await checkCreatedPage(requested)).toEqual({ saved: base });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/pages/by-slug/synthetic-page', read);
  expect(vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1);
});
it('edits only dirty fields, preserving omitted contact fields and exact receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ ...raw, name: 'Revised' });
  expect((await updatePage(base, { ...base.values, name: ' Revised ' })).saved?.values.name).toBe(
    'Revised',
  );
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { name: 'Revised' },
    expectedStatus: 200,
  });
});
it('rejects stale page/role, malformed missing fields and inaccurate edit receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ ...raw, viewerRole: 'EDITOR' })
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ ...raw, name: 'Other' });
  expect((await updatePage(base, { ...base.values, name: 'Revised' })).check).toBe(true);
  expect((await updatePage(base, { ...base.values, name: 'Revised' })).check).toBe(true);
  expect(await updatePage(base, { ...base.values, contactEmail: undefined! })).toHaveProperty(
    'error',
  );
  expect(api).toHaveBeenCalledTimes(3);
});
it('publishes exact page only in current expected state, confirms 200 exact state', async () => {
  vi.mocked(api).mockResolvedValueOnce(raw).mockResolvedValueOnce(published);
  expect((await setPageState(base, 'PUBLISHED')).saved?.state).toBe('PUBLISHED');
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${id}/state`, {
    method: 'POST',
    body: { state: 'PUBLISHED' },
    expectedStatus: 200,
  });
});
it('rejects stale state and invalid transition without publication write', async () => {
  vi.mocked(api).mockResolvedValueOnce(published);
  expect((await setPageState(base, 'PUBLISHED')).check).toBe(true);
  expect(await setPageState(base, 'UNPUBLISHED')).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(1);
});
it('verification never truncates evidence, requires own published role and exact request identity/status', async () => {
  expect(
    await requestVerification(id, Array.from({ length: 11 }, (_, i) => String(i)).join('\n')),
  ).toHaveProperty('error');
  expect(await requestVerification(id, 'x'.repeat(501))).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
  actor()
    .mockResolvedValueOnce(published)
    .mockResolvedValueOnce({
      id: other,
      pageId: id,
      requestedBy: owner,
      state: 'PENDING',
      createdAt: '2026-12-25T00:00:00Z',
    });
  expect(await requestVerification(id, ' first \n second ')).toEqual({ requestId: other });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/pages/${id}/verification`, {
    method: 'POST',
    body: { evidence: ['first', 'second'] },
    expectedStatus: 201,
  });
});
it('verification ambiguous/no exact request identity never reports submitted or replays', async () => {
  actor()
    .mockResolvedValueOnce(published)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'unknown'));
  const result = await requestVerification(id, 'one');
  expect(result.check).toBe(true);
  expect(result.requestId).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
