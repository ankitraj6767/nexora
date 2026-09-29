'use server';

import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN } from '@/lib/limits';
import type {
  FlagRule,
  FlagRuleDimension,
  FlagRuleOperator,
  FlagRules,
  FlagView,
} from '@/lib/types';

/** Flag keys as the store writes them: lower-case, dotted, hyphenated. Anything else is not a key. */
const FLAG_KEY = /^[a-z0-9][a-z0-9.-]{0,99}$/;

/**
 * Sets a flag's master switch and rollout percentage.
 *
 * <h2>The audit note travels as the justification header</h2>
 * `PUT /admin/flags/{key}/rollout` is `audited = true` but has no justification requirement and no note
 * field in its body. The audit backstop (`AuditEnforcementInterceptor`) records the
 * `X-Nexora-Justification` header on the row it writes, so that is where the operator's note goes — the
 * one place it is actually persisted. The console requires it even though the server does not, because a
 * rollout change with no stated reason is the first thing an incident review asks about.
 *
 * <h2>Kill switches are the same route with a stricter permission</h2>
 * The handler additionally requires `flags:killswitch:write` when the stored flag is a kill switch. The
 * permission named in a refusal is chosen accordingly.
 *
 * <h2>Success means published</h2>
 * The server invalidates the flag cache before responding and fails the request if it cannot, so a `200`
 * here means every instance will see the change — the console does not need to hedge its success message.
 */
export async function setRollout(
  flagKey: string,
  killSwitch: boolean,
  enabled: boolean,
  rolloutPercent: number,
  note: string,
): Promise<ActionResult & { flag?: FlagView }> {
  if (!FLAG_KEY.test(flagKey)) {
    return { error: 'That is not a flag key.' };
  }
  if (!Number.isInteger(rolloutPercent) || rolloutPercent < 0 || rolloutPercent > 100) {
    return { error: 'The rollout has to be a whole number from 0 to 100.' };
  }
  if (note.trim().length < JUSTIFICATION_MIN) {
    return {
      error: `Write at least ${JUSTIFICATION_MIN} characters saying why. It is recorded on the audit row for this change.`,
    };
  }
  let flag: FlagView;
  try {
    flag = await api<FlagView>(`/api/v1/admin/flags/${encodeURIComponent(flagKey)}/rollout`, {
      method: 'PUT',
      body: { enabled, rolloutPercent },
      justification: note.trim(),
    });
  } catch (error) {
    return describeFailure(error, killSwitch ? 'flags:killswitch:write' : 'flags:write');
  }
  revalidatePath('/flags');
  return {
    flag,
    success: flag.enabled
      ? `${flag.key} is on for ${flag.rolloutPercent}% of evaluations. Published to every instance.`
      : `${flag.key} is off. Published to every instance.`,
  };
}

/** Mirrors `FlagRuleValidator`: the server re-checks all of it and its field errors come back keyed `rules[i].…`. */
const RULE_LIMITS = { rules: 50, accountIds: 500, values: 250 } as const;
const DIMENSIONS: readonly FlagRuleDimension[] = [
  'USER_ID',
  'PLATFORM',
  'COUNTRY',
  'APP_VERSION',
  'ROLE',
  'TRUST_LEVEL',
  'REGION',
];
const OPERATORS: readonly FlagRuleOperator[] = ['IN', 'NOT_IN', 'GTE', 'LT'];

/**
 * Replaces a flag's targeting rules — the whole ordered list, which is the unit the server stores.
 *
 * `PUT /admin/flags/{key}/rules` needs `flags:targeting:write` (and `flags:killswitch:write` for a release flag
 * marked kill switch). Like the rollout, the operator's note travels as the justification header and is the
 * reason on the audit row, and a `200` means the change was published to every instance.
 */
export async function saveRules(
  flagKey: string,
  killSwitch: boolean,
  rules: FlagRule[],
  note: string,
): Promise<ActionResult & { saved?: FlagRules }> {
  if (!FLAG_KEY.test(flagKey)) {
    return { error: 'That is not a flag key.' };
  }
  if (note.trim().length < JUSTIFICATION_MIN) {
    return {
      error: `Write at least ${JUSTIFICATION_MIN} characters saying why. It is recorded on the audit row for this change.`,
    };
  }
  if (!Array.isArray(rules) || rules.length > RULE_LIMITS.rules) {
    return { error: `A flag can have at most ${RULE_LIMITS.rules} targeting rules.` };
  }
  const fieldErrors: Record<string, string> = {};
  rules.forEach((rule, index) => {
    const cap = rule.dimension === 'USER_ID' ? RULE_LIMITS.accountIds : RULE_LIMITS.values;
    if (!DIMENSIONS.includes(rule.dimension)) {
      fieldErrors[`rules[${index}].dimension`] = 'Choose what the rule matches on.';
    }
    if (!OPERATORS.includes(rule.operator)) {
      fieldErrors[`rules[${index}].operator`] = 'Choose how it compares.';
    }
    if (!Array.isArray(rule.values) || rule.values.length === 0) {
      fieldErrors[`rules[${index}].values`] = 'A rule needs at least one value.';
    } else if (rule.values.length > cap) {
      fieldErrors[`rules[${index}].values`] = `A rule can list at most ${cap} values.`;
    }
  });
  if (Object.keys(fieldErrors).length > 0) {
    return { error: 'Fix the highlighted rules.', fieldErrors };
  }
  let saved: FlagRules;
  try {
    saved = await api<FlagRules>(`/api/v1/admin/flags/${encodeURIComponent(flagKey)}/rules`, {
      method: 'PUT',
      body: {
        rules: rules.map((rule) => ({
          dimension: rule.dimension,
          operator: rule.operator,
          values: rule.values.map((value) => value.trim()).filter(Boolean),
          result: rule.result,
        })),
      },
      justification: note.trim(),
    });
  } catch (error) {
    return describeFailure(
      error,
      killSwitch ? 'flags:targeting:write and flags:killswitch:write' : 'flags:targeting:write',
    );
  }
  revalidatePath('/flags');
  return {
    saved,
    success:
      saved.rules.length === 0
        ? `${saved.flagKey} has no targeting rules now; the percentage decides for everybody. Published to every instance.`
        : `${saved.flagKey} now has ${saved.rules.length} targeting rule(s). Published to every instance.`,
  };
}
