import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { revokeInvitation } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const id = '00000000-0000-4000-8000-000000000001';
const reason = 'Synthetic withdrawal written reason';
const receipt = { id, status: 'REVOKED', revokedAt: '2026-11-30T12:01:00.054789Z' };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('server invitation withdrawal', () => {
  it('uses the existing authorized DELETE once, returns only the exact terminal receipt, and revalidates', async () => {
    vi.mocked(api).mockResolvedValueOnce({
      ...receipt,
      emailHint: 'synthetic@example.test',
      token: 'synthetic',
    });
    const answer = await revokeInvitation(id, ` ${reason} `);
    expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/admin/staff/invitations/${id}`, {
      method: 'DELETE',
      justification: reason,
    });
    expect(answer.confirmedInvitationRevocation).toMatchObject(receipt);
    expect(typeof answer.confirmedInvitationRevocation?.revokedAtLabel).toBe('string');
    expect(JSON.stringify(answer)).not.toContain('synthetic');
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/staff');
  });

  it('does not claim revoked or replay an ambiguous/mismatched write', async () => {
    vi.mocked(api).mockResolvedValueOnce({ ...receipt, id: 'wrong' });
    const mismatch = await revokeInvitation(id, reason);
    expect(mismatch.invitationRevocationUnconfirmed).toBe(true);
    expect(mismatch.success).toBeUndefined();
    vi.mocked(api).mockRejectedValueOnce(new TypeError('synthetic transport interruption'));
    expect((await revokeInvitation(id, reason)).invitationRevocationUnconfirmed).toBe(true);
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('keeps the existing definitive permission refusal without advancing the row', async () => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
    const answer = await revokeInvitation(id, reason);
    expect(answer.error).toContain('admin:staff:create');
    expect(answer.invitationRevocationUnconfirmed).toBeUndefined();
    expect(answer.confirmedInvitationRevocation).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
