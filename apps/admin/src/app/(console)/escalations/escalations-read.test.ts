import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedEscalatedPage,
  readEscalatedCases,
  checkedDecisionActivity,
  readDecisionActivity,
} from './escalations-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const actor = '00000000-0000-4000-8000-000000000003';
const date = '2026-12-26T12:00:00Z';
const row = {
  caseId: id,
  queueName: 'SEV_HIGH',
  reason: 'SPAM',
  severity: 4,
  priorityScore: 20,
  escalated: true,
  status: 'OPEN',
  targetType: 'USER',
  targetId: other,
  distinctReporters: 1,
  slaDeadline: '2026-12-26T13:00:00Z',
  overdue: false,
  createdAt: date,
};
const page = (value: unknown = row) => ({ items: [value], nextCursor: null, totalCount: null });
const queue = (queueName: string) => ({ queueName, depth: 1, overdue: 0, hourlyCeiling: 10 });
const denied = () => new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, '');
const read = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('native bounded queue reads show only exact authorized rows with partial visibility separately; no raw totals', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([queue('SEV_HIGH'), queue('LEGAL_ORDERS'), queue('SEV_LOW')])
    .mockResolvedValueOnce({ ...page(), nextCursor: 'opaque_cursor', totalCount: 100 })
    .mockRejectedValueOnce(denied())
    .mockRejectedValueOnce(new Error('unavailable'));
  expect(await readEscalatedCases()).toEqual({
    status: 'ready',
    rows: [
      {
        caseId: id,
        queueName: 'SEV_HIGH',
        reason: 'SPAM',
        severity: 4,
        slaDeadline: row.slaDeadline,
      },
    ],
    more: true,
    accessLimited: true,
    unavailable: true,
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/moderation/queues', read);
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/moderation/queues/SEV_HIGH/cases?only=ESCALATED&limit=50',
    read,
  );
  expect(api).toHaveBeenCalledTimes(4);
});
it('all denied is not a successful empty view; parent denial and unavailable separate; true native zero is ready', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([queue('LEGAL_ORDERS')])
    .mockRejectedValueOnce(denied());
  expect(await readEscalatedCases()).toEqual({ status: 'not-visible' });
  vi.resetAllMocks();
  vi.mocked(api).mockRejectedValueOnce(denied());
  expect(await readEscalatedCases()).toEqual({ status: 'denied' });
  vi.resetAllMocks();
  vi.mocked(api).mockRejectedValueOnce(new Error('unavailable'));
  expect(await readEscalatedCases()).toEqual({ status: 'unavailable' });
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce([]);
  expect(await readEscalatedCases()).toEqual({
    status: 'ready',
    rows: [],
    more: false,
    accessLimited: false,
    unavailable: false,
  });
  expect(api).toHaveBeenCalledTimes(1);
});
it('unknown/duplicate queue names never become read targets', async () => {
  vi.mocked(api).mockResolvedValueOnce([queue('SEV_HIGH'), queue('SEV_HIGH')]);
  expect(await readEscalatedCases()).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce([queue('FOREIGN/ID')]);
  expect(await readEscalatedCases()).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(1);
});
it('a case moved across independent current queue reads cannot show duplicate stale links', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([queue('SEV_HIGH'), queue('SEV_LOW')])
    .mockResolvedValueOnce(page())
    .mockResolvedValueOnce(page({ ...row, queueName: 'SEV_LOW' }));
  expect(await readEscalatedCases()).toEqual({
    status: 'ready',
    rows: [],
    more: false,
    accessLimited: false,
    unavailable: true,
  });
});
it.each([
  { ...row, queueName: 'SEV_LOW' },
  { ...row, caseId: 'bad' },
  { ...row, escalated: 'false' },
  { ...row, status: 'DECIDED' },
  { ...row, severity: 6 },
  { ...row, targetId: 'wrong' },
  { ...row, targetType: null },
  { ...row, slaDeadline: 'not-date' },
])('wrong queue/current status/target case cannot become a link %j', (raw) => {
  expect(checkedEscalatedPage(page(raw), 'SEV_HIGH')).toBeNull();
});
it('legacy no recorded target does not invent any target identity; malformed continuation unavailable', () => {
  expect(
    checkedEscalatedPage(page({ ...row, targetType: null, targetId: null }), 'SEV_HIGH')?.rows[0],
  ).toEqual({
    caseId: id,
    queueName: 'SEV_HIGH',
    reason: 'SPAM',
    severity: 4,
    slaDeadline: row.slaDeadline,
  });
  expect(checkedEscalatedPage({ ...page(), nextCursor: 'bad/path' }, 'SEV_HIGH')).toBeNull();
});
const created = 'moderation.decision.created' as const,
  confirmed = 'moderation.decision.confirmed' as const,
  appeal = 'moderation.appeal.decided' as const;
const audit = {
  id,
  actorId: actor,
  actorType: 'STAFF',
  outcome: 'ALLOWED',
  action: created,
  targetType: 'MODERATION_CASE',
  targetId: other,
  occurredAt: date,
  afterState: { action: 'PERMANENT_BAN' },
};
const confirmation = {
  ...audit,
  id: other,
  action: confirmed,
  targetType: 'MODERATION_DECISION',
  occurredAt: '2026-12-26T12:00:00.1Z',
  afterState: { confirmed: true, confirmedBy: actor },
};
const appealed = {
  ...audit,
  id: actor,
  action: appeal,
  targetType: 'MODERATION_APPEAL',
  occurredAt: '2026-12-26T12:00:00.01Z',
  afterState: { outcome: 'MODIFIED', decisionReversed: true },
};
it('actual audit action-specific target types and UTC fractional ordering, not assumed all case IDs or enforcement', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([audit])
    .mockResolvedValueOnce([confirmation])
    .mockResolvedValueOnce([appealed]);
  const result = await readDecisionActivity();
  expect(result).toMatchObject({
    status: 'ready',
    accessLimited: false,
    unavailable: false,
    rows: [
      { id: other, targetType: 'MODERATION_DECISION', detail: 'Second approval recorded' },
      { id: actor, targetType: 'MODERATION_APPEAL', detail: 'MODIFIED' },
      { id, targetType: 'MODERATION_CASE', detail: 'PERMANENT_BAN' },
    ],
  });
  expect(api).toHaveBeenNthCalledWith(1, `/api/v1/admin/audit?action=${created}&limit=20`, read);
});
it.each([
  { ...audit, action: confirmed },
  { ...audit, targetType: 'MODERATION_DECISION' },
  { ...audit, outcome: 'DENIED' },
  { ...audit, actorType: 'USER' },
  { ...audit, targetId: 'bad' },
  { ...audit, afterState: null },
  { ...audit, afterState: { action: 'NOT_AN_ACTION' } },
])('wrong audit action/target/outcome/actor cannot show an applied decision %j', (raw) => {
  expect(checkedDecisionActivity([raw], created)).toBeNull();
});
it('confirmation and appeal native receipts have independent exact target and outcome', () => {
  expect(
    checkedDecisionActivity(
      [{ ...confirmation, afterState: { confirmed: false, confirmedBy: actor } }],
      confirmed,
    ),
  ).toBeNull();
  expect(
    checkedDecisionActivity(
      [{ ...confirmation, afterState: { confirmed: true, confirmedBy: other } }],
      confirmed,
    ),
  ).toBeNull();
  expect(
    checkedDecisionActivity(
      [{ ...appealed, afterState: { outcome: 'UNKNOWN', decisionReversed: true } }],
      appeal,
    ),
  ).toBeNull();
});
it('audit partial denial and transport unavailable preserve only native confirmed activity; all denied not empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce([audit])
    .mockRejectedValueOnce(denied())
    .mockRejectedValueOnce(new Error('unavailable'));
  expect(await readDecisionActivity()).toMatchObject({
    status: 'ready',
    accessLimited: true,
    unavailable: true,
    rows: [{ id }],
  });
  vi.resetAllMocks();
  vi.mocked(api).mockRejectedValue(denied());
  expect(await readDecisionActivity()).toEqual({ status: 'denied' });
});

it('native escalated-note selection can legitimately carry a false immediate flag', () => {
  expect(
    checkedEscalatedPage(page({ ...row, escalated: false }), 'SEV_HIGH')?.rows[0]?.caseId,
  ).toBe(id);
});
