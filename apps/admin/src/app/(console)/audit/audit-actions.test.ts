import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { verifyChain } from './actions';
import type { ChainVerification, SealCheck } from '@/lib/types';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const baseline: ChainVerification = {
  intact: true,
  rowsChecked: 4,
  shardsChecked: 1,
  breaks: [],
  headProtected: false,
  archiveEnabled: false,
  archiveCrossChecked: false,
  seals: [],
};
const seal: SealCheck = {
  shardKey: 0,
  status: 'OK',
  sealsChecked: 1,
  lastSealIndex: 1,
  lastSealedSeq: 3,
  dbTipSeq: 4,
  unsealedRows: 1,
  archiveChecked: true,
  detail: 'Synthetic matched seal',
};
beforeEach(() => vi.resetAllMocks());
it('only exact audited native200 POST, never automatic replay, complete current receipt', async () => {
  vi.mocked(api).mockResolvedValue(baseline);
  expect(await verifyChain()).toEqual({ verification: baseline });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/audit/verify', {
    method: 'POST',
    cache: 'no-store',
    expectedStatus: 200,
    noRetry: true,
  });
});
it('independent sealed prefix with unsealed tail is retained, no false full protection', async () => {
  const result = {
    ...baseline,
    headProtected: true,
    archiveEnabled: true,
    archiveCrossChecked: true,
    seals: [seal],
  };
  vi.mocked(api).mockResolvedValue(result);
  expect(await verifyChain()).toEqual({ verification: result });
});
it('empty database is valid evidence with no examined audit rows', async () => {
  const result = { ...baseline, rowsChecked: 0, shardsChecked: 0 };
  vi.mocked(api).mockResolvedValue(result);
  expect(await verifyChain()).toEqual({ verification: result });
});
it('archive-only break with null row identity preserves finding', async () => {
  const finding = { shardKey: 0, sequenceNo: 3, detail: 'Synthetic archive mismatch' };
  const result = {
    ...baseline,
    intact: false,
    archiveEnabled: true,
    archiveCrossChecked: true,
    breaks: [{ ...finding, eventId: null, occurredAt: null }],
    seals: [{ ...seal, status: 'ARCHIVE_MISMATCH' }],
  };
  vi.mocked(api).mockResolvedValue(result);
  expect(await verifyChain()).toEqual({ verification: { ...result, breaks: [finding] } });
});
it.each([
  null,
  { intact: true },
  { ...baseline, rowsChecked: -1 },
  { ...baseline, rowsChecked: 1.5 },
  { ...baseline, rowsChecked: 0 },
  { ...baseline, intact: false },
  { ...baseline, headProtected: true },
  { ...baseline, archiveCrossChecked: true },
  { ...baseline, archiveEnabled: true, seals: [{ ...seal, status: 'UNKNOWN' }] },
  { ...baseline, archiveEnabled: true, seals: [seal, seal] },
  { ...baseline, archiveEnabled: true, seals: [{ ...seal, unsealedRows: 0 }] },
  { ...baseline, archiveEnabled: true, seals: [{ ...seal, status: 'TRUNCATED' }] },
  {
    ...baseline,
    intact: false,
    breaks: [{ shardKey: 0, sequenceNo: 3, eventId: 'invalid', detail: 'Bad' }],
  },
])('malformed/contradictory receipt never claims integrity %j', async (raw) => {
  vi.mocked(api).mockResolvedValue(raw);
  const result = await verifyChain();
  expect('error' in result).toBe(true);
  expect(api).toHaveBeenCalledOnce();
});
it('transport error cannot imply audit integrity and never auto-retries', async () => {
  vi.mocked(api).mockRejectedValue(new Error('transport'));
  expect(await verifyChain()).toEqual({
    error: 'Audit verification could not be confirmed. No integrity conclusion can be made.',
  });
  expect(api).toHaveBeenCalledOnce();
});
