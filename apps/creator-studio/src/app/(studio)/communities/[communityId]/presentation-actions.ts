'use server';

import { api, ApiError } from '@/lib/api';
import { ownAuthorId } from '../../content/post-receipt';
import {
  checkedPresentation,
  isNativeCommunityName,
  matchesPresentation,
  PRESENTATION_FIELDS,
  PRESENTATION_LIMITS,
  presentationChanges,
  samePresentation,
  validPresentationBase,
  type CommunityPresentation,
  type PresentationValues,
} from './presentation-receipt';

export interface PresentationResult {
  saved?: CommunityPresentation;
  error?: string;
  fieldErrors?: Record<string, string>;
  check?: true;
}
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
const unknown = {
  error:
    'The community edit could not be confirmed. Check the current details before trying again.',
  check: true as const,
};
export async function readPresentation(base: CommunityPresentation): Promise<PresentationResult> {
  if (!validPresentationBase(base)) return { error: 'Open the community again before editing.' };
  try {
    const actor = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (actor !== base.ownerId)
      return { error: 'The original community owner could not be confirmed.' };
    const current = checkedPresentation(
      await api<unknown>(`/api/v1/communities/${encodeURIComponent(base.id)}`, read),
      base.id,
      actor,
    );
    if (current && samePresentation(base, current)) return { saved: current };
  } catch {
    // Never replace an unavailable read with an empty editable snapshot.
  }
  return { error: 'The original community owner or current details could not be confirmed.' };
}
export async function updatePresentation(
  base: CommunityPresentation,
  draft: PresentationValues,
): Promise<PresentationResult> {
  if (
    !validPresentationBase(base) ||
    !draft ||
    PRESENTATION_FIELDS.some((field) => typeof draft[field] !== 'string')
  )
    return { error: 'Open the community again before editing.' };
  const changes = presentationChanges(base, draft);
  const fieldErrors: Record<string, string> = {};
  if (changes.name !== undefined && !isNativeCommunityName(changes.name))
    fieldErrors.name = 'Enter a community name.';
  for (const field of PRESENTATION_FIELDS)
    if (changes[field] !== undefined && changes[field].length > PRESENTATION_LIMITS[field])
      fieldErrors[field] = `Use at most ${PRESENTATION_LIMITS[field]} characters.`;
  if (Object.keys(fieldErrors).length)
    return { error: 'Some details need fixing. No edit was attempted.', fieldErrors };
  const current = (await readPresentation(base)).saved;
  if (!current || !matchesPresentation(base, changes, current, false))
    return {
      error: 'The community or its owner changed. No edit was attempted. Check current details.',
      check: true,
    };
  if (!Object.keys(changes).length) return { saved: current };
  try {
    const result = checkedPresentation(
      await api<unknown>(`/api/v1/communities/${encodeURIComponent(base.id)}`, {
        method: 'PATCH',
        body: changes,
        expectedStatus: 200,
      }),
      base.id,
      base.ownerId,
    );
    if (result && matchesPresentation(current, changes, result, true)) return { saved: result };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    )
      return {
        error: error.readable,
        fieldErrors: Object.fromEntries(
          error.fieldErrors.map((detail) => [detail.field, detail.message]),
        ),
      };
  }
  return unknown;
}
