import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { loadOwnBlocksPage } from './blocked-page-actions';
const owner = { userId: '00000000-0000-4000-8000-000000000001', binding: 'synthetic' };
const hi = '00000000-0000-4000-8000-0000000000ff',
  lo = '00000000-0000-4000-8000-000000000002';
const cursor = { before: '2026-12-26T00:00:00.123456789Z', beforeId: hi };
const row = { userId: lo, since: cursor.before };
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/people', () => ({ hydratePeople: vi.fn() }));
vi.mock('../security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
function receipt(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_route: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
  vi.mocked(hydratePeople).mockResolvedValue(new Map());
});
it('forwards exact own internal native keyset and keeps withheld rows available without any profile guess', async () => {
  vi.mocked(api).mockImplementationOnce(receipt([row]));
  expect(await loadOwnBlocksPage(owner, cursor)).toEqual({
    ok: true,
    page: { rows: [{ ...row, summary: undefined }], next: null },
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/graph/blocks?' +
      new URLSearchParams({ limit: '100', before: cursor.before, beforeId: hi }).toString(),
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
  expect(hydratePeople).toHaveBeenCalledExactlyOnceWith([lo]);
  expect(verifyCurrentStepUpScope).toHaveBeenCalledTimes(2);
});
it('does not read for a stale owner or malformed cursor', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValueOnce({ ok: false });
  expect(await loadOwnBlocksPage(owner, cursor)).toMatchObject({ ok: false, stale: true });
  expect(await loadOwnBlocksPage(owner, { ...cursor, before: 'invalid' })).toMatchObject({
    ok: false,
  });
  expect(api).not.toHaveBeenCalled();
});
it('withholds a completed page after owner changes and rejects a legacy repeated first page', async () => {
  vi.mocked(api).mockImplementationOnce(receipt([row]));
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  expect(await loadOwnBlocksPage(owner, cursor)).toMatchObject({ ok: false, stale: true });
  vi.mocked(api).mockImplementationOnce(receipt([{ userId: hi, since: cursor.before }]));
  expect(await loadOwnBlocksPage(owner, cursor)).toMatchObject({ ok: false });
  expect(hydratePeople).toHaveBeenCalledTimes(1);
});
