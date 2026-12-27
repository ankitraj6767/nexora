'use server';

import { api, ApiError } from '@/lib/api';
import type { PageView, ProfileView } from '@/lib/types';
import {
  canonicalPageCreate,
  exactPageCreateReceipt,
  pageCreateId,
  type PageCreateDraft,
} from '@/lib/page-create-receipt';
import { verifyCurrentPostOwner } from '@/lib/post-owner-scope';
import { exactPageFollowReceipt, type PageFollowReceipt } from '@/lib/page-follow-receipt';

/**
 * Page follow/unfollow and creation.
 *
 * Reads live in the server components; only mutations need an action. Each returns the shared result
 * shape rather than throwing, so a refusal renders inline instead of tripping Next's error boundary.
 */

export interface ActionResult {
  ok: boolean;
  error?: string;
  code?: string;
}

const PAGE_FOLLOW_SCOPE = { ok: false, code: 'PAGE_FOLLOW_SCOPE_CHANGED' } as const;
const PAGE_FOLLOW_UNKNOWN = { ok: false, code: 'PAGE_FOLLOW_UNCONFIRMED' } as const;
async function setPageFollowing(
  pageId: string,
  viewerId: string,
  desired: boolean,
): Promise<ActionResult & { receipt?: PageFollowReceipt }> {
  if (!(await verifyCurrentPostOwner(pageId, viewerId))) return PAGE_FOLLOW_SCOPE;
  const path = `/api/v1/pages/${encodeURIComponent(pageId)}`;
  try {
    const current = await api<PageView>(path, {
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    if (!exactPageFollowReceipt(current, pageId)) return PAGE_FOLLOW_SCOPE;
  } catch {
    return PAGE_FOLLOW_SCOPE;
  }
  try {
    // The actual plural route supports idempotent desired state, but ambiguous receipts are never replayed.
    const page = await api<PageView>(`/api/v1/pages/${encodeURIComponent(pageId)}/followers`, {
      method: desired ? 'POST' : 'DELETE',
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    const receipt = exactPageFollowReceipt(page, pageId, desired);
    return receipt ? { ok: true, receipt } : PAGE_FOLLOW_UNKNOWN;
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status))
      return PAGE_FOLLOW_SCOPE;
    if (error instanceof ApiError && [400, 422, 429].includes(error.status))
      return { ok: false, error: error.message, code: error.code };
    return PAGE_FOLLOW_UNKNOWN;
  }
}
export async function followPage(
  pageId: string,
  viewerId: string,
): Promise<ActionResult & { receipt?: PageFollowReceipt }> {
  return setPageFollowing(pageId, viewerId, true);
}
export async function unfollowPage(
  pageId: string,
  viewerId: string,
): Promise<ActionResult & { receipt?: PageFollowReceipt }> {
  return setPageFollowing(pageId, viewerId, false);
}

/** Only a returned exact native DRAFT201 receipt is permission to navigate to this page. */
export interface CreatePageState {
  ok: boolean;
  pageId?: string;
  error?: string;
  code?: string;
  fieldErrors?: Record<string, string>;
}
const CREATE_SCOPE = { ok: false, code: 'PAGE_CREATE_SCOPE_CHANGED' } as const;
const CREATE_UNKNOWN = { ok: false, code: 'PAGE_CREATE_UNCONFIRMED' } as const;
export async function createPage(
  viewerId: string,
  draft: PageCreateDraft,
): Promise<CreatePageState> {
  if (!pageCreateId(viewerId)) return CREATE_SCOPE;
  const body = canonicalPageCreate(draft);
  if (!body) return { ok: false, code: 'PAGE_CREATE_INVALID' };
  try {
    const viewer = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    if (viewer?.userId !== viewerId) return CREATE_SCOPE;
  } catch {
    return CREATE_SCOPE;
  }
  try {
    const page = await api<PageView>('/api/v1/pages', {
      method: 'POST',
      body,
      expectedStatus: 201,
      rejectRedirect: true,
      noRetry: true,
    });
    return exactPageCreateReceipt(page, viewerId, body)
      ? { ok: true, pageId: page.id }
      : CREATE_UNKNOWN;
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) return CREATE_SCOPE;
      if (error.status === 409 && error.code === 'SLUG_TAKEN')
        return { ok: false, code: error.code, fieldErrors: { slug: error.message } };
      if ([400, 403, 422, 429].includes(error.status)) {
        const fields: Record<string, string> = {};
        for (const key of ['slug', 'name', 'category', 'description']) {
          const message = error.fieldMessage(key);
          if (message) fields[key] = message;
        }
        return { ok: false, error: error.message, code: error.code, fieldErrors: fields };
      }
    }
    return CREATE_UNKNOWN;
  }
}
