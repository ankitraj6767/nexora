import { describe, expect, it } from 'vitest';
import {
  invitationRevocation,
  mergeInvitationRevocations,
  type InvitationRevocation,
} from './invitation-receipt';
import type { StaffInvitation } from './types';

const pending: StaffInvitation = {
  id: '00000000-0000-4000-8000-000000000001',
  emailHint: 'p•••@example.test',
  role: 'SUPPORT',
  invitedBy: '00000000-0000-4000-8000-000000000002',
  justification: 'Synthetic staff invitation',
  status: 'PENDING',
  createdAt: '2026-11-30T12:00:00Z',
  expiresAt: '2026-12-03T12:00:00Z',
};
const receipt: InvitationRevocation = {
  id: pending.id,
  status: 'REVOKED',
  revokedAt: '2026-11-30T12:01:00.123456Z',
};
const receipts = new Map([[pending.id, receipt]]);

describe('staff invitation revocation receipt', () => {
  it('accepts only the exact terminal record and returns no private address, note or token', () => {
    expect(
      invitationRevocation({ ...pending, ...receipt, token: 'synthetic' }, pending.id),
    ).toEqual(receipt);
    expect(invitationRevocation(receipt, 'different')).toBeNull();
    for (const bad of [
      null,
      {},
      pending,
      { ...receipt, revokedAt: 'yesterday' },
      { ...receipt, revokedAt: null },
    ]) {
      expect(invitationRevocation(bad, pending.id)).toBeNull();
    }
  });

  it('reconciles one still-pending stale row immediately, without suppressing another identical mask', () => {
    const different = { ...pending, id: 'different' };
    const stale = [pending, different];
    expect(mergeInvitationRevocations(stale, 'PENDING', receipts)).toEqual([different]);
    expect(mergeInvitationRevocations(stale, undefined, receipts)).toEqual([
      { ...pending, ...receipt },
      different,
    ]);
    expect(mergeInvitationRevocations(stale, 'PENDING', new Map())).toEqual(stale);
  });

  it('does not inject rows into another filter or overwrite a fresh authoritative result', () => {
    const fresh = { ...pending, ...receipt };
    const accepted: StaffInvitation = { ...pending, status: 'ACCEPTED' };
    expect(mergeInvitationRevocations([], 'REVOKED', receipts)).toEqual([]);
    expect(mergeInvitationRevocations([fresh], 'REVOKED', receipts)[0]).toBe(fresh);
    expect(mergeInvitationRevocations([accepted], undefined, receipts)[0]).toBe(accepted);
    expect(mergeInvitationRevocations([pending], 'PENDING', new Map([['other', receipt]]))).toEqual(
      [pending],
    );
  });
});
