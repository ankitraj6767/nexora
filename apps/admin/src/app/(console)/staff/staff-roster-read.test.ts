import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedStaffRoster, readStaffRoster } from './staff-roster-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001',
  other = '00000000-0000-4000-8000-000000000002';
const at = '2026-12-27T12:00:00Z';
const grant = {
  grantId: '00000000-0000-4000-8000-000000000003',
  role: 'CREATOR',
  active: true,
  grantedAt: at,
};
const lapsed = {
  grantId: '00000000-0000-4000-8000-000000000004',
  role: 'MODERATOR',
  active: false,
  grantedAt: at,
  expiresAt: at,
};
const member = {
  userId: id,
  handle: 'synthetic_creator',
  displayName: 'Synthetic creator',
  state: 'ACTIVE',
  grants: [grant],
};
beforeEach(() => vi.clearAllMocks());
it('preserves genuine non-USER product and lapsed grants, not a fabricated live staff class', () => {
  expect(
    checkedStaffRoster([
      member,
      { ...member, userId: other, handle: 'synthetic_other', grants: [lapsed] },
    ]),
  ).toMatchObject([
    member,
    { ...member, userId: other, handle: 'synthetic_other', grants: [lapsed] },
  ]);
  expect(checkedStaffRoster([])).toEqual([]);
});
it('projects only roster metadata and required grant display fields, not contact or justification', () => {
  const raw = {
    ...member,
    email: 'private@example.invalid',
    grants: [{ ...grant, grantedBy: other, justification: 'Synthetic private rationale' }],
  };
  const result = checkedStaffRoster([raw]);
  expect(result).not.toBeNull();
  expect(JSON.stringify(result)).not.toContain('private');
  expect(result?.[0]?.grants[0]?.grantedBy).toBeUndefined();
});
it.each([
  { ...member, userId: 'bad' },
  { ...member, state: 'UNKNOWN' },
  { ...member, grants: [] },
  { ...member, grants: undefined },
  { ...member, grants: [{ ...grant, role: 'USER' }] },
  { ...member, grants: [{ ...grant, active: 'true' }] },
  { ...member, grants: [grant, grant] },
])('rejects inconsistent selected roster member %s', (raw) =>
  expect(checkedStaffRoster([raw])).toBeNull(),
);
it('rejects duplicate account identity rather than enabling duplicate controls', () => {
  expect(checkedStaffRoster([member, member])).toBeNull();
});
it('requires exact native200 and distinct 403/unavailable; no actual reads', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([member])
    .mockResolvedValueOnce({ items: [member] })
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'));
  expect(await readStaffRoster()).toMatchObject({ status: 'ok', data: [member] });
  expect(api).toHaveBeenCalledWith('/api/v1/admin/staff', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(await readStaffRoster()).toMatchObject({ status: 'error' });
  expect(await readStaffRoster()).toEqual({ status: 'forbidden' });
  expect(await readStaffRoster()).toMatchObject({ status: 'error' });
});
