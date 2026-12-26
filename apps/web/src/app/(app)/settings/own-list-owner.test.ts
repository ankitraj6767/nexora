import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
import {
  addCloseFriendFromSettings,
  loadOwnListPage,
  removeOwnListAccount,
} from './own-list-actions';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('./security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
const owner = { userId: '00000000-0000-4000-8000-000000000001', binding: 'synthetic' };
const target = '00000000-0000-4000-8000-000000000002';
const cursor = { before: '2026-12-01T00:00:00Z', beforeId: target };
const row = { userId: target, since: '2026-11-29T00:00:00Z', handle: null, displayName: null };
const unknown = { ok: false, code: 'OUTCOME_UNCONFIRMED' };
function body(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it.each([
  ['blocked', `/api/v1/graph/blocks/${target}`],
  ['muted', `/api/v1/graph/mutes/${target}`],
  ['restricted', `/api/v1/graph/restrictions/${target}`],
  ['closeFriends', `/api/v1/graph/close-friends/${target}`],
] as const)(
  'uses one native exact204 on the rendered own %s record and no speculative relationship readback',
  async (kind, path) => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    expect(await removeOwnListAccount(owner, kind, target)).toEqual({ ok: true });
    expect(api).toHaveBeenCalledExactlyOnceWith(path, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    expect(verifyCurrentStepUpScope).toHaveBeenCalledTimes(2);
  },
);
it('never sends a stale-owner mutation or list pagination', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: false });
  expect(await removeOwnListAccount(owner, 'blocked', target)).toEqual(unknown);
  expect(await addCloseFriendFromSettings(owner, target)).toEqual(unknown);
  expect(await loadOwnListPage(owner, 'restricted', cursor)).toMatchObject(unknown);
  expect(api).not.toHaveBeenCalled();
});
it('retires a removal when owner changes after exact204 or when receipt transport is uncertain', async () => {
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api).mockResolvedValueOnce(undefined);
  expect(await removeOwnListAccount(owner, 'muted', target)).toEqual(unknown);
  vi.mocked(api).mockRejectedValueOnce(new ApiError(202, undefined, 'Wrong receipt'));
  expect(await removeOwnListAccount(owner, 'muted', target)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
});
it('withholds a returned page after owner changes and validates complete native rows', async () => {
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  vi.mocked(api).mockImplementationOnce(body([row]));
  expect(await loadOwnListPage(owner, 'restricted', cursor)).toMatchObject(unknown);
  vi.mocked(api).mockImplementationOnce(body([row, row]));
  expect(await loadOwnListPage(owner, 'restricted', cursor)).toMatchObject({ ok: false });
  vi.mocked(api).mockImplementationOnce(
    body(
      [row],
      new Headers({ 'content-range': 'bytes 0-99/200', 'content-type': 'application/json' }),
    ),
  );
  expect(await loadOwnListPage(owner, 'restricted', cursor)).toMatchObject({ ok: false });
  vi.mocked(api).mockImplementationOnce(body([row]));
  expect(await loadOwnListPage(owner, 'restricted', cursor)).toEqual({
    ok: true,
    page: { rows: [{ userId: target, since: row.since, summary: undefined }], next: null },
  });
});
it('requires exact positive current own row after adding a close friend, never capped absence as success', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(body([row]));
  expect(await addCloseFriendFromSettings(owner, target)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, `/api/v1/graph/close-friends/${target}`, {
    method: 'POST',
    expectedStatus: 204,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/graph/close-friends?limit=50',
    expect.objectContaining({ noRetry: true, expectedStatus: 200 }),
  );
  vi.mocked(api).mockResolvedValueOnce(undefined).mockImplementationOnce(body([]));
  expect(await addCloseFriendFromSettings(owner, target)).toEqual(unknown);
});
