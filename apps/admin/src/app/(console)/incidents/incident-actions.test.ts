import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { Incident } from '@/lib/types';
import { openIncident, updateIncident, reloadIncident, type IncidentInput } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const now = '2026-12-25T12:00:00.123456Z',
  newAt = '2026-12-25T13:00:00.123456789Z';
const path = '/api/v1/admin/incidents',
  read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const draft: IncidentInput = {
  title: 'Synthetic internal test incident',
  severity: 'SEV4',
  startedAt: '',
  summary: 'Synthetic fixture only',
  runbookId: 'rb-07',
};
const opened: Incident = {
  id,
  title: draft.title,
  severity: 'SEV4',
  status: 'OPEN',
  startedAt: now,
  summary: draft.summary,
  runbookId: 'RB-07',
  mitigatedAt: null,
  resolvedAt: null,
  createdBy: actor,
  createdAt: now,
  updatedBy: actor,
  updatedAt: now,
};
const mitigated: Incident = {
  ...opened,
  status: 'MITIGATED',
  mitigatedAt: newAt,
  updatedAt: newAt,
  updatedBy: other,
};
beforeEach(() => vi.resetAllMocks());
function preflight(raw: unknown = opened, who = other) {
  vi.mocked(api).mockResolvedValueOnce({ userId: who }).mockResolvedValueOnce(raw);
}
it('exact newly opened incident native201 actor, lifecycle, title/severity/summary/runbook and default server start', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce({ ...opened, internal: 'not returned' });
  const r = await openIncident(draft);
  expect(r.incident).toEqual(opened);
  expect(r.success).toContain('Opened SEV4');
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(2, path, {
    method: 'POST',
    expectedStatus: 201,
    body: { title: draft.title, severity: 'SEV4', summary: draft.summary, runbookId: 'RB-07' },
  });
});
it.each([
  { ...opened, id: 'not-id' },
  { ...opened, title: 'wrong' },
  { ...opened, severity: 'SEV1' },
  { ...opened, summary: null },
  { ...opened, runbookId: null },
  { ...opened, createdBy: other },
  { ...opened, updatedBy: other },
  { ...opened, status: 'MITIGATED', mitigatedAt: newAt },
  { ...opened, startedAt: '2026-12-25T11:59:00Z' },
  { ...opened, createdAt: newAt },
  null,
])('wrong open receipt not confirmed or retried %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(raw);
  const r = await openIncident(draft);
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('edit exact current target native200 mitigation timestamp equals actual actor update time, no minute truncation when untouched', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(mitigated);
  const r = await updateIncident(opened, { ...draft, status: 'MITIGATED' });
  expect(r.incident).toEqual(mitigated);
  expect(api).toHaveBeenNthCalledWith(2, `${path}/${id}`, read);
  expect(api).toHaveBeenNthCalledWith(3, `${path}/${id}`, {
    method: 'PATCH',
    expectedStatus: 200,
    body: {
      title: draft.title,
      severity: 'SEV4',
      status: 'MITIGATED',
      summary: draft.summary,
      runbookId: 'RB-07',
    },
  });
});
it('legitimate no-op preserves previous updater and timestamp, no fictional audit attribution', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(opened);
  expect((await updateIncident(opened, { ...draft, status: 'OPEN' })).incident).toEqual(opened);
  expect(api).toHaveBeenCalledTimes(3);
});
it('resolve preserves original mitigation, then reopen clears both exact timestamps', async () => {
  const resolveAt = '2026-12-25T14:00:00Z',
    reopenAt = '2026-12-25T15:00:00Z';
  const resolved = {
    ...mitigated,
    status: 'RESOLVED',
    resolvedAt: resolveAt,
    updatedAt: resolveAt,
    updatedBy: actor,
  };
  preflight(mitigated, actor);
  vi.mocked(api).mockResolvedValueOnce(resolved);
  expect((await updateIncident(mitigated, { ...draft, status: 'RESOLVED' })).incident).toEqual(
    resolved,
  );
  preflight(resolved, actor);
  vi.mocked(api).mockResolvedValueOnce({
    ...resolved,
    status: 'OPEN',
    mitigatedAt: null,
    resolvedAt: null,
    updatedAt: reopenAt,
  });
  expect(
    (await updateIncident(resolved as Incident, { ...draft, status: 'OPEN' })).incident?.resolvedAt,
  ).toBeNull();
});
it('clear requested summary and runbook are explicit, native receipt must show nulls', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce({
    ...opened,
    summary: null,
    runbookId: null,
    updatedBy: other,
    updatedAt: newAt,
  });
  expect(
    (await updateIncident(opened, { ...draft, summary: '', runbookId: '', status: 'OPEN' }))
      .incident?.runbookId,
  ).toBeNull();
  expect(api).toHaveBeenNthCalledWith(3, `${path}/${id}`, {
    method: 'PATCH',
    expectedStatus: 200,
    body: { title: draft.title, severity: 'SEV4', status: 'OPEN', summary: '', clearRunbook: true },
  });
});
it.each([
  { ...opened, id: other },
  { ...opened, summary: 'new' },
  { ...opened, updatedAt: newAt },
  mitigated,
  null,
])('stale current snapshot prevents mutation %j', async (raw) => {
  preflight(raw);
  const r = await updateIncident(opened, { ...draft, status: 'MITIGATED' });
  expect(r.check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  opened,
  { ...mitigated, id: other },
  { ...mitigated, updatedBy: actor },
  { ...mitigated, mitigatedAt: '2026-12-25T12:30:00Z' },
  { ...mitigated, createdBy: other },
  { ...mitigated, startedAt: '2026-12-25T12:00:00Z' },
  null,
])('wrong update receipt never success or repeat %j', async (raw) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(raw);
  const r = await updateIncident(opened, { ...draft, status: 'MITIGATED' });
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('native validation keeps existing field error and does not replay', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      400,
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Rejected',
          details: [
            {
              field: 'startedAt',
              code: 'AFTER_MITIGATION',
              message: 'The start cannot be after mitigation.',
            },
          ],
        },
      },
      'fixture',
    ),
  );
  const r = await updateIncident(opened, { ...draft, status: 'MITIGATED' });
  expect(r.fieldErrors?.startedAt).toContain('after mitigation');
  expect(r.check).toBeUndefined();
});
it('independent current incident read accepts persisted timestamp precision without attributing prior action', async () => {
  const stored = {
    ...mitigated,
    mitigatedAt: '2026-12-25T13:00:00.123457Z',
    updatedAt: '2026-12-25T13:00:00.123457Z',
  };
  vi.mocked(api).mockResolvedValueOnce(stored);
  const r = await reloadIncident(mitigated);
  expect(r.incident).toEqual(stored);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledExactlyOnceWith(`${path}/${id}`, read);
});
