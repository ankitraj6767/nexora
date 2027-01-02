'use server';

import { api, ApiError } from '@/lib/api';
import { isUuid } from '../../../content/post-receipt';
import { readRuleSnapshot } from './context-read';
import {
  checkedBaseline,
  checkedRuleReceipt,
  matchesDraft,
  normalizedRuleDraft,
  ruleChanges,
  RULE_LIMIT,
  sameRule,
  sameRules,
  validRuleScope,
  type RuleScope,
  type RuleRow,
  type RuleDraft,
} from './rule-receipt';
export type RuleOutcome =
  | { status: 'saved'; rule: RuleRow; rules: RuleRow[] }
  | { status: 'rejected'; message: string }
  | { status: 'review'; message: string; outcome: 'not-sent' | 'unknown' };
const unknown: RuleOutcome = {
  status: 'review',
  outcome: 'unknown',
  message: 'The rule change could not be confirmed. Review current rules before trying again.',
};
const stale: RuleOutcome = {
  status: 'review',
  outcome: 'not-sent',
  message:
    'The current rules or your management role changed. No edit was attempted. Review current details.',
};
function rejection(error: unknown): RuleOutcome {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 404, 408, 409].includes(error.status)
  )
    return { status: 'rejected', message: error.readable };
  return unknown;
}
export async function reviewRules(scope: RuleScope) {
  if (!validRuleScope(scope)) return { status: 'unavailable' as const };
  return readRuleSnapshot(scope);
}
async function preflight(scope: RuleScope, baseline: unknown) {
  const expected = checkedBaseline(baseline);
  if (!validRuleScope(scope) || !expected) return null;
  try {
    const latest = await readRuleSnapshot(scope);
    return latest.status === 'ready' && sameRules(expected, latest.value) ? latest.value : null;
  } catch {
    return null;
  }
}
async function verifyReceipt(scope: RuleScope, rule: RuleRow): Promise<RuleOutcome> {
  try {
    const latest = await readRuleSnapshot(scope);
    if (latest.status === 'ready' && latest.value.some((current) => sameRule(rule, current)))
      return { status: 'saved', rule, rules: latest.value };
  } catch {
    // A lost follow-up receipt cannot turn a completed write into a definitive rejection.
  }
  return unknown;
}
export async function addRule(
  scope: RuleScope,
  baseline: RuleRow[],
  draft: RuleDraft,
): Promise<RuleOutcome> {
  const requested = normalizedRuleDraft(draft);
  if (!requested)
    return {
      status: 'rejected',
      message: 'Enter a title (1–160 characters) and optional description (up to 1000).',
    };
  const current = await preflight(scope, baseline);
  if (!current) return stale;
  if (current.length >= RULE_LIMIT)
    return { status: 'rejected', message: 'A community can have up to 20 rules.' };
  try {
    const rule = checkedRuleReceipt(
      await api<unknown>(`/api/v1/communities/${encodeURIComponent(scope.communityId)}/rules`, {
        method: 'POST',
        body: requested,
        expectedStatus: 201,
        noRetry: true,
      }),
    );
    const max = current.reduce((high, row) => Math.max(high, row.number), 0);
    if (
      !rule ||
      current.some((row) => row.id.toLowerCase() === rule.id.toLowerCase()) ||
      rule.number <= max ||
      !matchesDraft(rule, requested)
    )
      return unknown;
    return await verifyReceipt(scope, rule);
  } catch (error) {
    return rejection(error);
  }
}
export async function editRule(
  scope: RuleScope,
  baseline: RuleRow[],
  ruleId: string,
  draft: RuleDraft,
): Promise<RuleOutcome> {
  const requested = normalizedRuleDraft(draft);
  if (!requested || !isUuid(ruleId))
    return { status: 'rejected', message: 'Enter a valid rule title and description.' };
  const current = await preflight(scope, baseline);
  if (!current) return stale;
  const target = current.find((row) => row.id === ruleId);
  if (!target) return stale;
  const changes = ruleChanges(target, requested);
  if (!Object.keys(changes).length) return { status: 'saved', rule: target, rules: current };
  try {
    const rule = checkedRuleReceipt(
      await api<unknown>(
        `/api/v1/communities/${encodeURIComponent(scope.communityId)}/rules/${encodeURIComponent(ruleId)}`,
        {
          method: 'PATCH',
          body: changes,
          expectedStatus: 200,
          noRetry: true,
        },
      ),
    );
    if (rule?.id !== target.id || rule.number !== target.number || !matchesDraft(rule, requested))
      return unknown;
    return await verifyReceipt(scope, rule);
  } catch (error) {
    return rejection(error);
  }
}
