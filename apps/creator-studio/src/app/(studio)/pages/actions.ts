'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../content/post-receipt';
import type { PageState } from '@/lib/types';
import {
  createdPage,
  managedPage,
  normalizeCreation,
  pageChanges,
  matchesPageEdit,
  matchesPageEditBase,
  samePage,
  validBase,
  validCta,
  verificationReceipt,
  PAGE_FIELDS,
  PAGE_ADDRESS_MAX,
  type CreateInput,
  type ManagedPage,
  type PageFields,
} from './page-receipt';
export interface PageFormState {
  error?: string;
  fieldErrors?: Record<string, string>;
  saved?: ManagedPage;
  check?: true;
}
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
async function ownId() {
  return ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
}
function definite(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  );
}
function describe(error: ApiError): PageFormState {
  return {
    error: error.readable,
    fieldErrors: Object.fromEntries(
      error.fieldErrors.map((detail) => [detail.field, detail.message]),
    ),
  };
}
const unknownCreate: PageFormState = {
  error: 'The new page could not be confirmed. Check its unique address before trying again.',
  check: true,
};
export async function createPage(input: CreateInput): Promise<PageFormState> {
  const requested = normalizeCreation(input);
  if (!requested) return { error: 'Enter a valid page address, name and category.' };
  let userId: string | null;
  try {
    userId = await ownId();
  } catch {
    return { error: 'Your account could not be confirmed. No creation was attempted.' };
  }
  if (!userId) return { error: 'Your account could not be confirmed. No creation was attempted.' };
  try {
    const raw = await api<unknown>('/api/v1/pages', {
      method: 'POST',
      body: requested,
      expectedStatus: 201,
    });
    const page = createdPage(raw, userId, requested);
    return page ? { saved: page } : unknownCreate;
  } catch (error) {
    if (definite(error) || (error instanceof ApiError && error.status === 409))
      return describe(error);
    return unknownCreate;
  }
}
export async function checkCreatedPage(input: CreateInput): Promise<PageFormState> {
  const requested = normalizeCreation(input);
  if (!requested) return { error: 'The page address is invalid.' };
  try {
    const userId = await ownId();
    if (!userId) return unknownCreate;
    const raw = await api<unknown>(
      `/api/v1/pages/by-slug/${encodeURIComponent(requested.slug)}`,
      READ,
    );
    const page = createdPage(raw, userId, requested);
    return page
      ? { saved: page }
      : {
          error:
            'A page at this address does not match the requested draft. Do not create it again without reviewing your pages.',
          check: true,
        };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404)
      return {
        error:
          'No matching page is visible at this address. Check all your pages before explicitly retrying.',
        check: true,
      };
    return unknownCreate;
  }
}
export async function readManagedPage(pageId: string): Promise<PageFormState> {
  if (!isUuid(pageId)) return { error: 'Invalid page reference.' };
  try {
    const page = managedPage(await api<unknown>(`/api/v1/pages/${pageId}`, READ));
    if (page?.id === pageId) return { saved: page };
  } catch {
    /* no default */
  }
  return { error: 'This page could not be confirmed under your management role.' };
}
export async function updatePage(base: ManagedPage, draft: PageFields): Promise<PageFormState> {
  if (!validBase(base) || !draft || PAGE_FIELDS.some((field) => typeof draft[field] !== 'string'))
    return { error: 'Open the managed page again before editing.' };
  if (!draft.name.trim() || !draft.category.trim())
    return { error: 'Name and category cannot be empty.' };
  const changes = pageChanges(base, draft);
  if (changes.contactAddress !== undefined && changes.contactAddress.length > PAGE_ADDRESS_MAX)
    return {
      error: 'The contact address is too long. No edit was attempted.',
      fieldErrors: { contactAddress: `Use at most ${PAGE_ADDRESS_MAX} characters.` },
    };
  const ctaAffected =
    changes.ctaType !== undefined ||
    changes.ctaUrl !== undefined ||
    (draft.ctaType === 'CALL' && changes.contactPhone !== undefined) ||
    (draft.ctaType === 'EMAIL' && changes.contactEmail !== undefined);
  if (ctaAffected && !validCta(draft))
    return { error: 'Choose an available action, with its required HTTPS link or contact detail.' };
  const current = await readManagedPage(base.id);
  if (!current.saved || !matchesPageEditBase(base, changes, current.saved)) {
    return {
      error:
        'This page or its management role changed. No edit was attempted. Check current details.',
      check: true,
    };
  }
  if (Object.keys(changes).length === 0) return { saved: current.saved };
  try {
    const result = managedPage(
      await api<unknown>(`/api/v1/pages/${base.id}`, {
        method: 'PATCH',
        body: changes,
        expectedStatus: 200,
      }),
    );
    if (result && matchesPageEdit(current.saved, changes, result)) return { saved: result };
  } catch (error) {
    if (definite(error)) return describe(error);
  }
  return {
    error: 'The page edit could not be confirmed. Check current details before trying again.',
    check: true,
  };
}
export async function setPageState(base: ManagedPage, target: PageState): Promise<PageFormState> {
  if (
    !validBase(base) ||
    !(
      (base.state === 'PUBLISHED' && target === 'UNPUBLISHED') ||
      (base.state !== 'PUBLISHED' && target === 'PUBLISHED')
    )
  )
    return { error: 'Invalid page state change.' };
  const current = await readManagedPage(base.id);
  if (!current.saved || !samePage(base, current.saved) || current.saved.state !== base.state)
    return {
      error: 'The page or management role changed. No publication change was attempted.',
      check: true,
    };
  try {
    const result = managedPage(
      await api<unknown>(`/api/v1/pages/${base.id}/state`, {
        method: 'POST',
        body: { state: target },
        expectedStatus: 200,
      }),
    );
    if (result && samePage(base, result) && result.state === target) return { saved: result };
  } catch (error) {
    if (definite(error)) return describe(error);
  }
  return {
    error: 'The page state change could not be confirmed. Check the current state before retrying.',
    check: true,
  };
}
export interface VerificationState {
  error?: string;
  requestId?: string;
  check?: true;
}
export async function requestVerification(
  pageId: string,
  evidenceRaw: string,
): Promise<VerificationState> {
  if (!isUuid(pageId) || typeof evidenceRaw !== 'string')
    return { error: 'Invalid page or evidence.' };
  const evidence = evidenceRaw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (evidence.length > 10 || evidence.some((line) => line.length > 500))
    return { error: 'Use at most 10 references, each up to 500 characters. No request was sent.' };
  let actor: string | null;
  try {
    actor = await ownId();
  } catch {
    return { error: 'Your account could not be confirmed. No request was sent.' };
  }
  const current = await readManagedPage(pageId);
  if (!actor || current.saved?.state !== 'PUBLISHED')
    return { error: 'Only a confirmed published page you manage can request verification.' };
  try {
    const result = await api<unknown>(`/api/v1/pages/${pageId}/verification`, {
      method: 'POST',
      body: { evidence },
      expectedStatus: 201,
    });
    const id = verificationReceipt(result, pageId, actor);
    if (id) return { requestId: id };
  } catch (error) {
    if (definite(error) || (error instanceof ApiError && error.status === 409))
      return { error: error.readable };
  }
  return {
    error:
      'The verification request could not be confirmed. Review the request history before retrying.',
    check: true,
  };
}
