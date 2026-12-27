'use server';

import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import {
  browsePermissionFor,
  checkedBrowseFilters,
  validBrowseCursor,
  browseQuery,
  foldJustification,
  isBrowseType,
  type BrowseFilters,
  type ContentBrowsePage,
} from '@/lib/content-browse';
import { checkedContentBrowsePage } from './browse-receipt';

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
  const checked = checkedBrowseFilters(filters);
  if (!checked || (cursor !== null && !validBrowseCursor(cursor))) {
    return {
      error: 'The selected filters or page cursor are invalid. Review them before browsing.',
    };
  }
  const built = browseQuery(type, checked, cursor);
  if ('error' in built) {
    return { error: built.error };
  }
  try {
    const raw = await api<unknown>(
      `/api/v1/moderation/content/${encodeURIComponent(type)}?${built.query}`,
      { justification: reason.value, expectedStatus: 200, cache: 'no-store' },
    );
    const page = checkedContentBrowsePage(raw, type, checked, cursor);
    return page
      ? { page }
      : {
          error:
            'The server returned an unconfirmed content page. Start again before browsing further.',
        };
  } catch (error) {
    return describeFailure(error, browsePermissionFor(type));
  }
}
