import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readCaseMessages } from './actions';
import { checkedMessageContext } from './message-context-receipt';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const caseId = '00000000-0000-4000-8000-000000000001';
const anchorId = '00000000-0000-4000-8000-000000000002';
const subjectId = '00000000-0000-4000-8000-000000000003';
const anotherId = '00000000-0000-4000-8000-000000000004';
const scope = { anchorMessageId: anchorId, subjectId };
const reason = 'Synthetic case context justification for review';
const before = {
  messageId: '00000000-0000-4000-8000-000000000005',
  sender: 'OTHER_1',
  bySubject: false,
  senderId: null,
  kind: 'TEXT',
  body: 'Synthetic earlier text',
  reported: false,
  unsent: false,
  sentAt: '2026-12-25T11:59:59.123456789Z',
  editedAt: null,
};
const anchor = {
  messageId: anchorId,
  sender: 'SUBJECT',
  bySubject: true,
  senderId: subjectId,
  kind: 'TEXT',
  body: 'Synthetic reported message',
  reported: true,
  unsent: false,
  sentAt: '2026-12-25T12:00:00.123456789Z',
  editedAt: '2026-12-25T12:10:00Z',
};
const after = {
  messageId: '00000000-0000-4000-8000-000000000006',
  sender: 'OTHER_1',
  bySubject: false,
  senderId: null,
  kind: 'TEXT',
  body: 'Synthetic later text',
  reported: false,
  unsent: false,
  sentAt: '2026-12-25T12:05:00.000100000Z',
};
const receipt = {
  caseId,
  group: false,
  before: 3,
  after: 2,
  windowFrom: '2026-12-24T12:00:00.123456789Z',
  windowTo: '2026-12-25T12:05:00.000100001Z',
  reportedAt: '2026-12-25T12:05:00.000100001Z',
  readAt: '2026-12-25T12:11:00Z',
  messages: [before, anchor, after],
};
const read = () => readCaseMessages(caseId, reason, scope);
beforeEach(() => vi.resetAllMocks());

it('shows only exact bounded context for the requested case, strips all sender identifiers and unexpected fields', async () => {
  const raw = {
    ...receipt,
    conversationId: anotherId,
    unexpected: 'private synthetic extra',
    messages: [
      { ...before, unexpectedIdentity: 'private synthetic extra' },
      { ...anchor, mediaAssetId: anotherId },
      after,
    ],
  };
  vi.mocked(api).mockResolvedValueOnce(raw);
  const outcome = await read();
  expect(outcome.success).toBe('Read and recorded in the audit trail with your reason.');
  expect(outcome.messages?.messages).toHaveLength(3);
  expect(outcome.messages?.messages[1]).toMatchObject({
    messageId: anchorId,
    sender: 'SUBJECT',
    reported: true,
    body: anchor.body,
  });
  expect(JSON.stringify(outcome)).not.toContain(subjectId);
  expect(JSON.stringify(outcome)).not.toContain(anotherId);
  expect(JSON.stringify(outcome)).not.toContain('private synthetic extra');
  expect(JSON.stringify(outcome)).not.toContain('senderId');
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/moderation/cases/${caseId}/messages`, {
    justification: reason,
    expectedStatus: 200,
  });
});
it('supports a reported unsent message with no body and capped one-hour window', () => {
  const message = { ...anchor, unsent: true, body: null, editedAt: null };
  const raw = {
    ...receipt,
    group: true,
    before: 0,
    after: 0,
    reportedAt: '2026-12-25T15:00:00Z',
    windowTo: '2026-12-25T13:00:00.123456789Z',
    messages: [message],
  };
  const checked = checkedMessageContext(raw, caseId, scope);
  expect(checked?.messages).toHaveLength(1);
  expect(checked?.messages[0]?.unsent).toBe(true);
  expect(checked?.messages[0]?.body).toBeUndefined();
});
it.each([
  null,
  {},
  { ...receipt, caseId: anotherId },
  { ...receipt, before: 6 },
  { ...receipt, after: -1 },
  { ...receipt, windowFrom: '2026-12-23T12:00:00.123456789Z' },
  { ...receipt, windowTo: '2026-12-25T12:05:00.000100002Z' },
  {
    ...receipt,
    messages: [before, anchor, { ...after, sentAt: '2026-12-25T12:05:00.000100002Z' }],
  },
  { ...receipt, messages: [before, { ...anchor, messageId: anotherId }, after] },
  { ...receipt, messages: [before, { ...anchor, senderId: anotherId }, after] },
  { ...receipt, messages: [{ ...before, senderId: anotherId }, anchor, after] },
  { ...receipt, messages: [before, { ...anchor, unsent: true }, after] },
  { ...receipt, messages: [before, { ...anchor, kind: 'UNKNOWN' }, after] },
  { ...receipt, messages: [{ ...before, sender: 'OTHER_2' }, anchor, after] },
  { ...receipt, messages: [before, { ...anchor, reported: false }, after] },
  { ...receipt, messages: [{ ...before, reported: true }, anchor, after] },
  { ...receipt, messages: [before, anchor, { ...after, messageId: before.messageId }] },
  { ...receipt, messages: [after, anchor, before] },
  { ...receipt, before: 0, messages: [before, anchor] },
  { ...receipt, after: 0, messages: [anchor, after] },
  { ...receipt, messages: [] },
  { ...receipt, messages: [{ ...before, sentAt: '2026-02-30T12:00:00Z' }, anchor, after] },
])('rejects contradictory private context as a whole (%#)', async (raw) => {
  vi.mocked(api).mockResolvedValueOnce(raw);
  const outcome = await read();
  expect(outcome.messages).toBeUndefined();
  expect(outcome.success).toBeUndefined();
  expect(outcome.error).toContain('Nothing has been displayed');
  expect(api).toHaveBeenCalledOnce();
});
it.each([
  new Error('transport'),
  new ApiError(202, undefined, 'Unexpected success'),
  new ApiError(408, undefined, 'Timeout'),
  new ApiError(503, undefined, 'Unavailable'),
])('uncertain read never returns private data (%s)', async (error) => {
  vi.mocked(api).mockRejectedValueOnce(error);
  const result = await read();
  expect(result.messages).toBeUndefined();
  expect(result.error).toContain('Nothing has been displayed');
  expect(api).toHaveBeenCalledOnce();
});
it('native step-up requirement is retained, no server action replay', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      403,
      { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm identity' } },
      'Confirm identity',
    ),
  );
  const result = await read();
  expect(result.needsStepUp).toBe(true);
  expect(result.code).toBe('STEP_UP_REQUIRED');
  expect(result.messages).toBeUndefined();
  expect(api).toHaveBeenCalledOnce();
});
it('permission refusal stays explicit and reveals no context', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(
      403,
      { error: { code: 'FORBIDDEN', message: 'Denied', requestId: 'synthetic' } },
      'Denied',
    ),
  );
  const result = await read();
  expect(result.error).toContain('moderation:message:read:case');
  expect(result.error).toContain('synthetic');
  expect(result.messages).toBeUndefined();
});
it('malformed context and short justification make no request', async () => {
  expect((await readCaseMessages('../other', reason, scope)).error).toContain(
    'not a valid case context',
  );
  expect((await readCaseMessages(caseId, 'short', scope)).error).toContain('at least');
  expect((await readCaseMessages(caseId, reason, { anchorMessageId: 'bad' })).error).toContain(
    'not a valid case context',
  );
  expect(api).not.toHaveBeenCalled();
});
