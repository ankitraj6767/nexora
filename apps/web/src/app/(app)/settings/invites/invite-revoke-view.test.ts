import { expect, it } from 'vitest';
import type { InviteView } from '@/lib/types';
import { inviteRowAfterRevoke } from './invite-revoke-view';

const row = {
  id: '00000000-0000-4000-8000-000000000001',
  status: 'ACTIVE',
  createdAt: '2026-12-07T10:00:00Z',
  useCount: 0,
  expiresAt: '2026-12-14T10:00:00Z',
} satisfies InviteView;

it('keeps showing the exact irrevocable confirmation when a minted list is stale', () => {
  const confirmation = new Set([row.id]);
  expect(inviteRowAfterRevoke(row, confirmation)).toEqual({ ...row, status: 'REVOKED' });
  expect(row.status).toBe('ACTIVE');
});

it('leaves other rows and the server-owned revocation time untouched', () => {
  const other = { ...row, id: '00000000-0000-4000-8000-000000000002' };
  const canonical: InviteView = { ...row, status: 'REVOKED', revokedAt: '2026-12-07T10:11:20Z' };
  expect(inviteRowAfterRevoke(row, new Set())).toBe(row);
  expect(inviteRowAfterRevoke(other, new Set([row.id]))).toBe(other);
  expect(inviteRowAfterRevoke(canonical, new Set([row.id]))).toBe(canonical);
});
