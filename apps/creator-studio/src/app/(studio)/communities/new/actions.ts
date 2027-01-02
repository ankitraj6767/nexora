'use server';

import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../../content/post-receipt';
import { createBody, createdCommunity, type CommunityDraft } from './create-receipt';

export interface CreationResult {
  saved?: { id: string; slug: string };
  error?: string;
  fieldErrors?: Record<string, string>;
  check?: true;
}
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
async function currentOwner(owner: string): Promise<boolean> {
  return isUuid(owner) && ownAuthorId(await api<unknown>('/api/v1/users/me', read)) === owner;
}
const ambiguous: CreationResult = {
  check: true,
  error:
    'Community creation could not be confirmed. Review your current communities before starting another. Do not submit this draft again.',
};
export async function createCommunity(
  owner: string,
  draft: CommunityDraft,
): Promise<CreationResult> {
  const body = createBody(draft);
  if (!isUuid(owner) || !body)
    return {
      error:
        'Check the community name, address, visibility and field limits. No community was created.',
    };
  try {
    if (!(await currentOwner(owner)))
      return {
        check: true,
        error: 'The original account could not be confirmed. No creation was attempted.',
      };
  } catch {
    return {
      check: true,
      error: 'The original account could not be confirmed. No creation was attempted.',
    };
  }
  try {
    const saved = createdCommunity(
      await api<unknown>('/api/v1/communities', {
        method: 'POST',
        body,
        expectedStatus: 201,
        noRetry: true,
      }),
      owner,
      body,
    );
    return saved ? { saved } : ambiguous;
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 409, 422, 429].includes(error.status))
      return {
        error: error.readable,
        fieldErrors: Object.fromEntries(error.fieldErrors.map((d) => [d.field, d.message])),
      };
    return ambiguous;
  }
}
/** This only confirms that the current account may review its own listing. It never infers a creation result. */
export async function checkCreationOwner(owner: string): Promise<boolean> {
  try {
    return await currentOwner(owner);
  } catch {
    return false;
  }
}
