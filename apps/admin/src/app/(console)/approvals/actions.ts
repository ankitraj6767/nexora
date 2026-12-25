'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { APPROVAL_REASON_MIN, NOTE_MIN, REASON_MAX } from '@/lib/limits';
import { isUuid } from '@/lib/validate';
import type { Approval, ProfileView, Role } from '@/lib/types';
import {
  APPROVAL_ROLES,
  exactCreation,
  exactDecision,
  exactPending,
  pendingApproval,
  permittedActor,
  type ApprovalVerb,
} from './approval-receipt';

export type ApprovalActionResult = ActionResult & { approval?: Approval; check?: true };
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
function validNote(value: unknown, min: number): value is string {
  return (
    typeof value === 'string' && value.trim().length >= min && value.trim().length <= REASON_MAX
  );
}
function unconfirmed(written: boolean): ApprovalActionResult {
  return {
    check: true,
    error: written
      ? 'The approval action could not be confirmed. Refresh the current requests before taking another action.'
      : 'The current actor or exact request could not be confirmed. No action was attempted. Refresh before deciding.',
  };
}
function refusal(error: unknown, permission: string, written: boolean): ApprovalActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  )
    return describeFailure(error, permission);
  return unconfirmed(written);
}
async function actorIs(expected: string): Promise<boolean> {
  const me = await api<ProfileView>('/api/v1/users/me', READ);
  return isUuid(expected) && me?.userId === expected;
}

/** The server still checks separation of duties, the action's permission, role ceiling and fresh MFA. */
async function decide(
  displayed: Approval,
  actor: string,
  verb: ApprovalVerb,
  note: string,
): Promise<ApprovalActionResult> {
  const target = pendingApproval(displayed);
  if (!target || !permittedActor(target, actor, verb))
    return { error: 'That is not a valid request or decision for this actor.' };
  if (!validNote(note, NOTE_MIN))
    return {
      error: `Write ${NOTE_MIN} to ${REASON_MAX} characters. It is recorded on the request.`,
    };
  const permission =
    verb === 'cancel' ? 'admin:role:grant or admin:user:state:write' : 'admin:approval:grant';
  const path = `/api/v1/admin/approvals/${encodeURIComponent(target.id)}`;
  try {
    if (!(await actorIs(actor)) || !exactPending(await api<unknown>(path, READ), target))
      return unconfirmed(false);
  } catch (error) {
    return refusal(error, permission, false);
  }
  try {
    const approval = exactDecision(
      await api<unknown>(`${path}/${verb}`, {
        method: 'POST',
        expectedStatus: 200,
        body: { note: note.trim() },
      }),
      target,
      actor,
      verb,
      note.trim(),
    );
    if (approval)
      return {
        approval,
        success: {
          approve: 'Approved and carried out.',
          reject: 'Rejected. Nothing was changed.',
          cancel: 'Cancelled. Nothing was changed.',
        }[verb],
      };
  } catch (error) {
    return refusal(error, permission, true);
  }
  return unconfirmed(true);
}
export async function approveRequest(approval: Approval, actor: string, note: string) {
  return decide(approval, actor, 'approve', note);
}
export async function rejectRequest(approval: Approval, actor: string, note: string) {
  return decide(approval, actor, 'reject', note);
}
export async function cancelRequest(approval: Approval, actor: string, note: string) {
  return decide(approval, actor, 'cancel', note);
}

/** A request is pending only, never a granted role or ban. The backend validates the expiry and ceiling. */
export async function requestRoleGrant(
  actor: string,
  targetUserId: string,
  role: Role,
  expiresAt: string,
  justification: string,
): Promise<ApprovalActionResult> {
  if (!isUuid(actor) || !isUuid(targetUserId) || actor === targetUserId.toLowerCase())
    return { error: 'Enter another account id (a UUID) for the role.' };
  if (!APPROVAL_ROLES.includes(role))
    return {
      error: 'Only Trust & Safety admin, Admin and Super admin grants go through approval.',
    };
  if (!validNote(justification, APPROVAL_REASON_MIN))
    return { error: `Write ${APPROVAL_REASON_MIN} to ${REASON_MAX} characters explaining why.` };
  if (typeof expiresAt !== 'string' || (expiresAt && !Number.isFinite(Date.parse(expiresAt))))
    return { error: 'That expiry is not a valid time.' };
  if (role === 'SUPER_ADMIN' && !expiresAt)
    return {
      error: 'A Super admin grant requires an expiry.',
      fieldErrors: { expiresAt: 'Required' },
    };
  const expiry = expiresAt ? new Date(expiresAt).toISOString() : undefined;
  const trimmed = justification.trim();
  const targetId = targetUserId.toLowerCase();
  try {
    if (!(await actorIs(actor))) return unconfirmed(false);
  } catch (error) {
    return refusal(error, 'admin:role:grant', false);
  }
  try {
    const approval = exactCreation(
      await api<unknown>('/api/v1/admin/approvals/role-grants', {
        method: 'POST',
        expectedStatus: 201,
        body: {
          targetUserId: targetId,
          role,
          justification: trimmed,
          ...(expiry ? { expiresAt: expiry } : {}),
        },
      }),
      actor,
      targetId,
      'ROLE_GRANT',
      trimmed,
      role,
      expiry,
    );
    if (approval)
      return {
        approval,
        success: `Requested. A second person with admin:approval:grant has until ${new Date(approval.expiresAt).toUTCString()} to decide.`,
      };
  } catch (error) {
    return refusal(error, 'admin:role:grant', true);
  }
  return unconfirmed(true);
}
export async function requestBan(
  actor: string,
  targetUserId: string,
  reason: string,
): Promise<ApprovalActionResult> {
  if (!isUuid(actor) || !isUuid(targetUserId) || actor === targetUserId.toLowerCase())
    return { error: 'Enter another account id (a UUID) for the account to ban.' };
  if (!validNote(reason, APPROVAL_REASON_MIN))
    return { error: `Write ${APPROVAL_REASON_MIN} to ${REASON_MAX} characters explaining why.` };
  const trimmed = reason.trim();
  const targetId = targetUserId.toLowerCase();
  try {
    if (!(await actorIs(actor))) return unconfirmed(false);
  } catch (error) {
    return refusal(error, 'admin:user:state:write', false);
  }
  try {
    const approval = exactCreation(
      await api<unknown>('/api/v1/admin/approvals/account-bans', {
        method: 'POST',
        expectedStatus: 201,
        body: { targetUserId: targetId, reason: trimmed },
      }),
      actor,
      targetId,
      'ACCOUNT_BAN',
      trimmed,
    );
    if (approval)
      return { approval, success: 'Requested. Nothing changes until a second person approves it.' };
  } catch (error) {
    return refusal(error, 'admin:user:state:write', true);
  }
  return unconfirmed(true);
}
