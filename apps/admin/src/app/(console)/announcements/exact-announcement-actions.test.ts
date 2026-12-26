import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { Announcement } from '@/lib/types';
import {
  createAnnouncement,
  updateAnnouncement,
  withdrawAnnouncement,
  readAnnouncement,
  type AnnouncementInput,
} from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const path = '/api/v1/admin/announcements',
  read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const now = '2026-12-25T12:00:00Z',
  start = '2027-01-01T12:00:00Z',
  end = '2027-01-02T12:00:00.123456Z';
const draft: AnnouncementInput = {
  title: 'Synthetic staff fixture',
  body: 'No product publication',
  severity: 'WARNING',
  platforms: ['admin'],
  countries: ['in', 'IN'],
  locales: ['hi_IN'],
  startsAt: start,
  endsAt: '',
  dismissible: true,
};
const entry: Announcement = {
  id,
  title: draft.title,
  body: draft.body,
  severity: draft.severity,
  target: { platforms: ['admin'], countries: ['IN'], locales: ['hi-IN'] },
  startsAt: start,
  dismissible: true,
  status: 'SCHEDULED',
  createdBy: actor,
  updatedBy: actor,
  createdAt: now,
  updatedAt: now,
};
beforeEach(() => vi.resetAllMocks());
function current(raw: unknown = entry) {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(raw);
}
it.each([
  { ...entry, title: 'Wrong notice' },
  { ...entry, body: 'Wrong body' },
  { ...entry, severity: 'INFO' },
  { ...entry, target: { ...entry.target, platforms: [] } },
  { ...entry, target: { ...entry.target, countries: [] } },
  { ...entry, target: { ...entry.target, locales: [] } },
  { ...entry, dismissible: false },
  { ...entry, startsAt: now },
  { ...entry, endsAt: end },
  { ...entry, createdBy: other },
  { ...entry, updatedBy: other },
  { ...entry, status: 'WITHDRAWN', withdrawnAt: now },
])('false create receipt cannot report success or retry %j', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(raw);
  expect(await createAnnouncement(draft)).toEqual({ kind: 'unconfirmed' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('exact create validates normalized targeting and current actor without silently truncating input', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(entry);
  expect((await createAnnouncement(draft)).kind).toBe('created');
  expect(api).toHaveBeenNthCalledWith(2, path, {
    method: 'POST',
    expectedStatus: 201,
    body: {
      title: draft.title,
      body: draft.body,
      severity: draft.severity,
      target: { platforms: ['admin'], countries: ['IN', 'IN'], locales: ['hi_IN'] },
      startsAt: new Date(start).toISOString(),
      dismissible: true,
    },
  });
});
it('create default now must match actual creation timestamp', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: actor })
    .mockResolvedValueOnce({ ...entry, startsAt: now, status: 'ACTIVE' });
  expect((await createAnnouncement({ ...draft, startsAt: '' })).kind).toBe('created');
});
it('edit retains untouched start/end precision and validates current actor and exact body/target receipt', async () => {
  const prior = { ...entry, endsAt: end, startsAt: '2027-01-01T12:00:00.123456Z' };
  current(prior);
  vi.mocked(api)
    .mockResolvedValueOnce({ ...prior, body: 'New synthetic body' })
    .mockResolvedValueOnce({ ...prior, body: 'New synthetic body', dismissals: 3 });
  const result = await updateAnnouncement(prior, {
    ...draft,
    body: 'New synthetic body',
    startsAt: '',
    endsAt: undefined,
  });
  expect(result.success).toContain('Saved.');
  expect(result.announcement?.dismissals).toBe(3);
  expect(api).toHaveBeenCalledTimes(4);
  expect(api).toHaveBeenNthCalledWith(4, `${path}/${id}`, read);
  expect(api).toHaveBeenNthCalledWith(3, `${path}/${id}`, {
    method: 'PATCH',
    expectedStatus: 200,
    body: {
      title: draft.title,
      body: 'New synthetic body',
      severity: draft.severity,
      target: { platforms: ['admin'], countries: ['IN', 'IN'], locales: ['hi_IN'] },
      dismissible: true,
    },
  });
});
it.each([
  { ...entry, title: 'Operator changed' },
  { ...entry, updatedAt: '2026-12-25T13:00:00Z' },
  { ...entry, status: 'WITHDRAWN', withdrawnAt: now },
  null,
])('stale edit preflight does not write %j', async (raw) => {
  current(raw);
  expect((await updateAnnouncement(entry, draft)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('native server field validation stays mapped to the editor and no replay', async () => {
  current();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      400,
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Rejected',
          details: [
            {
              field: 'endsAt',
              code: 'BEFORE_START',
              message: 'The end has to be after the start.',
            },
          ],
        },
      },
      'fixture',
    ),
  );
  const result = await updateAnnouncement(entry, draft);
  expect(result.fieldErrors?.endsAt).toContain('after the start');
  expect(result.check).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  { ...entry, id: other },
  { ...entry, title: 'Wrong title' },
  { ...entry, updatedBy: other },
  null,
])('wrong edit receipt ambiguous %j', async (raw) => {
  current();
  vi.mocked(api).mockResolvedValueOnce(raw);
  const result = await updateAnnouncement(entry, draft);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  { ...entry, id: other },
  { ...entry, body: 'A different concurrent edit' },
  { ...entry, updatedBy: other },
  { ...entry, status: 'WITHDRAWN', withdrawnAt: now },
  { ...entry, dismissals: -1 },
  null,
])('exact write with mismatched current independent read remains unconfirmed %j', async (raw) => {
  current();
  vi.mocked(api).mockResolvedValueOnce(entry).mockResolvedValueOnce(raw);
  const result = await updateAnnouncement(entry, draft);
  expect(result.check).toBe(true);
  expect(result.announcement).toBeUndefined();
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(4);
  expect(api).toHaveBeenNthCalledWith(4, `${path}/${id}`, read);
});
it('exact write with failed post-write native read cannot be reported as write refusal or replay', async () => {
  current();
  vi.mocked(api)
    .mockResolvedValueOnce(entry)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Read denied' } }, ''),
    );
  const result = await updateAnnouncement(entry, draft);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(4);
});
it('withdraw requires exact current entry, audited 204, and terminal readback before success', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(entry)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ ...entry, status: 'WITHDRAWN', withdrawnAt: now });
  expect((await withdrawAnnouncement(entry, 'Synthetic terminal reason')).success).toContain(
    'Withdrawn.',
  );
  expect(api).toHaveBeenNthCalledWith(2, `${path}/${id}`, {
    method: 'DELETE',
    expectedStatus: 204,
    justification: 'Synthetic terminal reason',
  });
  expect(api).toHaveBeenNthCalledWith(3, `${path}/${id}`, read);
});
it('lost terminal readback locks uncertainty; standalone read does not attribute earlier decision', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(entry)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(entry)
    .mockResolvedValueOnce({ ...entry, status: 'WITHDRAWN', withdrawnAt: now });
  expect((await withdrawAnnouncement(entry, 'Synthetic reason for removal')).check).toBe(true);
  const result = await readAnnouncement(entry);
  expect(result.success).toBeUndefined();
  expect(result.announcement?.status).toBe('WITHDRAWN');
  expect(api).toHaveBeenCalledTimes(4);
});

it.each([401, 403])('post-withdraw read refusal %i is not a write refusal', async (status) => {
  vi.mocked(api)
    .mockResolvedValueOnce(entry)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(
      new ApiError(
        status,
        {
          error: {
            code: status === 401 ? 'SESSION_REVOKED' : 'FORBIDDEN',
            message: 'Read blocked',
          },
        },
        'fixture',
      ),
    );
  const response = await withdrawAnnouncement(entry, 'Synthetic terminal reason');
  expect(response.check).toBe(true);
  expect(response.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
