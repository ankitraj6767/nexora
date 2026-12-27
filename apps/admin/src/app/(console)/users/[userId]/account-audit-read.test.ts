import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedAccountAudit, readAccountAudit } from './account-audit-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const userId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const row = {
  id: '00000000-0000-4000-8000-000000000004',
  occurredAt: '2026-12-27T12:00:00.123456789Z',
  actorId,
  targetUserId: userId,
  action: 'admin.staff.disabled',
  outcome: 'DENIED',
  justification: 'Synthetic review',
};
beforeEach(() => vi.clearAllMocks());
it('keeps exact selected account metadata and native outcome, removes excess private fields', () => {
  const raw = {
    ...row,
    actorRoles: ['ADMIN'],
    targetId: userId,
    beforeState: { contact: 'synthetic withheld' },
    afterState: { session: 'synthetic withheld' },
  };
  const projection = checkedAccountAudit([raw], userId);
  expect(projection).toEqual([
    {
      id: row.id,
      occurredAt: row.occurredAt,
      actorId,
      action: row.action,
      outcome: row.outcome,
      justification: row.justification,
    },
  ]);
  expect(JSON.stringify(projection)).not.toContain('synthetic withheld');
  expect(checkedAccountAudit([], userId)).toEqual([]);
});
it('accepts all actual native outcomes and exact database ordering including nanosecond/UUID ties', () => {
  const older = { ...row, id: '00000000-0000-4000-8000-000000000003', outcome: 'ALLOWED' };
  const oldest = {
    ...row,
    id: '00000000-0000-4000-8000-000000000005',
    occurredAt: '2026-12-27T12:00:00.123456788Z',
    outcome: 'FAILED',
  };
  expect(checkedAccountAudit([row, older, oldest], userId)).toHaveLength(3);
  expect(checkedAccountAudit([older, row], userId)).toBeNull();
  expect(checkedAccountAudit([oldest, row], userId)).toBeNull();
  expect(checkedAccountAudit([row, row], userId)).toBeNull();
});
it.each([
  { ...row, targetUserId: actorId },
  { ...row, targetUserId: undefined },
  { ...row, actorId: 'bad' },
  { ...row, outcome: 'SUCCESS' },
  { ...row, occurredAt: '2026-02-31T12:00:00Z' },
  { ...row, action: 'not a native audit key' },
  { ...row, justification: 123 },
])('rejects malformed selected-account audit row %s', (raw) =>
  expect(checkedAccountAudit([raw], userId)).toBeNull(),
);
it('rejects over-limit receipt rather than truncating a possibly mismatched selected page', () => {
  const tooMany = Array.from({ length: 21 }, (_, index) => ({
    ...row,
    id: '00000000-0000-4000-8000-' + String(100 - index).padStart(12, '0'),
  }));
  expect(checkedAccountAudit(tooMany, userId)).toBeNull();
});
it('requires exact native200/selected subject and independent denial/unavailability', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([{ ...row, targetUserId: actorId }])
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'));
  expect(await readAccountAudit(userId)).toMatchObject({
    status: 'ok',
    data: [{ id: row.id, outcome: 'DENIED' }],
  });
  expect(api).toHaveBeenCalledWith('/api/v1/admin/audit?targetUserId=' + userId + '&limit=20', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(await readAccountAudit(userId)).toMatchObject({ status: 'error' });
  expect(await readAccountAudit(userId)).toEqual({ status: 'forbidden' });
  expect(await readAccountAudit(userId)).toMatchObject({ status: 'error' });
  expect(await readAccountAudit('bad')).toMatchObject({ status: 'error' });
  expect(api).toHaveBeenCalledTimes(4);
});
