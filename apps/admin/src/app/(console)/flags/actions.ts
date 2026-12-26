'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { FlagRule, FlagRules, FlagView } from '@/lib/types';
import {
  canonicalRules,
  exactRollout,
  flagFromList,
  flagView,
  ruleList,
  rulesView,
  sameFlag,
  sameRules,
} from './receipt';

const PATH = '/api/v1/admin/flags';
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
type FlagResult = ActionResult & { flag?: FlagView; saved?: FlagRules; check?: true };
function unconfirmed(written: boolean): FlagResult {
  return {
    check: true,
    error: written
      ? 'The flag change could not be confirmed. Read the current configuration before another decision.'
      : 'The current flag configuration could not be confirmed. No write was attempted. Read the flag first.',
  };
}
function refusal(error: unknown, permission: string, written: boolean): FlagResult {
  if (
    error instanceof ApiError &&
    ((error.status === 400 && error.code === 'VALIDATION_FAILED' && error.fieldErrors.length > 0) ||
      (error.status === 401 && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) ||
      (error.status === 403 && ['FORBIDDEN', 'MFA_REQUIRED'].includes(error.code)) ||
      (error.status === 422 && error.code === 'UNPROCESSABLE'))
  )
    return describeFailure(error, permission);
  return unconfirmed(written);
}
function noteProblem(note: string): ActionResult | null {
  if (
    typeof note !== 'string' ||
    note.trim().length < JUSTIFICATION_MIN ||
    note.trim().length > REASON_MAX
  )
    return {
      error: `Write ${JUSTIFICATION_MIN} to ${REASON_MAX} characters saying why. It is recorded on the audit row for this change.`,
    };
  return null;
}
async function readFlag(key: string): Promise<FlagView | null> {
  return flagFromList(await api<unknown>(PATH, READ), key);
}
export async function reloadFlag(displayed: FlagView): Promise<FlagResult> {
  const target = flagView(displayed);
  if (!target) return { error: 'That is not a valid current flag.' };
  try {
    const flag = await readFlag(target.key);
    if (flag?.type !== target.type || flag.killSwitch !== target.killSwitch)
      return unconfirmed(false);
    return { flag };
  } catch (error) {
    return refusal(error, 'flags:read', false);
  }
}
export async function reloadFlagRules(displayed: FlagView): Promise<FlagResult> {
  const target = flagView(displayed);
  if (!target) return { error: 'That is not a valid current flag.' };
  try {
    const flag = await readFlag(target.key);
    if (flag?.type !== target.type || flag.killSwitch !== target.killSwitch)
      return unconfirmed(false);
    const saved = rulesView(
      await api<unknown>(`${PATH}/${encodeURIComponent(flag.key)}/rules`, READ),
      flag,
    );
    if (saved?.rules.length !== flag.ruleCount) return unconfirmed(false);
    return { flag, saved };
  } catch (error) {
    return refusal(error, 'flags:read', false);
  }
}
/** The note stays on the existing audited header; the server is the permission and publication authority. */
export async function setRollout(
  displayed: FlagView,
  enabled: boolean,
  rolloutPercent: number,
  note: string,
): Promise<FlagResult> {
  const prior = flagView(displayed);
  if (!prior || typeof enabled !== 'boolean')
    return { error: 'That is not a valid flag or switch value.' };
  if (!Number.isInteger(rolloutPercent) || rolloutPercent < 0 || rolloutPercent > 100)
    return { error: 'The rollout has to be a whole number from 0 to 100.' };
  const invalid = noteProblem(note);
  if (invalid) return invalid;
  const permission = prior.killSwitch ? 'flags:killswitch:write' : 'flags:write';
  try {
    const current = await readFlag(prior.key);
    if (!current || !sameFlag(current, prior)) return unconfirmed(false);
  } catch (error) {
    return refusal(error, permission, false);
  }
  try {
    const flag = flagView(
      await api<unknown>(`${PATH}/${encodeURIComponent(prior.key)}/rollout`, {
        method: 'PUT',
        expectedStatus: 200,
        body: { enabled, rolloutPercent },
        justification: note.trim(),
      }),
    );
    if (!flag || !exactRollout(flag, prior, enabled, rolloutPercent)) return unconfirmed(true);
    return {
      flag,
      success: flag.enabled
        ? `${flag.key} is on for ${flag.rolloutPercent}% of evaluations. Configuration saved.`
        : `${flag.key} is off. Configuration saved.`,
    };
  } catch (error) {
    return refusal(error, permission, true);
  }
}
export async function saveRules(
  displayed: FlagView,
  displayedRules: FlagRule[],
  rules: FlagRule[],
  note: string,
): Promise<FlagResult> {
  const prior = flagView(displayed),
    previous = ruleList(displayedRules);
  if (!prior || prior.type === 'KILL_SWITCH' || previous?.length !== prior.ruleCount)
    return { error: 'Review the current targeting configuration before editing.' };
  const invalid = noteProblem(note);
  if (invalid) return invalid;
  const draft = ruleList(rules);
  if (!draft)
    return { error: 'The targeting rule draft is invalid. Check each rule and its values.' };
  // Never silently discard a supplied blank or invalid value. The server still validates all business rules.
  const expected = canonicalRules(draft);
  const path = `${PATH}/${encodeURIComponent(prior.key)}/rules`;
  const permission = prior.killSwitch
    ? 'flags:targeting:write and flags:killswitch:write'
    : 'flags:targeting:write';
  try {
    const current = await readFlag(prior.key);
    if (!current || !sameFlag(current, prior)) return unconfirmed(false);
    const fresh = rulesView(await api<unknown>(path, READ), current);
    if (!fresh || !sameRules(fresh.rules, previous)) return unconfirmed(false);
  } catch (error) {
    return refusal(error, permission, false);
  }
  try {
    const saved = rulesView(
      await api<unknown>(path, {
        method: 'PUT',
        expectedStatus: 200,
        body: { rules: draft.map((r) => ({ ...r, values: r.values.map((v) => v.trim()) })) },
        justification: note.trim(),
      }),
      prior,
    );
    if (!saved || !sameRules(saved.rules, expected)) return unconfirmed(true);
    return {
      saved,
      success:
        saved.rules.length === 0
          ? `${saved.flagKey} has no targeting rules now; the percentage decides for everybody. Configuration saved.`
          : `${saved.flagKey} now has ${saved.rules.length} targeting rule(s). Configuration saved.`,
    };
  } catch (error) {
    return refusal(error, permission, true);
  }
}
