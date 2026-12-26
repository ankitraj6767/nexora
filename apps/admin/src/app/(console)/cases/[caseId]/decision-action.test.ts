import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { ApiError, api } from '@/lib/api';
import { decide } from './actions';
import {
  DURATION_MAX_SECONDS,
  readDecisionInput,
  decisionActionsForTarget,
  decisionActionLabel,
} from './decision-input';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const caseId = '00000000-0000-4000-8000-000000000001';
const lockToken = '00000000-0000-4000-8000-000000000002';
const decisionId = '00000000-0000-4000-8000-000000000003';
const policyRule = 'spam.unsolicited-bulk-content';
const path = `/api/v1/moderation/cases/${caseId}/decision`;
const receipt = {
  decisionId,
  action: 'FEATURE_RESTRICTION',
  policyRule,
  labelsApplied: [],
  restrictionsApplied: ['FEATURE'],
  strikeIssued: false,
  awaitingConfirmation: false,
};

function form(overrides: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    caseId,
    lockToken,
    action: 'FEATURE_RESTRICTION',
    policyRule: ` ${policyRule} `,
    rationale: ' Synthetic review. ',
    durationSeconds: '1800',
    ...overrides,
  })) {
    data.set(key, value);
  }
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('decision preview and command', () => {
  it('offers only actively supported page/community content actions and preserves ordinary decisions', () => {
    const page = decisionActionsForTarget('PAGE');
    const community = decisionActionsForTarget('COMMUNITY');
    for (const action of [
      'CONTENT_LABEL_SENSITIVE',
      'CONTENT_LABEL_AGE_RESTRICTED',
      'CONTENT_REMOVAL',
    ] as const) {
      expect(page).not.toContain(action);
      expect(community).not.toContain(action);
      expect(decisionActionsForTarget('POST')).toContain(action);
    }
    expect(page).not.toContain('CONTENT_REACH_LIMIT');
    expect(community).toContain('CONTENT_REACH_LIMIT');
    expect(decisionActionLabel('CONTENT_REACH_LIMIT', 'COMMUNITY')).toBe(
      'Content reach limit (recommendations only)',
    );
    for (const target of ['PAGE', 'COMMUNITY', 'POST', 'PROFILE']) {
      expect(decisionActionsForTarget(target)).toContain('NO_ACTION');
      expect(decisionActionsForTarget(target)).toContain('WARNING');
      expect(decisionActionsForTarget(target)).toContain('PERMANENT_BAN');
    }
  });

  it('normalizes the same exact fields the confirmation previews and server action sends', async () => {
    const input = readDecisionInput(form());
    expect(input).toEqual({
      ok: true,
      caseId,
      command: {
        action: 'FEATURE_RESTRICTION',
        lockToken,
        policyRule,
        rationale: 'Synthetic review.',
        durationSeconds: 1800,
      },
    });
    vi.mocked(api).mockResolvedValueOnce(receipt);
    expect(await decide({}, form())).toEqual({ outcome: receipt });
    expect(api).toHaveBeenCalledExactlyOnceWith(path, {
      method: 'POST',
      expectedStatus: 201,
      body: {
        action: 'FEATURE_RESTRICTION',
        lockToken,
        policyRule,
        rationale: 'Synthetic review.',
        durationSeconds: 1800,
      },
    });
    // The verified receipt must reach the client before a fresh case/history fetch.
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([{ caseId: '../wrong' }, { lockToken: 'bad' }])(
    'refuses a malformed claim reference before any write',
    async (override) => {
      expect(await decide({}, form(override))).toMatchObject({ lockLost: true });
      expect(api).not.toHaveBeenCalled();
    },
  );

  it('ignores duration and blank rationale when the selected action does not use them', () => {
    expect(readDecisionInput(form({ action: 'NO_ACTION', rationale: '' }))).toEqual({
      ok: true,
      caseId,
      command: { action: 'NO_ACTION', lockToken, policyRule },
    });
  });

  it.each<Record<string, string>>([
    { action: 'ADMIN' },
    { policyRule: 'spam' },
    { policyRule: 'x'.repeat(121) },
    { rationale: 'x'.repeat(2001) },
    { durationSeconds: '0' },
    { durationSeconds: '1e3' },
    { durationSeconds: String(DURATION_MAX_SECONDS + 1) },
  ])('rejects malformed or misleading preview input without a write (%s)', async (override) => {
    expect(readDecisionInput(form(override)).ok).toBe(false);
    expect((await decide({}, form(override))).error).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });

  it('allows exactly the server maximum rather than previewing a silently capped longer action', () => {
    const valid = readDecisionInput(form({ durationSeconds: String(DURATION_MAX_SECONDS) }));
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.command.durationSeconds).toBe(DURATION_MAX_SECONDS);
  });

  it('treats a missing lock token as a lost claim before contacting the API', async () => {
    const result = await decide({}, form({ lockToken: '' }));
    expect(result.lockLost).toBe(true);
    expect(api).not.toHaveBeenCalled();
  });
});

describe('decision receipt and stale claim', () => {
  it('native unsupported enforcement refuses success and requires current case review', async () => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(
        501,
        { error: { code: 'NOT_IMPLEMENTED', message: 'Not implemented' } },
        'Not implemented',
      ),
    );
    const result = await decide({}, form({ action: 'CONTENT_REMOVAL' }));
    expect(result.unconfirmed).toBe(true);
    expect(result.error).toContain('not implemented for the target');
    expect(result.outcome).toBeUndefined();
    expect(api).toHaveBeenCalledOnce();
  });

  it('shows the specific correction constraint so the independent reviewer can choose a lower penalty', async () => {
    const message = 'The replacement restriction must end no later than the original restriction.';
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(
        400,
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Some of the information you entered is not valid.',
            details: [{ field: 'durationSeconds', code: 'APPEAL_REDUCTION_REQUIRED', message }],
          },
        },
        '',
      ),
    );
    expect(await decide({}, form())).toEqual({ error: message });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    new ApiError(409, { error: { code: 'CASE_LOCKED', message: 'Locked' } }, ''),
    new ApiError(403, { error: { code: 'CASE_NOT_ASSIGNED', message: 'Not assigned' } }, ''),
    new ApiError(404, { error: { code: 'CASE_NOT_FOUND', message: 'Unavailable' } }, ''),
  ])('requires a new claim after an explicit stale assignment refusal (%s)', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    const result = await decide({}, form());
    expect(result).toEqual({ lockLost: true, error: error.message });
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('does not report an unavailable permission as a recorded decision or a stale claim', async () => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
    expect(await decide({}, form())).toEqual({ error: 'Denied' });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    { ...receipt, action: 'PERMANENT_BAN' },
    { ...receipt, policyRule: 'different.rule' },
    { ...receipt, decisionId: '' },
    { ...receipt, labelsApplied: null },
  ])('does not report a malformed or mismatched receipt as success (%s)', async (raw) => {
    vi.mocked(api).mockResolvedValueOnce(raw);
    const result = await decide({}, form());
    expect(result.unconfirmed).toBe(true);
    expect(result.outcome).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    new TypeError('offline'),
    new ApiError(503, undefined, 'Unavailable'),
    new ApiError(200, undefined, 'Unexpected success'),
    new ApiError(408, undefined, 'Uncertain timeout'),
    new ApiError(409, undefined, 'Uncertain conflict'),
  ])('does not replay or claim success after uncertain transmission (%s)', async (error) => {
    vi.mocked(api).mockRejectedValueOnce(error);
    const result = await decide({}, form());
    expect(result.unconfirmed).toBe(true);
    expect(result.outcome).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('preserves the server awaiting-confirmation flag for severe enforcement', async () => {
    vi.mocked(api).mockResolvedValueOnce({
      ...receipt,
      action: 'PERMANENT_BAN',
      restrictionsApplied: [],
      awaitingConfirmation: true,
    });
    const result = await decide({}, form({ action: 'PERMANENT_BAN' }));
    expect(result.outcome?.awaitingConfirmation).toBe(true);
    expect(result.outcome?.restrictionsApplied).toEqual([]);
  });
});
