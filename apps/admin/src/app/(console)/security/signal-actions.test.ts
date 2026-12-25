import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import type { SignalTarget } from './signal-receipt';
import { triageSignal } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001';
const subject = '00000000-0000-4000-8000-000000000002';
const actor = '00000000-0000-4000-8000-000000000003';
const other = '00000000-0000-4000-8000-000000000004';
const firstSeenAt = '2026-12-24T00:00:00Z',
  lastSeenAt = '2026-12-24T12:00:00Z',
  triagedAt = '2026-12-25T00:00:00Z';
const note = 'Synthetic independent triage explanation';
const open: SignalTarget = {
  id,
  type: 'ACCOUNT_SECURITY_CHANGE',
  subjectType: 'USER',
  subjectUserId: subject,
  score: 0.5,
  detector: 'synthetic',
  occurrences: 1,
  status: 'OPEN',
  firstSeenAt,
  lastSeenAt,
};
const acknowledged = {
  ...open,
  status: 'ACKNOWLEDGED' as const,
  triagedBy: actor,
  triagedAt,
  triageNote: note,
};
const dismissed = {
  ...open,
  status: 'DISMISSED' as const,
  triagedBy: actor,
  triagedAt,
  triageNote: note,
};
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
const path = `/api/v1/admin/security/signals/${id}`;
beforeEach(() => vi.resetAllMocks());
function preflight(raw: unknown = open) {
  vi.mocked(api).mockResolvedValueOnce({ userId: actor }).mockResolvedValueOnce(raw);
}
it.each([
  ['acknowledge', acknowledged, 'Acknowledged'],
  ['dismiss', dismissed, 'Dismissed'],
] as const)(
  'requires exact current actor, signal and receipt %s',
  async (outcome, receipt, success) => {
    preflight({ ...open, detail: { synthetic: 'fixture detail never forwarded' } });
    vi.mocked(api).mockResolvedValueOnce({
      ...receipt,
      detail: { synthetic: 'fixture detail never forwarded' },
    });
    const result = await triageSignal(open, outcome, ` ${note} `);
    expect(result.signal).toMatchObject(receipt);
    expect(result.success).toContain(success);
    expect(JSON.stringify(result)).not.toContain('fixture detail never forwarded');
    expect(vi.mocked(api).mock.calls).toEqual([
      ['/api/v1/users/me', read],
      [path, read],
      [`${path}/${outcome}`, { method: 'POST', expectedStatus: 200, body: { note } }],
    ]);
  },
);
it('opposite decision on already triaged signal is legitimate after exact preflight', async () => {
  preflight(acknowledged);
  vi.mocked(api).mockResolvedValueOnce({ ...dismissed, triagedAt: '2026-12-25T01:00:00Z' });
  expect((await triageSignal(acknowledged, 'dismiss', note)).success).toContain('Dismissed');
});
it('same-outcome or malformed actor never writes', async () => {
  expect((await triageSignal(acknowledged, 'acknowledge', note)).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: 'invalid' });
  expect((await triageSignal(open, 'acknowledge', note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it.each([
  { ...open, id: other },
  { ...open, subjectUserId: other },
  { ...open, type: 'OTHER' },
  { ...open, detector: 'other' },
  { ...open, occurrences: 2 },
  { ...open, score: 0.7 },
  { ...open, lastSeenAt: '2026-12-25T00:00:00Z' },
  acknowledged,
  null,
])('stale exact signal or observation does not send mutation %j', async (raw) => {
  preflight(raw);
  const result = await triageSignal(open, 'dismiss', note);
  expect(result.check).toBe(true);
  expect(result.error).toContain('No triage was attempted');
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  { ...dismissed, id: other },
  { ...dismissed, subjectUserId: other },
  { ...dismissed, triagedBy: other },
  { ...dismissed, triageNote: 'Other' },
  { ...dismissed, triagedAt: null },
  { ...dismissed, occurrences: 2 },
  { ...dismissed, triagedAt: '2026-12-01T00:00:00Z' },
  acknowledged,
  null,
])('incorrect actor/target/outcome/note never counts as confirmed %j', async (raw) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(raw);
  const result = await triageSignal(open, 'dismiss', note);
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});
it('key-only observation has no invented user id and can be correctly triaged', async () => {
  const keySignal = { ...open, subjectType: 'KEY', subjectUserId: undefined };
  preflight(keySignal);
  vi.mocked(api).mockResolvedValueOnce({ ...dismissed, subjectType: 'KEY', subjectUserId: null });
  const result = await triageSignal(keySignal, 'dismiss', note);
  expect(result.signal?.subjectUserId).toBeNull();
  expect(result.success).toContain('Dismissed');
});
it('permission refusal names exact existing permission', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'fixture'),
  );
  expect((await triageSignal(open, 'dismiss', note)).error).toContain('security:alert:triage');
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([404, 408, 409, 503])(
  'uncertain status %i never replays or claims success',
  async (status) => {
    preflight();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(status, { error: { code: 'TEST', message: 'Synthetic failure' } }, 'fixture'),
    );
    expect((await triageSignal(open, 'acknowledge', note)).check).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('transport error blocks further actions until fresh read', async () => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(Error('transport'));
  expect((await triageSignal(open, 'dismiss', note)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});
