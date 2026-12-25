import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { LinkReputationEntry } from '@/lib/types';
import { addLinkEntry, updateLinkEntry, deleteLinkEntry, readLinkEntry } from './actions';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const domain = 'synthetic.example';
const note = 'Synthetic staff decision note';
const expiry = '2027-01-01T12:00:00.000Z';
const path = '/api/v1/admin/security/link-reputation';
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const entry: LinkReputationEntry = {
  id,
  domain,
  createdBy: actor,
  verdict: 'SUSPICIOUS',
  reason: note,
  createdAt: '2026-12-25T12:00:00Z',
  updatedAt: '2026-12-25T12:00:00Z',
  expiresAt: expiry,
};
const check = { host: domain, candidates: [domain, 'example'], verdict: 'NONE' };
beforeEach(() => vi.resetAllMocks());
it('create uses current staff and exact server canonical domain/201 receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(check)
    .mockResolvedValueOnce({ ...entry, extra: 'not returned' });
  const url = 'https://WWW.Synthetic.Example/path';
  const r = await addLinkEntry(url, 'SUSPICIOUS', ` ${note} `, expiry);
  expect(r.entry).toEqual(entry);
  expect(r.success).toContain(domain);
  expect(api).toHaveBeenNthCalledWith(2, `${path}/check?url=${encodeURIComponent(url)}`, read);
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'POST',
    expectedStatus: 201,
    body: { domain: url, verdict: 'SUSPICIOUS', reason: note, expiresAt: expiry },
  });
});
it.each([
  { ...entry, domain: 'another.example' },
  { ...entry, createdBy: other },
  { ...entry, verdict: 'ALLOWED' },
  { ...entry, reason: 'wrong' },
  { ...entry, expiresAt: undefined },
  { ...entry, id: 'bad' },
  null,
])('create mismatch is never success or replay %j', async (raw) => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce(check)
    .mockResolvedValueOnce(raw);
  const r = await addLinkEntry(domain, 'SUSPICIOUS', note, expiry);
  expect(r.check).toBe(true);
  expect(r.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('failed canonical check prevents any create', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce({ ...check, candidates: [] });
  expect((await addLinkEntry(domain, 'SUSPICIOUS', note, expiry)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('update clears expiry only from exact current row and exact 200 receipt', async () => {
  const updated = { ...entry, verdict: 'ALLOWED' as const, expiresAt: undefined };
  vi.mocked(api).mockResolvedValueOnce(entry).mockResolvedValueOnce(updated);
  expect((await updateLinkEntry(entry, 'ALLOWED', note, '')).entry).toEqual(updated);
  expect(api).toHaveBeenNthCalledWith(1, `${path}/${id}`, read);
  expect(api).toHaveBeenNthCalledWith(2, `${path}/${id}`, {
    method: 'PATCH',
    expectedStatus: 200,
    body: { verdict: 'ALLOWED', reason: note, clearExpiry: true },
  });
});
it.each([
  { ...entry, id: other },
  { ...entry, domain: 'other.example' },
  { ...entry, updatedAt: '2026-12-25T13:00:00Z' },
  { ...entry, verdict: 'ALLOWED' },
  { ...entry, reason: 'changed' },
  null,
])('stale preflight cannot edit or delete %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw).mockResolvedValueOnce(raw);
  expect((await updateLinkEntry(entry, 'ALLOWED', note, '')).check).toBe(true);
  expect((await deleteLinkEntry(entry, note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api).mock.calls.every(([, opts]) => opts?.method === 'GET')).toBe(true);
});
it.each([
  { ...entry, id: other },
  { ...entry, domain: 'other.example' },
  { ...entry, createdBy: other },
  entry,
  null,
])('wrong post-update receipt remains ambiguous without retry %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(entry).mockResolvedValueOnce(raw);
  const result = await updateLinkEntry(entry, 'ALLOWED', note, '');
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
it('delete uses exact current target and explicit audited 204', async () => {
  vi.mocked(api).mockResolvedValueOnce(entry).mockResolvedValueOnce(undefined);
  expect((await deleteLinkEntry(entry, note)).success).toContain('Removed');
  expect(api).toHaveBeenNthCalledWith(2, `${path}/${id}`, {
    method: 'DELETE',
    expectedStatus: 204,
    justification: note,
  });
});
it('lost delete receipt never replays and independent read cannot prove deletion', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(entry)
    .mockRejectedValueOnce(new Error('transport'))
    .mockRejectedValueOnce(
      new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Not found' } }, 'fixture'),
    );
  expect((await deleteLinkEntry(entry, note)).check).toBe(true);
  const result = await readLinkEntry(entry);
  expect(result.success).toBeUndefined();
  expect(result.entry).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
  expect(api).toHaveBeenNthCalledWith(3, `${path}/${id}`, read);
});

it('untouched expiry is omitted from edit and must retain exact stored precision', async () => {
  const prior = { ...entry, expiresAt: '2027-01-01T12:00:00.123456Z' };
  vi.mocked(api)
    .mockResolvedValueOnce(prior)
    .mockResolvedValueOnce({ ...prior, verdict: 'ALLOWED' });
  expect((await updateLinkEntry(prior, 'ALLOWED', note, undefined)).success).toBeDefined();
  expect(api).toHaveBeenNthCalledWith(2, `${path}/${id}`, {
    method: 'PATCH',
    expectedStatus: 200,
    body: { verdict: 'ALLOWED', reason: note },
  });
  vi.mocked(api)
    .mockResolvedValueOnce(prior)
    .mockResolvedValueOnce({ ...prior, verdict: 'ALLOWED', expiresAt: '2027-01-01T12:00:00.123Z' });
  expect((await updateLinkEntry(prior, 'ALLOWED', note, undefined)).check).toBe(true);
});
