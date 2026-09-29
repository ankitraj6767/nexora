'use server';

import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import {
  browsePermissionFor,
  browseQuery,
  foldJustification,
  isBrowseType,
  type BrowseFilters,
  type ContentBrowsePage,
  type TriState,
} from '@/lib/content-browse';

/**
 * One page of the staff content browser, `GET /api/v1/moderation/content/{type}` with
 * `X-Nexora-Justification`.
 *
 * A Server Action rather than a server-rendered read for the same reason as the snapshot lookup: the
 * route needs a written reason, and a reason in the URL would sit in browser history and access logs.
 * The reason stays in the browser component's state and travels here per page. Every argument is
 * re-checked: a Server Action is a public endpoint.
 */
export async function browseContent(
  type: string,
  filters: BrowseFilters,
  cursor: string | null,
  justification: string,
): Promise<ActionResult & { page?: ContentBrowsePage }> {
  if (!isBrowseType(type)) {
    return { error: 'Choose a content type to browse.' };
  }
  const reason = foldJustification(justification);
  if ('error' in reason) {
    return { error: reason.error };
  }
  const tri = (value: unknown): TriState => (value === 'yes' || value === 'no' ? value : '');
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  const checked: BrowseFilters = {
    state: text(filters?.state),
    openCase: tri(filters?.openCase),
    labelled: tri(filters?.labelled),
    authorId: text(filters?.authorId),
    from: text(filters?.from),
    to: text(filters?.to),
  };
  const built = browseQuery(
    type,
    checked,
    typeof cursor === 'string' && cursor !== '' ? cursor : null,
  );
  if ('error' in built) {
    return { error: built.error };
  }
  try {
    const page = await api<ContentBrowsePage>(
      `/api/v1/moderation/content/${encodeURIComponent(type)}?${built.query}`,
      { justification: reason.value },
    );
    return { page };
  } catch (error) {
    return describeFailure(error, browsePermissionFor(type));
  }
}
