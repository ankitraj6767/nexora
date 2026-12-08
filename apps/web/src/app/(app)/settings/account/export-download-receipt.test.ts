import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { downloadExport } from './account-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({ clearSession: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const action = vi.mocked(api);
const requestId = '0195cbb9-ec7a-7501-b234-2ed90fd4c209';
const password = 'fixture-only-value';
const receipt = {
  requestId,
  url: 'https://exports.invalid/test-archive?fixture=yes',
  urlExpiresAt: '2099-01-01T00:01:00Z',
  archiveExpiresAt: '2099-01-02T00:00:00Z',
  manifestSha256: '0'.repeat(64),
  part: 2,
  partCount: 3,
  partBytes: 1024,
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe('account export download acknowledgement', () => {
  it('returns the exact signed URL for only the requested part without revalidating', async () => {
    action.mockResolvedValueOnce(receipt);
    const result = await downloadExport(requestId, password, 2);
    expect(result).toEqual({
      ok: true,
      url: receipt.url,
      archiveExpiresAt: receipt.archiveExpiresAt,
      manifestSha256: receipt.manifestSha256,
      part: 2,
      partCount: 3,
      partBytes: 1024,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/users/me/export/${requestId}/download?part=2`,
      { method: 'POST', body: { password }, expectedStatus: 200 },
    );
  });

  it('keeps the legacy single-part receipt with null metadata', async () => {
    action.mockResolvedValueOnce({
      ...receipt,
      part: 1,
      partCount: 1,
      partBytes: null,
      manifestSha256: null,
    });
    expect(await downloadExport(requestId, password)).toMatchObject({
      ok: true,
      part: 1,
      partCount: 1,
      partBytes: null,
    });
  });

  it.each([
    undefined,
    { ...receipt, requestId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210' },
    { ...receipt, part: 1 },
    { ...receipt, part: '2' },
    { ...receipt, partCount: 1 },
    { ...receipt, partCount: 10001 },
    { ...receipt, partBytes: -1 },
    { ...receipt, manifestSha256: 'not-a-digest' },
    { ...receipt, archiveExpiresAt: null },
    { ...receipt, urlExpiresAt: '2001-01-01T00:00:00Z' },
    { ...receipt, archiveExpiresAt: '2001-01-01T00:00:00Z' },
    { ...receipt, urlExpiresAt: '2099-02-30T00:00:00Z' },
    { ...receipt, archiveExpiresAt: '2099-01-02' },
    { ...receipt, url: '/unbound-target.zip' },
  ])('rejects a missing or inconsistent receipt without exposing its URL', async (bad) => {
    action.mockResolvedValueOnce(bad);
    expect(await downloadExport(requestId, password, 2)).toEqual({
      ok: false,
      error: 'We could not prepare your download.',
    });
    expect(action).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('refuses a link at its expiry boundary', async () => {
    const now = new Date('2026-12-08T05:31:00Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now.getTime());
    try {
      action.mockResolvedValueOnce({ ...receipt, urlExpiresAt: now.toISOString() });
      expect(await downloadExport(requestId, password, 2)).toEqual({
        ok: false,
        error: 'We could not prepare your download.',
      });
      expect(action).toHaveBeenCalledTimes(1);
      expect(revalidatePath).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps an unexpired archive that expires before its link', async () => {
    action.mockResolvedValueOnce({
      ...receipt,
      urlExpiresAt: '2099-01-03T00:00:00.123456Z',
    });
    expect(await downloadExport(requestId, password, 2)).toMatchObject({
      ok: true,
      url: receipt.url,
      archiveExpiresAt: receipt.archiveExpiresAt,
    });
  });

  it('does not send a password when the archive ID is not a UUID', async () => {
    expect(await downloadExport('unsupported', password, 2)).toMatchObject({ ok: false });
    expect(action).not.toHaveBeenCalled();
  });
});
