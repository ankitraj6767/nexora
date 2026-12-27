'use server';
import { api, ApiError } from '@/lib/api';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import {
  allowedPublicationTarget,
  exactPublicationReceipt,
  publicationScope,
  samePublicationScope,
  validPageDeletion,
  type PublicationScope,
  type PublicationTarget,
} from '@/lib/page-publication-receipt';
import type { PageView } from '@/lib/types';
type Result =
  | { ok: true; state: PublicationTarget }
  | { ok: false; unconfirmed?: true; error?: string };
const unknown = { ok: false, unconfirmed: true } as const;
const strict = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
export async function setPagePublication(
  scope: PublicationScope,
  desired: PublicationTarget,
): Promise<Result> {
  if (
    !allowedPublicationTarget(scope, desired) ||
    !(await verifyCurrentPostOwner(scope.pageId, scope.viewerId))
  )
    return unknown;
  try {
    const current = publicationScope(
      await api<PageView>(`/api/v1/pages/${scope.pageId}`, strict),
      scope.pageId,
      scope.viewerId,
    );
    if (!samePublicationScope(current, scope)) return unknown;
    const receipt = await api<PageView>(`/api/v1/pages/${scope.pageId}/state`, {
      method: 'POST',
      body: { state: desired },
      ...strict,
    });
    return exactPublicationReceipt(receipt, scope, desired)
      ? { ok: true, state: desired }
      : unknown;
  } catch (error) {
    if (error instanceof ApiError && [400, 422, 429].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}

type DeleteResult = { ok: true } | { ok: false; unconfirmed?: true; error?: string };
/** The existing native delete is exact empty204. Only current admin + current selected page may proceed. */
export async function deletePage(
  scope: PublicationScope,
  typedSlug: string,
): Promise<DeleteResult> {
  if (
    !validPageDeletion(scope, typedSlug) ||
    !(await verifyCurrentPostOwner(scope.pageId, scope.viewerId))
  )
    return unknown;
  try {
    const current = publicationScope(
      await api<PageView>(`/api/v1/pages/${scope.pageId}`, strict),
      scope.pageId,
      scope.viewerId,
    );
    if (!samePublicationScope(current, scope)) return unknown;
    await api<void>(`/api/v1/pages/${scope.pageId}`, {
      method: 'DELETE',
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && [400, 422, 429].includes(error.status))
      return { ok: false, error: error.message };
    return unknown;
  }
}
