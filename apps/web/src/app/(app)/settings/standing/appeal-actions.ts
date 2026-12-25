'use server';

import { api, ApiError } from '@/lib/api';
import type { ActionResult } from '../../actions';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import {
  appealUuid,
  isStandingInstant,
  matchesPersistedDeadline,
  loadOwnStanding,
  loadOwnAppeals,
  wholeStandingJson,
} from './standing-view';

const review = { ok: false, code: 'APPEAL_REVIEW' } as const;
const allowedReasons = new Set([
  'MISTAKE',
  'CONTEXT',
  'TOO_SEVERE',
  'ACCOUNT_COMPROMISED',
  'OTHER',
]);
export type AppealResult = ActionResult & {
  appealId?: string;
  decisionId?: string;
  slaDeadline?: string;
};

/** File one appeal against an exact currently available own notice. The server retains the
 * authoritative appeal window and uniqueness policy. The created result alone has no decision ID,
 * so match it to the current owner's bounded native appeal list before reporting success. */
export async function fileAppeal(
  userId: string,
  binding: string,
  enforcementId: string,
  decisionId: string,
  statement: string,
  structuredReason?: string,
): Promise<AppealResult> {
  if (
    typeof enforcementId !== 'string' ||
    !appealUuid.test(enforcementId) ||
    typeof decisionId !== 'string' ||
    !appealUuid.test(decisionId) ||
    typeof statement !== 'string' ||
    statement.length > 2000 ||
    (structuredReason !== undefined && !allowedReasons.has(structuredReason))
  )
    return { ok: false, code: 'APPEAL_INVALID_INPUT' };
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return review;
    const standing = await loadOwnStanding();
    if (
      !standing?.notices.some(
        (row) =>
          row.enforcementId === enforcementId && row.decisionId === decisionId && row.appealable,
      )
    )
      return review;
    const previous = await loadOwnAppeals();
    if (!previous || previous.some((row) => row.decisionId === decisionId)) return review;
    let complete = false;
    const filed = await api<{ appealId?: unknown; slaDeadline?: unknown } | null>(
      '/api/v1/appeals',
      {
        method: 'POST',
        expectedStatus: 201,
        noRetry: true,
        rejectRedirect: true,
        boundedJsonBytes: 16384,
        onHeaders: (headers) => {
          complete = wholeStandingJson(headers);
        },
        body: {
          decisionId,
          ...(statement.trim() ? { statement: statement.trim() } : {}),
          ...(structuredReason ? { structuredReason } : {}),
        },
      },
    );
    if (
      !complete ||
      typeof filed?.appealId !== 'string' ||
      !appealUuid.test(filed.appealId) ||
      !isStandingInstant(filed.slaDeadline) ||
      previous.some((row) => row.appealId === filed.appealId)
    )
      return review;
    const mine = await loadOwnAppeals();
    const acknowledged = mine?.find(
      (row) =>
        row.appealId === filed.appealId &&
        row.decisionId === decisionId &&
        matchesPersistedDeadline(filed.slaDeadline as string, row.slaDeadline) &&
        ['RECEIVED', 'IN_REVIEW', 'DECIDED'].includes(row.status),
    );
    if (!acknowledged || !isStandingInstant(acknowledged.slaDeadline)) return review;
    return {
      ok: true,
      appealId: filed.appealId,
      decisionId,
      slaDeadline: acknowledged.slaDeadline,
    };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 403, 404, 408, 409, 410, 422].includes(error.status) &&
      error.code !== 'UNKNOWN'
    )
      return { ok: false, error: error.message, code: error.code };
    return review;
  }
}
