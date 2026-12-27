'use server';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import {
  canRequestVerification,
  exactVerificationHistory,
  exactVerificationReceipt,
  pageVerificationScope,
  sameVerificationScope,
  verificationEvidence,
  type PageVerificationScope,
} from '@/lib/page-verification-receipt';
import type { PageView } from '@/lib/types';
type Result = { ok: true } | { ok: false; unconfirmed?: true; error?: string };
const unknown = { ok: false, unconfirmed: true } as const;
const read = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
export async function requestPageVerification(
  scope: PageVerificationScope,
  lines: string,
): Promise<Result> {
  const evidence = verificationEvidence(lines);
  if (
    !evidence ||
    !canRequestVerification(scope) ||
    !(await verifyCurrentPostOwner(scope.pageId, scope.viewerId))
  )
    return unknown;
  try {
    const page = await api<PageView>(`/api/v1/pages/${scope.pageId}`, read);
    if (!sameVerificationScope(pageVerificationScope(page, scope.pageId, scope.viewerId), scope))
      return unknown;
    const before = exactVerificationHistory(
      await api<unknown>(`/api/v1/pages/${scope.pageId}/verification`, read),
      scope.pageId,
    );
    if (!before || before.some((row) => row.state === 'PENDING')) return unknown;
    const receipt = await api<unknown>(`/api/v1/pages/${scope.pageId}/verification`, {
      method: 'POST',
      body: { evidence },
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    return exactVerificationReceipt(receipt, scope, before) ? { ok: true } : unknown;
  } catch (error) {
    if (error instanceof ApiError && [400, 422, 429].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}
