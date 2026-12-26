import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { ApiError, api } from '@/lib/api';
import type { QueuedAppeal } from '@/lib/types';
import { assignAppeal, decideAppeal } from './actions';
import { appealReviewContext } from './review-context';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const appealId = '00000000-0000-4000-8000-000000000001';
const decisionId = '00000000-0000-4000-8000-000000000002';
const caseId = '00000000-0000-4000-8000-000000000003';
const queuePath = `/api/v1/moderation/appeals/${appealId}`;
const original = {
  caseId,
  policyRule: 'spam.unsolicited-bulk-content',
  action: 'FEATURE_RESTRICTION',
  durationSeconds: 1800,
};
const row: QueuedAppeal = {
  appealId,
  decisionId,
  status: 'RECEIVED',
  createdAt: '2026-12-25T00:00:00Z',
  slaDeadline: '2027-01-01T00:00:00Z',
  overdue: false,
  canAssign: true,
  canDecide: true,
  originalDecision: original,
};

beforeEach(() => vi.resetAllMocks());

describe('authorized original review context', () => {
  it('offers only the explicitly authorized and complete original context', () => {
    expect(appealReviewContext(row)).toEqual(original);
    expect(appealReviewContext({ ...row, canDecide: false })).toBeNull();
    expect(appealReviewContext({ ...row, canDecide: undefined })).toBeNull();
    expect(appealReviewContext({ ...row, originalDecision: null })).toBeNull();
  });

  it.each([
    { ...original, caseId: '' },
    { ...original, action: '' },
    { ...original, policyRule: ' ' },
    { ...original, durationSeconds: undefined },
    { ...original, durationSeconds: 0 },
  ])('refuses a blind review with incomplete original context (%s)', (value) => {
    expect(appealReviewContext({ ...row, originalDecision: value })).toBeNull();
  });

  it('accepts a non-temporary action with no duration', () => {
    const warning = { ...original, action: 'WARNING', durationSeconds: null };
    expect(appealReviewContext({ ...row, originalDecision: warning })).toEqual(warning);
  });
});

describe('appeal action receipts', () => {
  it('does not claim the lesser decision has already been recorded after modification', async () => {
    const receipt = { appealId, outcome: 'MODIFIED', originalReversed: true };
    vi.mocked(api).mockResolvedValueOnce(receipt);
    const result = await decideAppeal(appealId, 'MODIFIED', 'Synthetic reduction.');
    expect(result.decided).toEqual(receipt);
    expect(result.success).toContain('lesser decision is still pending');
  });

  it('accepts exactly the requested appeal and outcome, including its reversal flag', async () => {
    const receipt = { appealId, outcome: 'OVERTURNED', originalReversed: true };
    vi.mocked(api).mockResolvedValueOnce(receipt);
    const result = await decideAppeal(appealId, 'OVERTURNED', ' Synthetic correction. ');
    expect(api).toHaveBeenCalledExactlyOnceWith(`${queuePath}/decision`, {
      method: 'POST',
      expectedStatus: 200,
      body: { outcome: 'OVERTURNED', note: 'Synthetic correction.' },
    });
    expect(result.decided).toEqual(receipt);
    expect(result.success).toContain('Appeal overturned');
    expect(result.reloadRequired).toBeUndefined();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    { appealId: caseId, outcome: 'OVERTURNED', originalReversed: true },
    { appealId, outcome: 'UPHELD', originalReversed: false },
    { appealId, outcome: 'OVERTURNED', originalReversed: false },
  ])('does not report a missing or mismatched receipt as success (%s)', async (receipt) => {
    vi.mocked(api).mockResolvedValueOnce(receipt);
    const result = await decideAppeal(appealId, 'OVERTURNED', 'Synthetic correction.');
    expect(result.reloadRequired).toBe(true);
    expect(result.success).toBeUndefined();
    expect(result.decided).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('requires a note for an outcome that reverses the original', async () => {
    expect((await decideAppeal(appealId, 'OVERTURNED', ' ')).error).toContain('Explain');
    expect(api).not.toHaveBeenCalled();
  });

  it('assigns only after exact 204 and leaves queue refresh explicit', async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    expect((await assignAppeal(appealId)).success).toContain('Assigned to you');
    expect(api).toHaveBeenCalledExactlyOnceWith(`${queuePath}/assign`, {
      method: 'POST',
      expectedStatus: 204,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    new TypeError('offline'),
    new ApiError(503, undefined, 'Unavailable'),
    new ApiError(202, undefined, 'Unexpected success'),
    new ApiError(408, undefined, 'Uncertain timeout'),
  ])('requires a fresh queue after an uncertain assignment or decision (%s)', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    const assignment = await assignAppeal(appealId);
    const decision = await decideAppeal(appealId, 'UPHELD', '');
    expect(assignment.reloadRequired).toBe(true);
    expect(decision.reloadRequired).toBe(true);
    expect(assignment.success).toBeUndefined();
    expect(decision.decided).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('preserves a definite permission refusal but blocks stale assignment and repeat decision', async () => {
    vi.mocked(api)
      .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
      .mockRejectedValueOnce(new ApiError(409, undefined, 'Already decided'))
      .mockRejectedValueOnce(new ApiError(409, undefined, 'Already decided'));
    const denied = await decideAppeal(appealId, 'UPHELD', '');
    expect(denied.error).toContain('appeals:appeal:decide');
    expect(denied.reloadRequired).toBeUndefined();
    expect((await assignAppeal(appealId)).reloadRequired).toBe(true);
    expect((await decideAppeal(appealId, 'UPHELD', '')).reloadRequired).toBe(true);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
  it('does not confirm a contradictory nonempty assignment receipt', async () => {
    vi.mocked(api).mockResolvedValueOnce({ unexpected: true });
    const result = await assignAppeal(appealId);
    expect(result.reloadRequired).toBe(true);
    expect(result.success).toBeUndefined();
    expect(api).toHaveBeenCalledOnce();
  });
});
