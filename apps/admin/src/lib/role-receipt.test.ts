import { describe, expect, it } from 'vitest';
import {
  adoptRoleSnapshot,
  checkedGrant,
  checkedRevocation,
  recordRoleChange,
  visibleRoleGrants,
  type RoleView,
} from './role-receipt';
import type { RoleGrant } from './types';

const account = 'current-account';
const reason = 'Audited synthetic verification';
const actor = '12345678-1234-1234-1234-123456789abc';
const moderator: RoleGrant = {
  grantId: '12345678-1234-1234-1234-123456789abc',
  role: 'MODERATOR',
  grantedAt: '2026-11-30T12:00:00.930563Z',
  grantedBy: actor,
  justification: reason,
  active: true,
};
const implicit: RoleGrant = { ...moderator, grantId: 'implicit-id', role: 'USER' };
const original: readonly RoleGrant[] = [implicit];
const fresh = () => [moderator, implicit];
const initial: RoleView = { userId: account, changes: {} };
const grant = { userId: account, role: 'MODERATOR', grant: moderator } as const;
const revoke = { ...grant, grant: null };

describe('the audited role write receipt', () => {
  it('accepts only the exact active grant, justification and expiry from the bound role route', () => {
    const instant = '2026-12-02T23:59:59.000Z';
    expect(checkedGrant({ ...moderator, expiresAt: null }, 'MODERATOR', reason, undefined)).toEqual(
      moderator,
    );
    expect(
      checkedGrant(
        { ...moderator, expiresAt: '2026-12-02T23:59:59Z' },
        'MODERATOR',
        reason,
        instant,
      )?.expiresAt,
    ).toBe('2026-12-02T23:59:59Z');
    for (const bad of [
      null,
      undefined,
      {},
      { ...moderator, role: 'ADMIN' },
      { ...moderator, active: 'true' },
      { ...moderator, justification: 'other reason' },
      { ...moderator, grantedBy: 'not-a-uuid' },
      { ...moderator, grantedAt: 'December 4' },
      { ...moderator, grantId: 'not-a-uuid' },
      { ...moderator, expiresAt: instant },
    ]) {
      expect(checkedGrant(bad, 'MODERATOR', reason, undefined)).toBeNull();
    }
    expect(
      checkedGrant(
        { ...moderator, expiresAt: '2026-12-02T23:59:59.000001Z' },
        'MODERATOR',
        reason,
        instant,
      ),
    ).toBeNull();
  });

  it('accepts only an explicit successful revocation for the requested role', () => {
    expect(checkedRevocation({ role: 'MODERATOR', revoked: true }, 'MODERATOR')).toBe(true);
    for (const bad of [
      undefined,
      null,
      {},
      { role: 'ADMIN', revoked: true },
      { role: 'MODERATOR', revoked: false },
      { role: 'MODERATOR', revoked: 'true' },
    ]) {
      expect(checkedRevocation(bad, 'MODERATOR')).toBe(false);
    }
  });
});

describe('the mounted role list after a confirmed write', () => {
  it('shows the acknowledged grant even while the server component still holds the original list', () => {
    const view = recordRoleChange(initial, account, 'MODERATOR', grant, original);
    expect(visibleRoleGrants(original, account, view)).toEqual(fresh());
    expect(visibleRoleGrants(fresh(), account, view)).toEqual(fresh());
    const adopted = adoptRoleSnapshot(view, account, fresh());
    // Do not resurrect a receipt after the canonical list has observed it and later removes it.
    expect(visibleRoleGrants(original, account, adopted)).toEqual(original);
    expect(visibleRoleGrants(original, 'other-account', view)).toEqual(original);
    expect(recordRoleChange(initial, 'other-account', 'MODERATOR', grant, original)).toBe(initial);
    expect(recordRoleChange(initial, account, 'ADMIN', grant, original)).toBe(initial);
  });

  it('never restores the stale disclosure after an acknowledged revoke, retaining unrelated roles', () => {
    const view = recordRoleChange(initial, account, 'MODERATOR', grant, original);
    const removed = recordRoleChange(
      view,
      account,
      'MODERATOR',
      revoke,
      fresh(),
      moderator.grantId,
    );
    expect(visibleRoleGrants(fresh(), account, removed)).toEqual(original);
    expect(
      visibleRoleGrants(fresh(), account, adoptRoleSnapshot(removed, account, original)),
    ).toEqual(original);
    const reissued: RoleGrant = { ...moderator, grantId: 'different-id' };
    const explicitlyRegranted = recordRoleChange(
      removed,
      account,
      'MODERATOR',
      { ...grant, grant: reissued },
      original,
    );
    expect(visibleRoleGrants(fresh(), account, explicitlyRegranted)).toEqual([reissued, implicit]);
    const observed = adoptRoleSnapshot(explicitlyRegranted, account, [reissued, implicit]);
    expect(visibleRoleGrants(fresh(), account, observed)).toEqual(original);
  });
});
