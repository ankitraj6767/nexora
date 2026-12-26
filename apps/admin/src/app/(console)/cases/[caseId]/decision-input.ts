import { formInteger, formString } from '@/lib/form';
import { isUuid } from '@/lib/validate';
import {
  DECISION_ACTIONS,
  DURATION_REQUIRED,
  type DecisionAction,
  type DecisionOutcome,
} from '@/lib/types';

/** ModerationController.DecideRequest and DecisionService's maximum temporary action length. */
export const POLICY_RULE_MAX = 120;
export const RATIONALE_MAX = 2000;
export const DURATION_MAX_SECONDS = 365 * 24 * 60 * 60;

export interface DecisionCommand {
  action: DecisionAction;
  lockToken: string;
  policyRule: string;
  rationale?: string;
  durationSeconds?: number;
}

type DecisionInput =
  | { ok: true; caseId: string; command: DecisionCommand }
  | { ok: false; error: string; lockLost?: true };

function isDecisionAction(value: string): value is DecisionAction {
  return (DECISION_ACTIONS as readonly string[]).includes(value);
}

/** Availability follows actual enforcement support, not an optimistic policy label.
 * The backend still checks the authoritative case target before any mutation. */
export function decisionActionsForTarget(targetType: string): readonly DecisionAction[] {
  if (targetType !== 'PAGE' && targetType !== 'COMMUNITY') return DECISION_ACTIONS;
  return DECISION_ACTIONS.filter(
    (action) =>
      action !== 'CONTENT_LABEL_SENSITIVE' &&
      action !== 'CONTENT_LABEL_AGE_RESTRICTED' &&
      action !== 'CONTENT_REMOVAL' &&
      !(targetType === 'PAGE' && action === 'CONTENT_REACH_LIMIT'),
  );
}

export function decisionActionLabel(action: string, targetType: string): string | undefined {
  if (targetType === 'COMMUNITY' && action === 'CONTENT_REACH_LIMIT')
    return 'Content reach limit (recommendations only)';
  return undefined;
}

/**
 * The same normalized command is previewed in the confirmation and parsed again by the Server Action.
 * None of this authorizes a decision: the backend rechecks the case, permission, token and policy.
 */
export function readDecisionInput(formData: FormData): DecisionInput {
  const caseId = formString(formData, 'caseId');
  const lockToken = formString(formData, 'lockToken');
  const action = formString(formData, 'action');
  const policyRule = formString(formData, 'policyRule');
  const rationale = formString(formData, 'rationale');

  if (!isUuid(caseId) || !isUuid(lockToken)) {
    return {
      ok: false,
      lockLost: true,
      error: 'This page has lost its claim on the case. Re-claim it to decide.',
    };
  }
  if (!isDecisionAction(action)) {
    return { ok: false, error: 'Choose an action.' };
  }
  if (policyRule.length < 8) {
    return {
      ok: false,
      error:
        'Cite the specific rule broken, not a category. This is what the account is told and what their appeal is answered against.',
    };
  }
  if (policyRule.length > POLICY_RULE_MAX) {
    return {
      ok: false,
      error: `The policy citation can be at most ${POLICY_RULE_MAX} characters.`,
    };
  }
  if (rationale.length > RATIONALE_MAX) {
    return { ok: false, error: `The rationale can be at most ${RATIONALE_MAX} characters.` };
  }

  let durationSeconds: number | undefined;
  if (DURATION_REQUIRED.includes(action)) {
    const parsed = formInteger(formData, 'durationSeconds');
    if (parsed === null || parsed <= 0 || parsed > DURATION_MAX_SECONDS) {
      return {
        ok: false,
        error: 'Choose a temporary duration of 1 second to 365 days.',
      };
    }
    // The backend caps longer durations; refuse them here so the preview matches what it will apply.
    durationSeconds = parsed;
  }
  return {
    ok: true,
    caseId,
    command: {
      action,
      lockToken,
      policyRule,
      ...(rationale ? { rationale } : {}),
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string');
}

/** The API route binds the case. Its receipt must echo the selected action and specific policy citation. */
export function checkedDecisionOutcome(
  raw: unknown,
  command: DecisionCommand,
): DecisionOutcome | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const value = raw as Record<string, unknown>;
  if (
    typeof value.decisionId !== 'string' ||
    !UUID.test(value.decisionId) ||
    value.action !== command.action ||
    value.policyRule !== command.policyRule ||
    !stringList(value.labelsApplied) ||
    !stringList(value.restrictionsApplied) ||
    typeof value.strikeIssued !== 'boolean' ||
    typeof value.awaitingConfirmation !== 'boolean'
  ) {
    return null;
  }
  return {
    decisionId: value.decisionId,
    action: command.action,
    policyRule: command.policyRule,
    labelsApplied: value.labelsApplied,
    restrictionsApplied: value.restrictionsApplied,
    strikeIssued: value.strikeIssued,
    awaitingConfirmation: value.awaitingConfirmation,
  };
}
