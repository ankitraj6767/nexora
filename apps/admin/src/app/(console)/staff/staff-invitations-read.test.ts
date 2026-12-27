import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedStaffInvitations, readStaffInvitations } from './staff-invitations-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001',
  recipient = '00000000-0000-4000-8000-000000000002';
const pending = {
  id: '00000000-0000-4000-8000-000000000003',
  emailHint: 's•••@example.invalid',
  role: 'MODERATOR',
  invitedBy: actor,
  justification: 'Synthetic invitation reason',
  status: 'PENDING',
  createdAt: '2026-12-20T12:00:00.123456Z',
  expiresAt: '2026-12-27T12:00:00.123456Z',
};
const expired = { ...pending, id: '00000000-0000-4000-8000-000000000002', status: 'EXPIRED' };
const accepted = {
  ...pending,
  status: 'ACCEPTED',
  acceptedAt: '2026-12-21T12:00:00Z',
  acceptedUserId: recipient,
};
const approval = {
  ...accepted,
  role: 'TRUST_SAFETY_ADMIN',
  approvalId: '00000000-0000-4000-8000-000000000004',
};
const revoked = { ...pending, status: 'REVOKED', revokedAt: '2026-12-28T12:00:00Z' };
beforeEach(() => vi.clearAllMocks());
it('accepts actual native states, PENDING filter includes server-derived EXPIRED and genuine empty', () => {
  expect(checkedStaffInvitations([pending, expired], 'PENDING')).toEqual([pending, expired]);
  expect(checkedStaffInvitations([accepted], 'ACCEPTED')).toEqual([accepted]);
  expect(checkedStaffInvitations([approval], 'ACCEPTED')).toEqual([approval]);
  expect(checkedStaffInvitations([revoked], 'REVOKED')).toEqual([revoked]);
  expect(checkedStaffInvitations([])).toEqual([]);
});
it('projects only masked native hint and allowed metadata, no raw email/token extras', () => {
  const result = checkedStaffInvitations([
    {
      ...pending,
      email: 'synthetic_full@example.invalid',
      token: 'synthetic withheld',
      tokenHash: 'synthetic withheld',
    },
  ]);
  expect(result).toEqual([pending]);
  expect(JSON.stringify(result)).not.toContain('synthetic withheld');
  expect(
    checkedStaffInvitations([{ ...pending, emailHint: 's•••@' + 'x'.repeat(75) }]),
  ).not.toBeNull();
});
it.each([
  [{ ...pending, emailHint: 'synthetic_full@example.invalid' }, 'unmasked address'],
  [{ ...pending, emailHint: 'ss•••@example.invalid' }, 'wrong mask'],
  [{ ...pending, role: 'USER' }, 'nonstaff role'],
  [{ ...pending, role: 'SUPER_ADMIN' }, 'break glass not invitable'],
  [{ ...pending, status: 'UNKNOWN' }, 'unknown status'],
  [{ ...pending, expiresAt: '2026-12-28T12:00:00.123456Z' }, 'wrong link TTL'],
  [{ ...pending, createdAt: '2026-02-31T12:00:00Z' }, 'invalid instant'],
  [{ ...pending, acceptedAt: accepted.acceptedAt }, 'pending with acceptance'],
  [{ ...pending, approvalId: approval.approvalId }, 'pending with approval'],
  [{ ...accepted, acceptedUserId: actor }, 'self-acceptance impossible'],
  [{ ...accepted, acceptedUserId: undefined }, 'missing recipient'],
  [{ ...accepted, acceptedAt: '2026-12-28T12:00:00Z' }, 'accepted after link expiry'],
  [{ ...accepted, grantExpiresAt: '2026-12-20T18:00:00Z' }, 'accepted after grant expiry'],
  [
    { ...accepted, approvalId: approval.approvalId },
    'ordinary accepted role with unexpected approval',
  ],
  [{ ...approval, approvalId: undefined }, 'severe accepted role without approval'],
  [{ ...revoked, revokedAt: undefined }, 'unconfirmed terminal revocation'],
  [{ ...revoked, acceptedUserId: recipient }, 'revoked with recipient'],
] as const)('rejects malformed invitation %s %s', (raw, label) =>
  expect(checkedStaffInvitations([raw]), label).toBeNull(),
);
it('rejects wrong filter, duplicate or ascending rows and oversized native receipt', () => {
  expect(checkedStaffInvitations([accepted], 'PENDING')).toBeNull();
  expect(checkedStaffInvitations([pending], 'REVOKED')).toBeNull();
  expect(checkedStaffInvitations([expired, pending])).toBeNull();
  expect(checkedStaffInvitations([pending, pending])).toBeNull();
  const rows = Array.from({ length: 101 }, (_, i) => ({
    ...pending,
    id: '00000000-0000-4000-8000-' + String(1000 - i).padStart(12, '0'),
  }));
  expect(checkedStaffInvitations(rows)).toBeNull();
});
it('exact native200 current filter, wrong receipt/denied/outage distinct', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([pending, expired])
    .mockResolvedValueOnce([accepted])
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'));
  expect(await readStaffInvitations('PENDING')).toEqual({ status: 'ok', data: [pending, expired] });
  expect(api).toHaveBeenCalledWith('/api/v1/admin/staff/invitations?status=PENDING', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(await readStaffInvitations('PENDING')).toMatchObject({ status: 'error' });
  expect(await readStaffInvitations()).toEqual({ status: 'forbidden' });
  expect(await readStaffInvitations()).toMatchObject({ status: 'error' });
});
