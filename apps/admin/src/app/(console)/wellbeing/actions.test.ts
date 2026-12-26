import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { optInCategory, optOutCategory } from './actions';
import { readWellbeing, WELLBEING_PATH } from './read';
import type { Preference } from './preferences';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const me = { userId: actor, isSelf: true };
const row: Preference = { preferenceId: id, category: 'GRAPHIC_VIOLENCE', expiresAt: null };
beforeEach(() => vi.resetAllMocks());
it('native self read and current preferences exact; denied not fake empty', async () => {
  vi.mocked(api).mockResolvedValueOnce(me).mockResolvedValueOnce([row]);
  expect(await readWellbeing()).toEqual({ status: 'ready', actorId: actor, preferences: [row] });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(2, WELLBEING_PATH, {
    expectedStatus: 200,
    cache: 'no-store',
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
  expect(await readWellbeing()).toEqual({ status: 'denied' });
});
it('new indefinite opt-out actual200 receipt and own readback, no reason or reviewer ID sent', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(row)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([row]);
  expect(await optOutCategory(actor, row.category)).toEqual({
    status: 'confirmed',
    preferences: [row],
    message: 'Opt-out confirmed.',
  });
  expect(api).toHaveBeenNthCalledWith(3, WELLBEING_PATH, {
    method: 'POST',
    body: { category: row.category },
    expectedStatus: 200,
  });
  expect(api).toHaveBeenCalledTimes(5);
});
it('existing active temporary stays same exact expiry and generation, no duplicate POST', async () => {
  const temporary = { ...row, expiresAt: '2099-01-01T00:00:00Z' };
  vi.mocked(api).mockResolvedValueOnce(me).mockResolvedValueOnce([temporary]);
  expect(await optOutCategory(actor, row.category)).toEqual({
    status: 'confirmed',
    preferences: [temporary],
    message: 'Already opted out. Your current preference was not changed.',
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('session switched or denied preflight never sends mutation', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await optOutCategory(actor, row.category)).status).toBe('unconfirmed');
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    );
  expect((await optOutCategory(actor, row.category)).status).toBe('refused');
  expect(api).toHaveBeenCalledTimes(2);
});
it('ambiguous write or wrong receipt no automatic replay and no positive status', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('disconnected'));
  expect((await optOutCategory(actor, row.category)).status).toBe('unconfirmed');
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ ...row, category: 'CHILD_SAFETY' });
  expect((await optOutCategory(actor, row.category)).status).toBe('unconfirmed');
  expect(api).toHaveBeenCalledTimes(3);
});
it('explicit removal validates exact current generation, native204 empty and same-actor readback', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([]);
  expect(await optInCategory(actor, row)).toEqual({
    status: 'confirmed',
    preferences: [],
    message: 'Opt-out removed.',
  });
  expect(api).toHaveBeenNthCalledWith(
    3,
    WELLBEING_PATH + '/' + row.category + '?preferenceId=' + id,
    { method: 'DELETE', expectedStatus: 204 },
  );
});
it('stale current generation or wrong removal receipt does not confirm or replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([{ ...row, preferenceId: other }]);
  expect((await optInCategory(actor, row)).status).toBe('unconfirmed');
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce({ ok: true });
  expect((await optInCategory(actor, row)).status).toBe('unconfirmed');
  expect(api).toHaveBeenCalledTimes(3);
});
it('newer opt-out after exact removal does not claim currently opted in; no second delete', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce([{ ...row, preferenceId: other }]);
  expect((await optInCategory(actor, row)).status).toBe('unconfirmed');
  expect(api).toHaveBeenCalledTimes(5);
});
