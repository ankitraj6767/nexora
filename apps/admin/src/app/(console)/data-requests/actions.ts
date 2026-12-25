'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { DataRequest } from '@/lib/types';
import {
  exactPreflight,
  exactReceipt,
  eligible,
  requestView,
  type RequestVerb,
} from './request-receipt';

export type DataRequestActionResult = ActionResult & { request?: DataRequest; check?: true };
const PERMISSION = 'admin:data-request:execute';
function refusal(error: unknown, written: boolean): DataRequestActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  )
    return describeFailure(error, PERMISSION);
  return {
    check: true,
    error: written
      ? 'The action could not be confirmed. Refresh the current request before taking another action.'
      : 'The current request could not be confirmed. No action was attempted. Refresh before deciding.',
  };
}

/** Exact displayed request, fresh preflight, audited mutation, and exact returned lifecycle.
 * The backend independently enforces the permission and deletion step-up. An ambiguous write is never replayed. */
async function transition(
  target: DataRequest,
  verb: RequestVerb,
  reason: string,
): Promise<DataRequestActionResult> {
  const displayed = requestView(target);
  if (!displayed || !eligible(displayed, verb))
    return { error: 'That request or action is not valid.' };
  if (typeof reason !== 'string') return { error: 'Write a valid audit justification.' };
  const trimmed = reason.trim();
  if (trimmed.length < JUSTIFICATION_MIN || trimmed.length > REASON_MAX) {
    return {
      error: `Write ${JUSTIFICATION_MIN} to ${REASON_MAX} characters saying why. It is recorded on the audit row.`,
    };
  }
  const path = `/api/v1/admin/data-requests/${encodeURIComponent(displayed.id)}`;
  let before: DataRequest | null;
  try {
    before = exactPreflight(
      await api<unknown>(path, { method: 'GET', cache: 'no-store', expectedStatus: 200 }),
      displayed,
      verb,
    );
  } catch (error) {
    return refusal(error, false);
  }
  if (!before)
    return {
      check: true,
      error: 'The exact request changed. No action was attempted. Refresh before deciding.',
    };
  try {
    const request = exactReceipt(
      await api<unknown>(`${path}/${verb}`, {
        method: 'POST',
        justification: trimmed,
        expectedStatus: 200,
      }),
      before,
      verb,
    );
    if (request) {
      const success = {
        cancel: 'Cancelled. The export will not be produced.',
        expedite:
          'Grace period ended. The deletion is due for the worker; this is not proof of erasure.',
        rerun: 'Queued again. The worker picks it up on its next pass.',
      }[verb];
      return { request, success };
    }
  } catch (error) {
    return refusal(error, true);
  }
  return {
    check: true,
    error:
      'The action could not be confirmed. Refresh the current request before taking another action.',
  };
}
export async function cancelDataRequest(target: DataRequest, reason: string) {
  return transition(target, 'cancel', reason);
}
export async function expediteDataRequest(target: DataRequest, reason: string) {
  return transition(target, 'expedite', reason);
}
export async function rerunDataRequest(target: DataRequest, reason: string) {
  return transition(target, 'rerun', reason);
}
