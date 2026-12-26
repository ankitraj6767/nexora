import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { openCase, readContent } from './actions';
import { statusForOpenedBody } from './receipt';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const id = '00000000-0000-4000-8000-000000000001';
const caseId = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const note = 'A synthetic fixture note for a review';
const readReason = 'Synthetic fixture justification for this review';
const snapshot = {
  targetType: 'PROFILE',
  targetId: id,
  ownerId: id,
  labels: [],
  openCases: [],
  readAt: '2026-12-25T10:00:00Z',
};
const summary = {
  caseId,
  targetType: 'PROFILE',
  targetId: id,
  status: 'OPEN',
  reason: 'SPAM',
  severity: 3,
  queueName: 'GENERAL',
};
const opened = { created: true, caseId, summary, contained: false };
const send = () => openCase('PROFILE', id, 'SPAM', note, 2);
const read = () => readContent('PROFILE', id, readReason);
beforeEach(() => vi.resetAllMocks());

it('matches exact audited target receipt and preserves justification', async () => {
  vi.mocked(api).mockResolvedValueOnce(snapshot);
  expect(await read()).toMatchObject({
    snapshot,
    success: 'Read and recorded in the audit trail with your reason.',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/moderation/content/PROFILE/${id}`, {
    justification: readReason,
    expectedStatus: 200,
  });
});
it.each([
  null,
  {},
  { ...snapshot, targetId: other },
  { ...snapshot, targetType: 'POST' },
  { ...snapshot, labels: null },
  { ...snapshot, openCases: null },
  { ...snapshot, openCases: [{ ...summary, targetId: other }] },
  { ...snapshot, openCases: [{ ...summary, targetType: 'POST' }] },
  { ...snapshot, readAt: 'bad' },
])('never displays a contradictory snapshot (%j)', async (value) => {
  vi.mocked(api).mockResolvedValueOnce(value);
  const outcome = await read();
  expect(outcome.snapshot).toBeUndefined();
  expect(outcome.success).toBeUndefined();
  expect(outcome.error).toContain('Nothing has been displayed');
  expect(api).toHaveBeenCalledOnce();
});
it('preserves exact permission refusal and request reference', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      403,
      { error: { code: 'FORBIDDEN', message: 'Denied', requestId: 'synthetic' } },
      'Denied',
    ),
  );
  const outcome = await read();
  expect(outcome.error).toContain('posts:post:read:case');
  expect(outcome.error).toContain('synthetic');
});
it('uncertain audited read reports no displayed snapshot, no automatic repeat', async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error('transport'));
  const outcome = await read();
  expect(outcome.error).toContain('may have been audited');
  expect(outcome.snapshot).toBeUndefined();
  expect(api).toHaveBeenCalledOnce();
});
it('links only exact new case receipt to the target and selected policy reason', async () => {
  vi.mocked(api).mockResolvedValueOnce(opened);
  expect(await send()).toMatchObject({ opened, success: 'Case opened and queued for review.' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/moderation/cases', {
    method: 'POST',
    expectedStatuses: [200, 201],
    expectedStatusForBody: statusForOpenedBody,
    body: { targetType: 'PROFILE', targetId: id, reason: 'SPAM', note, severity: 2 },
  });
  expect(statusForOpenedBody(opened)).toBe(201);
});
it('allows a native existing case with intentionally withheld summary, no extra private read', async () => {
  const joined = { created: false, caseId, contained: false, summary: null };
  vi.mocked(api).mockResolvedValueOnce(joined);
  expect(await send()).toMatchObject({
    opened: joined,
    success:
      'A case was already open on this target. Your note was added to it; no new case was created.',
  });
  expect(statusForOpenedBody(joined)).toBe(200);
  expect(api).toHaveBeenCalledOnce();
});
it('existing open case may retain different policy reason, severity, and review status', async () => {
  const joined = {
    created: false,
    caseId,
    contained: false,
    summary: { ...summary, reason: 'OTHER', severity: 1, status: 'IN_REVIEW' },
  };
  vi.mocked(api).mockResolvedValueOnce(joined);
  expect(await send()).toMatchObject({
    opened: joined,
    success:
      'A case was already open on this target. Your note was added to it; no new case was created.',
  });
});
it.each([
  null,
  {},
  { ...opened, caseId: 'bad' },
  { ...opened, created: 'true' },
  { ...opened, contained: 'false' },
  { ...opened, summary: null },
  { ...opened, summary: { ...summary, targetId: other } },
  { ...opened, summary: { ...summary, caseId: other } },
  { ...opened, summary: { ...summary, targetType: 'POST' } },
  { ...opened, summary: { ...summary, reason: 'OTHER' } },
  { ...opened, summary: { ...summary, severity: 1 } },
  { ...opened, summary: { ...summary, status: 'CLOSED' } },
  { ...opened, created: false, contained: true },
])('blocks uncertain case or note receipt (%j)', async (value) => {
  vi.mocked(api).mockResolvedValueOnce(value);
  const outcome = await send();
  expect(outcome.actionUnconfirmed).toBe(true);
  expect(outcome.success).toBeUndefined();
  expect(outcome.opened).toBeUndefined();
  expect(api).toHaveBeenCalledOnce();
});
it.each([
  new TypeError('transport'),
  new ApiError(201, undefined, 'Wrong status/body'),
  new ApiError(408, undefined, 'Timeout'),
  new ApiError(503, undefined, 'Unavailable'),
])('does not invite a duplicate case note after uncertain write (%s)', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  const outcome = await send();
  expect(outcome).toMatchObject({ actionUnconfirmed: true });
  expect(outcome.success).toBeUndefined();
  expect(api).toHaveBeenCalledOnce();
});
it('invalid reason or missing justification never sends a request', async () => {
  await expect(openCase('PROFILE', id, 'invalid', note, 2)).resolves.toMatchObject({
    error: 'Choose a reason from the list.',
  });
  await expect(readContent('PROFILE', id, 'short')).resolves.toMatchObject({
    error: 'Write at least 20 characters explaining why. This is recorded against your account.',
  });
  expect(api).not.toHaveBeenCalled();
});
