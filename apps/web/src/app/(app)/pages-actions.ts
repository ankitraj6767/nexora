'use server';

import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import type { PageView } from '@/lib/types';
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

/** A field-error map keyed by input name, plus an optional top-level message. */
export interface CreatePageState {
  error?: string;
  fieldErrors?: Record<string, string>;
}

/** Reads a text field safely: a non-string entry (e.g. a file part) is treated as absent, not coerced. */
function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export async function createPage(
  _previous: CreatePageState,
  formData: FormData,
): Promise<CreatePageState> {
  const slug = field(formData, 'slug');
  const name = field(formData, 'name');
  const category = field(formData, 'category');
  const description = field(formData, 'description');

  const fieldErrors: Record<string, string> = {};
  if (slug.length < 3) fieldErrors.slug = 'A slug needs at least 3 characters.';
  if (!name) fieldErrors.name = 'Give the page a name.';
  if (!category) fieldErrors.category = 'Choose a category.';
  if (Object.keys(fieldErrors).length > 0) return { fieldErrors };

  let created: PageView;
  try {
    created = await api<PageView>('/api/v1/pages', {
      method: 'POST',
      body: { slug, name, category, ...(description ? { description } : {}) },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not create the page. Try again.' };
  }

  redirect(`/pages/${created.id}`);
}
