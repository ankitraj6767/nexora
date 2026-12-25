'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import {
  APPROVAL_REASON_MIN,
  JUSTIFICATION_MIN,
  NOTE_MIN,
  REASON_MAX,
  TRUST_OVERRIDE_MAX_DAYS,
} from '@/lib/limits';
import { isUuid } from '@/lib/validate';
import type {
  LinkCheckResult,
  LinkReputationEntry,
  LinkVerdict,
  ProfileView,
  TrustLevel,
} from '@/lib/types';
import {
  targetView,
  exactPreflight,
  exactTriage,
  statusFor,
  type SignalTarget,
  type TriageOutcome,
} from './signal-receipt';
import {
  TRUST_LEVELS,
  currentRisk,
  exactRiskPreflight,
  exactPin,
  exactClear,
  exactRecompute,
  riskView,
  type RiskTarget,
} from './risk-receipt';

/**
 * Security review writes: signal triage, account risk, trust overrides and the link reputation list.
 *
 * Each maps to one route on `SecurityReviewController`; the permission named in a refusal is that route's.
 * Every write is audited by the server in its own transaction.
 */

const VERDICTS: readonly LinkVerdict[] = ['BLOCKED', 'SUSPICIOUS', 'ALLOWED'];

function noteProblem(note: string, min = NOTE_MIN): ActionResult | null {
  const length = note.trim().length;
  return length < min || length > REASON_MAX
    ? { error: `Write ${min} to ${REASON_MAX} characters.` }
    : null;
}

// ---------------------------------------------------------------- signals

export type TriageActionResult = ActionResult & { signal?: SignalTarget; check?: true };
const TRIAGE_PERMISSION = 'security:alert:triage';
const TRIAGE_READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
function unconfirmedTriage(written: boolean): TriageActionResult {
  return {
    check: true,
    error: written
      ? 'The triage decision could not be confirmed. Refresh the current signal before another decision.'
      : 'The current signal or actor could not be confirmed. No triage was attempted. Refresh the signal.',
  };
}
function triageRefusal(error: unknown, written: boolean): TriageActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  )
    return describeFailure(error, TRIAGE_PERMISSION);
  return unconfirmedTriage(written);
}
export async function triageSignal(
  displayed: SignalTarget,
  outcome: TriageOutcome,
  note: string,
): Promise<TriageActionResult> {
  const target = targetView(displayed);
  if (
    !target ||
    !['acknowledge', 'dismiss'].includes(outcome) ||
    target.status === statusFor(outcome)
  ) {
    return { error: 'That is not a valid signal or new triage outcome.' };
  }
  if (typeof note !== 'string') return { error: 'Write a valid triage note.' };
  const invalid = noteProblem(note);
  if (invalid) return invalid;
  const trimmed = note.trim();
  const path = `/api/v1/admin/security/signals/${encodeURIComponent(target.id)}`;
  let actor: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', TRIAGE_READ);
    if (!isUuid(me?.userId)) return unconfirmedTriage(false);
    actor = me.userId;
    if (!exactPreflight(await api<unknown>(path, TRIAGE_READ), target, outcome))
      return unconfirmedTriage(false);
  } catch (error) {
    return triageRefusal(error, false);
  }
  try {
    const signal = exactTriage(
      await api<unknown>(`${path}/${outcome}`, {
        method: 'POST',
        expectedStatus: 200,
        body: { note: trimmed },
      }),
      target,
      outcome,
      actor,
      trimmed,
    );
    if (signal)
      return {
        signal,
        success:
          outcome === 'acknowledge'
            ? 'Acknowledged: marked as real and being handled.'
            : signal.subjectUserId
              ? 'Dismissed: kept on the record, and excluded from the next account risk recompute.'
              : 'Dismissed: kept on the record. No account is linked to this signal.',
      };
  } catch (error) {
    return triageRefusal(error, true);
  }
  return unconfirmedTriage(true);
}

// ---------------------------------------------------------------- account risk

export type RiskActionResult = ActionResult & { risk?: RiskTarget; check?: true };
const RISK_READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
function riskPath(target: RiskTarget) {
  return `/api/v1/admin/security/accounts/${encodeURIComponent(target.userId)}`;
}
function unconfirmedRisk(written: boolean): RiskActionResult {
  return {
    check: true,
    error: written
      ? 'The account risk action could not be confirmed. Read the current account risk before another action.'
      : 'The exact account risk or staff actor could not be confirmed. No change was attempted. Read the current account risk.',
  };
}
function riskRefusal(error: unknown, permission: string, written: boolean): RiskActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  )
    return describeFailure(error, permission);
  return unconfirmedRisk(written);
}
export async function reloadRisk(displayed: RiskTarget): Promise<RiskActionResult> {
  const target = riskView(displayed);
  if (!target) return { error: 'That is not a valid account risk.' };
  try {
    const risk = currentRisk(await api<unknown>(`${riskPath(target)}/risk`, RISK_READ), target);
    return risk
      ? { risk }
      : { check: true, error: 'The current account risk could not be confirmed. Read it again.' };
  } catch (error) {
    return riskRefusal(error, 'security:alert:read', false);
  }
}
async function currentActor(target: RiskTarget): Promise<string | null> {
  const me = await api<ProfileView>('/api/v1/users/me', RISK_READ);
  if (!isUuid(me?.userId)) return null;
  return exactRiskPreflight(await api<unknown>(`${riskPath(target)}/risk`, RISK_READ), target)
    ? me.userId
    : null;
}
export async function recomputeRisk(displayed: RiskTarget): Promise<RiskActionResult> {
  const target = riskView(displayed);
  if (!target) return { error: 'That is not a valid account risk.' };
  const permission = 'security:alert:triage';
  try {
    if (!(await currentActor(target))) return unconfirmedRisk(false);
  } catch (error) {
    return riskRefusal(error, permission, false);
  }
  try {
    const risk = exactRecompute(
      await api<unknown>(`${riskPath(target)}/risk/recompute`, {
        method: 'POST',
        expectedStatus: 200,
      }),
      target,
    );
    if (risk)
      return {
        risk,
        success: `Recomputed: score ${risk.score}, level ${risk.effectiveLevel}.${risk.stale ? ' Newer evidence has marked the assessment stale.' : ''}`,
      };
  } catch (error) {
    return riskRefusal(error, permission, true);
  }
  return unconfirmedRisk(true);
}
/** Expiry, self-target rules and the write permission remain enforced by the server. */
export async function overrideTrust(
  displayed: RiskTarget,
  trustLevel: TrustLevel,
  expiresAt: string,
  reason: string,
): Promise<RiskActionResult> {
  const target = riskView(displayed);
  if (!target) return { error: 'That is not a valid account risk.' };
  if (!TRUST_LEVELS.includes(trustLevel))
    return { error: 'Choose a trust level.', fieldErrors: { trustLevel: 'Choose a trust level.' } };
  if (typeof expiresAt !== 'string') return { error: 'Choose a valid expiry.' };
  const expiry = new Date(expiresAt);
  if (Number.isNaN(expiry.getTime()))
    return {
      error: 'Choose when the override ends.',
      fieldErrors: { expiresAt: 'An override needs an expiry.' },
    };
  if (expiry.getTime() - Date.now() > TRUST_OVERRIDE_MAX_DAYS * 86400000)
    return {
      error: `An override can run for at most ${TRUST_OVERRIDE_MAX_DAYS} days.`,
      fieldErrors: { expiresAt: `At most ${TRUST_OVERRIDE_MAX_DAYS} days out.` },
    };
  if (typeof reason !== 'string') return { error: 'Write a valid reason.' };
  const invalid = noteProblem(reason, APPROVAL_REASON_MIN);
  if (invalid) return invalid;
  const permission = 'security:trust-level:override';
  const trimmed = reason.trim();
  let actor: string | null;
  try {
    actor = await currentActor(target);
    if (!actor) return unconfirmedRisk(false);
  } catch (error) {
    return riskRefusal(error, permission, false);
  }
  try {
    const risk = exactPin(
      await api<unknown>(`${riskPath(target)}/trust-level`, {
        method: 'PUT',
        expectedStatus: 200,
        body: { trustLevel, expiresAt: expiry.toISOString(), reason: trimmed },
      }),
      target,
      actor,
      trustLevel,
      expiry.toISOString(),
      trimmed,
    );
    if (risk)
      return {
        risk,
        success: `Pinned at ${trustLevel} until ${expiry.toUTCString()}. The computed level applies again after that.`,
      };
  } catch (error) {
    return riskRefusal(error, permission, true);
  }
  return unconfirmedRisk(true);
}
export async function clearTrustOverride(
  displayed: RiskTarget,
  justification: string,
): Promise<RiskActionResult> {
  const target = riskView(displayed);
  if (!target?.override) return { error: 'That is not a valid account with a current override.' };
  if (typeof justification !== 'string') return { error: 'Write a valid reason.' };
  const invalid = noteProblem(justification, JUSTIFICATION_MIN);
  if (invalid) return invalid;
  const permission = 'security:trust-level:override';
  try {
    if (!(await currentActor(target))) return unconfirmedRisk(false);
  } catch (error) {
    return riskRefusal(error, permission, false);
  }
  try {
    const risk = exactClear(
      await api<unknown>(`${riskPath(target)}/trust-level`, {
        method: 'DELETE',
        expectedStatus: 200,
        justification: justification.trim(),
      }),
      target,
    );
    if (risk)
      return {
        risk,
        success: `Override removed. The computed level (${risk.effectiveLevel}) applies.`,
      };
  } catch (error) {
    return riskRefusal(error, permission, true);
  }
  return unconfirmedRisk(true);
}

// ---------------------------------------------------------------- link reputation

export async function checkLink(url: string): Promise<ActionResult & { check?: LinkCheckResult }> {
  const trimmed = url.trim();
  if (trimmed === '' || trimmed.length > 2048) {
    return { error: 'Enter a link or a domain.' };
  }
  try {
    const check = await api<LinkCheckResult>(
      `/api/v1/admin/security/link-reputation/check?url=${encodeURIComponent(trimmed)}`,
    );
    return { check };
  } catch (error) {
    return describeFailure(error, 'security:blocklist:write');
  }
}

export async function addLinkEntry(
  domain: string,
  verdict: LinkVerdict,
  reason: string,
  expiresAt: string,
): Promise<ActionResult & { entry?: LinkReputationEntry }> {
  const trimmed = domain.trim();
  if (trimmed === '' || trimmed.length > 2048) {
    return { error: 'Enter a domain.', fieldErrors: { domain: 'Enter a domain or a link.' } };
  }
  if (!VERDICTS.includes(verdict)) {
    return { error: 'Choose BLOCKED, SUSPICIOUS or ALLOWED.' };
  }
  const invalid = noteProblem(reason);
  if (invalid) {
    return invalid;
  }
  if (expiresAt && Number.isNaN(new Date(expiresAt).getTime())) {
    return { error: 'That expiry is not a valid time.' };
  }
  let entry: LinkReputationEntry;
  try {
    entry = await api<LinkReputationEntry>('/api/v1/admin/security/link-reputation', {
      method: 'POST',
      body: {
        domain: trimmed,
        verdict,
        reason: reason.trim(),
        ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
      },
    });
  } catch (error) {
    return describeFailure(error, 'security:blocklist:write');
  }
  revalidatePath('/security/links');
  return { entry, success: `${entry.domain} is now ${entry.verdict}.` };
}

export async function updateLinkEntry(
  entryId: string,
  verdict: LinkVerdict,
  reason: string,
  expiresAt: string,
): Promise<ActionResult & { entry?: LinkReputationEntry }> {
  if (!isUuid(entryId)) {
    return { error: 'That is not a valid id.' };
  }
  if (!VERDICTS.includes(verdict)) {
    return { error: 'Choose BLOCKED, SUSPICIOUS or ALLOWED.' };
  }
  const invalid = noteProblem(reason);
  if (invalid) {
    return invalid;
  }
  if (expiresAt && Number.isNaN(new Date(expiresAt).getTime())) {
    return { error: 'That expiry is not a valid time.' };
  }
  let entry: LinkReputationEntry;
  try {
    entry = await api<LinkReputationEntry>(
      `/api/v1/admin/security/link-reputation/${encodeURIComponent(entryId)}`,
      {
        method: 'PATCH',
        body: {
          verdict,
          reason: reason.trim(),
          ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : { clearExpiry: true }),
        },
      },
    );
  } catch (error) {
    return describeFailure(error, 'security:blocklist:write');
  }
  revalidatePath('/security/links');
  return { entry, success: `${entry.domain} is now ${entry.verdict}.` };
}

export async function deleteLinkEntry(
  entryId: string,
  justification: string,
): Promise<ActionResult> {
  if (!isUuid(entryId)) {
    return { error: 'That is not a valid id.' };
  }
  const invalid = noteProblem(justification, JUSTIFICATION_MIN);
  if (invalid) {
    return invalid;
  }
  try {
    await api<void>(`/api/v1/admin/security/link-reputation/${encodeURIComponent(entryId)}`, {
      method: 'DELETE',
      justification: justification.trim(),
    });
  } catch (error) {
    return describeFailure(error, 'security:blocklist:write');
  }
  revalidatePath('/security/links');
  return { success: 'Removed. Links to that domain are judged by the remaining entries.' };
}
