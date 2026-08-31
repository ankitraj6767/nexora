'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { PageView } from '@/lib/types';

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

export async function followPage(pageId: string): Promise<ActionResult> {
  try {
    await api<PageView>(`/api/v1/pages/${encodeURIComponent(pageId)}/followers`, {
      method: 'POST',
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not follow that page. Try again.' };
  }
  revalidatePath(`/pages/${pageId}`);
  return { ok: true };
}

export async function unfollowPage(pageId: string): Promise<ActionResult> {
  try {
    await api<PageView>(`/api/v1/pages/${encodeURIComponent(pageId)}/followers`, {
      method: 'DELETE',
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not unfollow that page. Try again.' };
  }
  revalidatePath(`/pages/${pageId}`);
  return { ok: true };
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
