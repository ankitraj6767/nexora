'use server';

import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { APPROVAL_REASON_MIN, NOTE_MIN, REASON_MAX } from '@/lib/limits';
import { isUuid } from '@/lib/validate';
import type { Approval, Role } from '@/lib/types';

/**
 * Two-person approvals: asking, and the second person's answer.
 *
 * <h2>Who may do what, and where it is enforced</h2>
 * Deciding needs `admin:approval:grant` *and* the permission the action itself needs, and nobody decides
 * their own request or a request about themselves — all of that is `ApprovalService`, and a refusal comes
 * back as the server's sentence. The console only hides the controls that are refused by identity alone
 * (approving your own request, cancelling somebody else's), because those are facts it knows rather than
 * roles it would be guessing.
 *
 * Approving and requesting are step-up protected on the server; the client wraps them in `useStepUp`.
 */

/** Roles that need a second approver. Mirrors `ApprovalService.requestRoleGrant`. */
const APPROVAL_ROLES: readonly Role[] = ['TRUST_SAFETY_ADMIN', 'ADMIN', 'SUPER_ADMIN'];

function noteProblem(note: string): ActionResult | null {
  const length = note.trim().length;
  if (length < NOTE_MIN || length > REASON_MAX) {
    return {
      error: `Write ${NOTE_MIN} to ${REASON_MAX} characters. It is recorded on the request.`,
    };
  }
  return null;
}

async function decide(
  approvalId: string,
  verb: 'approve' | 'reject' | 'cancel',
  note: string,
): Promise<ActionResult & { approval?: Approval }> {
  if (!isUuid(approvalId)) {
    return { error: 'That is not a valid id.' };
  }
  const invalid = noteProblem(note);
  if (invalid) {
    return invalid;
  }
  let approval: Approval;
  try {
    approval = await api<Approval>(
      `/api/v1/admin/approvals/${encodeURIComponent(approvalId)}/${verb}`,
      { method: 'POST', body: { note: note.trim() } },
    );
  } catch (error) {
    return describeFailure(
      error,
      verb === 'cancel' ? 'admin:role:grant or admin:user:state:write' : 'admin:approval:grant',
    );
  }
  revalidatePath('/approvals');
  const done =
    verb === 'approve'
      ? approval.executedAt
        ? 'Approved and carried out.'
        : 'Approved.'
      : verb === 'reject'
        ? 'Rejected. Nothing was changed.'
        : 'Cancelled. Nothing was changed.';
  return { approval, success: done };
}

export async function approveRequest(approvalId: string, note: string) {
  return decide(approvalId, 'approve', note);
}

export async function rejectRequest(approvalId: string, note: string) {
  return decide(approvalId, 'reject', note);
}

export async function cancelRequest(approvalId: string, note: string) {
  return decide(approvalId, 'cancel', note);
}

/**
 * Asks for a TRUST_SAFETY_ADMIN, ADMIN or SUPER_ADMIN grant.
 *
 * @param expiresAt ISO instant (converted in the browser), or empty. Required and at most 7 days out for
 *   SUPER_ADMIN; at most 365 days otherwise. The server enforces both and names the field.
 */
export async function requestRoleGrant(
  targetUserId: string,
  role: Role,
  expiresAt: string,
  justification: string,
): Promise<ActionResult & { approval?: Approval }> {
  if (!isUuid(targetUserId)) {
    return { error: 'Enter the account id (a UUID) of the person the role is for.' };
  }
  if (!APPROVAL_ROLES.includes(role)) {
    return {
      error: 'Only Trust & Safety admin, Admin and Super admin grants go through approval.',
    };
  }
  const trimmed = justification.trim();
  if (trimmed.length < APPROVAL_REASON_MIN || trimmed.length > REASON_MAX) {
    return { error: `Write ${APPROVAL_REASON_MIN} to ${REASON_MAX} characters explaining why.` };
  }
  if (expiresAt && Number.isNaN(new Date(expiresAt).getTime())) {
    return { error: 'That expiry is not a valid time.' };
  }
  let approval: Approval;
  try {
    approval = await api<Approval>('/api/v1/admin/approvals/role-grants', {
      method: 'POST',
      body: {
        targetUserId,
        role,
        justification: trimmed,
        ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
      },
    });
  } catch (error) {
    return describeFailure(error, 'admin:role:grant');
  }
  revalidatePath('/approvals');
  return {
    approval,
    success: `Requested. A second person with admin:approval:grant has until ${new Date(approval.expiresAt).toUTCString()} to decide.`,
  };
}

/** Asks for a ban. The ban happens only when a second person approves it. */
export async function requestBan(
  targetUserId: string,
  reason: string,
): Promise<ActionResult & { approval?: Approval }> {
  if (!isUuid(targetUserId)) {
    return { error: 'Enter the account id (a UUID) of the account to ban.' };
  }
  const trimmed = reason.trim();
  if (trimmed.length < APPROVAL_REASON_MIN || trimmed.length > REASON_MAX) {
    return { error: `Write ${APPROVAL_REASON_MIN} to ${REASON_MAX} characters explaining why.` };
  }
  let approval: Approval;
  try {
    approval = await api<Approval>('/api/v1/admin/approvals/account-bans', {
      method: 'POST',
      body: { targetUserId, reason: trimmed },
    });
  } catch (error) {
    return describeFailure(error, 'admin:user:state:write');
  }
  revalidatePath('/approvals');
  return {
    approval,
    success: 'Requested. Nothing changes until a second person approves it.',
  };
}
