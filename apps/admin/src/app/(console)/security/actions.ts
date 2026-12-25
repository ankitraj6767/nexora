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
  AccountRisk,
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

/**
 * Security review writes: signal triage, account risk, trust overrides and the link reputation list.
 *
 * Each maps to one route on `SecurityReviewController`; the permission named in a refusal is that route's.
 * Every write is audited by the server in its own transaction.
 */

const VERDICTS: readonly LinkVerdict[] = ['BLOCKED', 'SUSPICIOUS', 'ALLOWED'];
const TRUST_LEVELS: readonly TrustLevel[] = ['T0', 'T1', 'T2', 'T3', 'TR'];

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

export async function recomputeRisk(
  userId: string,
): Promise<ActionResult & { risk?: AccountRisk }> {
  if (!isUuid(userId)) {
    return { error: 'That is not a valid id.' };
  }
  let risk: AccountRisk;
  try {
    risk = await api<AccountRisk>(
      `/api/v1/admin/security/accounts/${encodeURIComponent(userId)}/risk/recompute`,
      { method: 'POST' },
    );
  } catch (error) {
    return describeFailure(error, 'security:alert:triage');
  }
  revalidatePath(`/security/accounts/${userId}`);
  return { risk, success: `Recomputed: score ${risk.score}, level ${risk.effectiveLevel}.` };
}

/** @param expiresAt ISO instant converted in the browser; required, at most 90 days out. */
export async function overrideTrust(
  userId: string,
  trustLevel: TrustLevel,
  expiresAt: string,
  reason: string,
): Promise<ActionResult & { risk?: AccountRisk }> {
  if (!isUuid(userId)) {
    return { error: 'That is not a valid id.' };
  }
  if (!TRUST_LEVELS.includes(trustLevel)) {
    return { error: 'Choose a trust level.', fieldErrors: { trustLevel: 'Choose a trust level.' } };
  }
  const expiry = new Date(expiresAt);
  if (Number.isNaN(expiry.getTime())) {
    return {
      error: 'Choose when the override ends.',
      fieldErrors: { expiresAt: 'An override needs an expiry.' },
    };
  }
  if (expiry.getTime() - Date.now() > TRUST_OVERRIDE_MAX_DAYS * 86_400_000) {
    return {
      error: `An override can run for at most ${TRUST_OVERRIDE_MAX_DAYS} days.`,
      fieldErrors: { expiresAt: `At most ${TRUST_OVERRIDE_MAX_DAYS} days out.` },
    };
  }
  const invalid = noteProblem(reason, APPROVAL_REASON_MIN);
  if (invalid) {
    return invalid;
  }
  let risk: AccountRisk;
  try {
    risk = await api<AccountRisk>(
      `/api/v1/admin/security/accounts/${encodeURIComponent(userId)}/trust-level`,
      {
        method: 'PUT',
        body: { trustLevel, expiresAt: expiry.toISOString(), reason: reason.trim() },
      },
    );
  } catch (error) {
    return describeFailure(error, 'security:trust-level:override');
  }
  revalidatePath(`/security/accounts/${userId}`);
  return {
    risk,
    success: `Pinned at ${trustLevel} until ${expiry.toUTCString()}. The computed level applies again after that.`,
  };
}

export async function clearTrustOverride(
  userId: string,
  justification: string,
): Promise<ActionResult & { risk?: AccountRisk }> {
  if (!isUuid(userId)) {
    return { error: 'That is not a valid id.' };
  }
  const invalid = noteProblem(justification, JUSTIFICATION_MIN);
  if (invalid) {
    return invalid;
  }
  let risk: AccountRisk;
  try {
    risk = await api<AccountRisk>(
      `/api/v1/admin/security/accounts/${encodeURIComponent(userId)}/trust-level`,
      { method: 'DELETE', justification: justification.trim() },
    );
  } catch (error) {
    return describeFailure(error, 'security:trust-level:override');
  }
  revalidatePath(`/security/accounts/${userId}`);
  return {
    risk,
    success: `Override removed. The computed level (${risk.effectiveLevel}) applies.`,
  };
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
