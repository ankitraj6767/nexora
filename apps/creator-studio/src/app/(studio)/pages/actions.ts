'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formString } from '@/lib/form';
import type { PageState, PageView } from '@/lib/types';

/**
 * Page management actions.
 *
 * Each maps to one endpoint on `PageController`. The write bodies are the narrowest the endpoint
 * accepts, and `null` in an update means "leave it alone" while an empty string clears the field —
 * matching the server's `UpdatePageRequest` contract exactly, so the studio never clears a field the
 * user did not touch.
 */

export interface PageFormState {
  error?: string;
  fieldErrors?: Record<string, string>;
}

export async function createPage(
  _previous: PageFormState,
  formData: FormData,
): Promise<PageFormState> {
  const slug = formString(formData, 'slug');
  const name = formString(formData, 'name');
  const category = formString(formData, 'category');
  const description = formString(formData, 'description');

  const fieldErrors: Record<string, string> = {};
  if (slug.length < 3) {
    fieldErrors.slug = 'A slug needs at least 3 characters.';
  }
  if (!name) {
    fieldErrors.name = 'Give the page a name.';
  }
  if (!category) {
    fieldErrors.category = 'Choose a category.';
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { fieldErrors };
  }

  let created: PageView;
  try {
    created = await api<PageView>('/api/v1/pages', {
      method: 'POST',
      body: {
        slug,
        name,
        category,
        ...(description ? { description } : {}),
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  redirect(`/pages/${created.id}`);
}

export async function updatePage(
  _previous: PageFormState,
  formData: FormData,
): Promise<PageFormState> {
  const pageId = formString(formData, 'pageId');
  if (!pageId) {
    return { error: 'Missing page reference.' };
  }

  // Only send fields the form carries. An absent field is left alone; a present-but-empty one clears.
  const body = {
    name: formString(formData, 'name') || undefined,
    description: formString(formData, 'description'),
    category: formString(formData, 'category') || undefined,
    contactEmail: formString(formData, 'contactEmail'),
    contactPhone: formString(formData, 'contactPhone'),
    websiteUrl: formString(formData, 'websiteUrl'),
  };

  try {
    await api<PageView>(`/api/v1/pages/${encodeURIComponent(pageId)}`, {
      method: 'PATCH',
      body,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  revalidatePath(`/pages/${pageId}`);
  return {};
}

export interface StateActionState {
  error?: string;
}

export async function setPageState(
  _previous: StateActionState,
  formData: FormData,
): Promise<StateActionState> {
  const pageId = formString(formData, 'pageId');
  const state = formString(formData, 'state') as PageState;
  if (!pageId || !state) {
    return { error: 'Missing page or state.' };
  }

  try {
    await api<PageView>(`/api/v1/pages/${encodeURIComponent(pageId)}/state`, {
      method: 'POST',
      body: { state },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  revalidatePath(`/pages/${pageId}`);
  return {};
}

export interface VerificationState {
  error?: string;
  submitted?: boolean;
}

export async function requestVerification(
  _previous: VerificationState,
  formData: FormData,
): Promise<VerificationState> {
  const pageId = formString(formData, 'pageId');
  const evidenceRaw = formString(formData, 'evidence');
  if (!pageId) {
    return { error: 'Missing page reference.' };
  }

  // One reference per line, capped at 10 to match the server.
  const evidence = evidenceRaw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 10);

  try {
    await api(`/api/v1/pages/${encodeURIComponent(pageId)}/verification`, {
      method: 'POST',
      body: { evidence },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  revalidatePath(`/pages/${pageId}`);
  return { submitted: true };
}
