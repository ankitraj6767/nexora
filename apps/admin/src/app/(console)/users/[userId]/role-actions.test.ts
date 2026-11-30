import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { grantRole, revokeRole } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const userId = '01234567-89ab-4def-8123-456789abcdef';
const reason = 'Synthetic QA approval';
const raw = {
  grantId: '12345678-1234-1234-1234-123456789abc',
  role: 'MODERATOR',
  grantedBy: '12345678-1234-1234-1234-123456789abc',
  grantedAt: '2026-11-30T13:00:00Z',
  expiresAt: null,
  justification: reason,
  active: true,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the existing staff role actions', () => {
  it('confirms exactly one grant bound to the authorized target route and audit reason', async () => {
    vi.mocked(api).mockResolvedValueOnce(raw);
    const result = await grantRole(userId, 'MODERATOR', '', ` ${reason} `);
    expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/admin/users/${userId}/roles`, {
      method: 'POST',
      body: { role: 'MODERATOR', justification: reason },
      justification: reason,
    });
    expect(result.confirmedRoleChange).toMatchObject({
      userId,
      role: 'MODERATOR',
      grant: { grantId: raw.grantId, active: true, justification: reason },
    });
    expect(result.confirmedRoleChange?.grant?.expiresAt).toBeUndefined();
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/users/${userId}`);
  });

  it('confirms exactly one matching removal and does not alter scope', async () => {
    vi.mocked(api).mockResolvedValueOnce({ role: 'MODERATOR', revoked: true });
    expect((await revokeRole(userId, 'MODERATOR', reason)).confirmedRoleChange).toEqual({
      userId,
      role: 'MODERATOR',
      grant: null,
    });
    expect(api).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/admin/users/${userId}/roles/MODERATOR?reason=${encodeURIComponent(reason)}`,
      { method: 'DELETE', justification: reason },
    );
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/users/${userId}`);
  });

  it('does not claim success, revalidate, or replay mismatched or interrupted results', async () => {
    vi.mocked(api).mockResolvedValueOnce({ ...raw, role: 'ADMIN' });
    const mismatch = await grantRole(userId, 'MODERATOR', '', reason);
    expect(mismatch.roleChangeUnconfirmed).toBe(true);
    expect(mismatch.success).toBeUndefined();
    vi.mocked(api).mockResolvedValueOnce({ role: 'MODERATOR', revoked: false });
    const notRemoved = await revokeRole(userId, 'MODERATOR', reason);
    expect(notRemoved.roleChangeUnconfirmed).toBe(true);
    expect(notRemoved.success).toBeUndefined();
    vi.mocked(api).mockRejectedValueOnce(new TypeError('synthetic reply lost'));
    expect((await revokeRole(userId, 'MODERATOR', reason)).roleChangeUnconfirmed).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('preserves definitive step-up and denial instead of treating refusal as a role change', async () => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'STEP_UP_REQUIRED', message: 'Step up' } }, ''),
    );
    const required = await grantRole(userId, 'MODERATOR', '', reason);
    expect(required.needsStepUp).toBe(true);
    expect(required.confirmedRoleChange).toBeUndefined();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
    const denied = await revokeRole(userId, 'MODERATOR', reason);
    expect(denied.error).toContain('admin:role:revoke');
    expect(denied.roleChangeUnconfirmed).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
