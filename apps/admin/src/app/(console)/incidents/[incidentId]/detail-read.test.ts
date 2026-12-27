import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedSelectedIncident, readSelectedIncident } from './detail-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000003',
  actor = '00000000-0000-4000-8000-000000000001';
const incident = {
  id,
  title: 'Synthetic incident',
  severity: 'SEV3',
  status: 'OPEN',
  startedAt: '2026-12-27T00:00:00Z',
  createdAt: '2026-12-27T00:00:00Z',
  updatedAt: '2026-12-27T00:00:00Z',
  createdBy: actor,
  updatedBy: actor,
  summary: 'Synthetic incident summary',
  runbookId: null,
  resolvedAt: null,
  mitigatedAt: null,
};
beforeEach(() => vi.resetAllMocks());
it('selected exact native snapshot preserves existing authorized summary and metadata only', () => {
  expect(checkedSelectedIncident({ ...incident, privateFixture: 'omitted' }, id)).toEqual(incident);
  expect(checkedSelectedIncident({ ...incident, id: actor }, id)).toBeNull();
});
it('invalid selected terminal receipts or malformed time never mount editor', () => {
  expect(checkedSelectedIncident({ ...incident, status: 'RESOLVED' }, id)).toBeNull();
  expect(
    checkedSelectedIncident({ ...incident, startedAt: '2026-02-30T00:00:00Z' }, id),
  ).toBeNull();
  expect(checkedSelectedIncident({ ...incident, summary: 'x'.repeat(4001) }, id)).toBeNull();
  expect(checkedSelectedIncident({ ...incident, runbookId: 'invalid' }, id)).toBeNull();
});
it('native exact read selected key, native403/404/unconfirmed distinct and invalid no read', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(incident)
    .mockResolvedValueOnce({ ...incident, id: actor })
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Missing'));
  expect((await readSelectedIncident(id)).status).toBe('ok');
  expect((await readSelectedIncident(id)).status).toBe('error');
  expect((await readSelectedIncident(id)).status).toBe('forbidden');
  expect((await readSelectedIncident(id)).status).toBe('not-found');
  expect((await readSelectedIncident('invalid')).status).toBe('error');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/incidents/' + id, {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenCalledTimes(4);
});
