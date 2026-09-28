'use server';

import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import { isUuid } from '@/lib/validate';
import type { DataRequest } from '@/lib/types';

/**
 * Data-request lifecycle actions: cancel an export, expedite a deletion, re-run a stalled request.
 *
 * All three need `admin:data-request:execute` (TRUST_SAFETY_ADMIN, ADMIN, SUPER_ADMIN) and the
 * `X-Nexora-Justification` header; expedite additionally needs a fresh second factor. The route carries
 * the reason in the header only, which is also what the audit row records.
 */
async function transition(
  requestId: string,
  verb: 'cancel' | 'expedite' | 'rerun',
  reason: string,
): Promise<ActionResult & { request?: DataRequest }> {
  if (!isUuid(requestId)) {
    return { error: 'That is not a valid id.' };
  }
  const trimmed = reason.trim();
  if (trimmed.length < JUSTIFICATION_MIN || trimmed.length > REASON_MAX) {
    return {
      error: `Write ${JUSTIFICATION_MIN} to ${REASON_MAX} characters saying why. It is recorded on the audit row.`,
    };
  }
  let request: DataRequest;
  try {
    request = await api<DataRequest>(
      `/api/v1/admin/data-requests/${encodeURIComponent(requestId)}/${verb}`,
      { method: 'POST', justification: trimmed },
    );
  } catch (error) {
    return describeFailure(error, 'admin:data-request:execute');
  }
  revalidatePath('/data-requests');
  const message = {
    cancel: 'Cancelled. The export will not be produced.',
    expedite: 'Grace period ended. The deletion runs on the next worker pass.',
    rerun: 'Queued again. The worker picks it up on its next pass.',
  }[verb];
  return { request, success: message };
}

export async function cancelDataRequest(requestId: string, reason: string) {
  return transition(requestId, 'cancel', reason);
}

export async function expediteDataRequest(requestId: string, reason: string) {
  return transition(requestId, 'expedite', reason);
}

export async function rerunDataRequest(requestId: string, reason: string) {
  return transition(requestId, 'rerun', reason);
}
