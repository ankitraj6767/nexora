'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../../post-receipt';
import {
  checkedHighlights,
  checkedHighlight,
  sameSnapshot,
  exactRename,
  confirmedRename,
  renameTitle,
  type Highlight,
} from './receipt';
const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
export type HighlightsRead =
  | { status: 'ready'; owner: string; items: Highlight[] }
  | { status: 'denied' | 'unavailable' };
export type RenameResult = { saved?: Highlight; error?: string; check?: true };
async function actor() {
  return ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
}
export async function readOwnHighlights(expectedOwner?: string): Promise<HighlightsRead> {
  if (expectedOwner !== undefined && !isUuid(expectedOwner)) return { status: 'unavailable' };
  try {
    const owner = await actor();
    if (!owner || (expectedOwner !== undefined && owner !== expectedOwner))
      return { status: 'unavailable' };
    const items = checkedHighlights(
      await api<unknown>('/api/v1/stories/users/' + owner + '/highlights', READ),
      owner,
    );
    if (!items || (await actor()) !== owner) return { status: 'unavailable' };
    return { status: 'ready', owner, items };
  } catch (error) {
    return {
      status:
        error instanceof ApiError && [403, 404].includes(error.status) ? 'denied' : 'unavailable',
    };
  }
}
const unknown: RenameResult = {
  check: true,
  error:
    'The original highlight or save could not be confirmed. Review the current list before another change. Do not resubmit this draft.',
};
export async function renameHighlight(base: Highlight, draft: string): Promise<RenameResult> {
  if (!base || !isUuid(base.id) || !isUuid(base.owner)) return unknown;
  const title = renameTitle(draft);
  if (title === null)
    return {
      error: 'Enter a valid highlight name, up to 40 characters without control characters.',
    };
  const fresh = await readOwnHighlights(base.owner);
  const row = fresh.status === 'ready' ? fresh.items.find((v) => v.id === base.id) : undefined;
  if (!row || !sameSnapshot(base, row)) return unknown;
  if (title === row.title) return { error: 'No name changes to save.' };
  try {
    const receipt = checkedHighlight(
      await api<unknown>('/api/v1/stories/highlights/' + base.id, {
        method: 'PATCH',
        body: { title },
        expectedStatus: 200,
        noRetry: true,
      }),
      base.owner,
    );
    if (!receipt || !exactRename(row, receipt, title)) return unknown;
    const latest = await readOwnHighlights(base.owner);
    const durable =
      latest.status === 'ready' ? latest.items.find((v) => v.id === base.id) : undefined;
    return durable && confirmedRename(receipt, durable) ? { saved: durable } : unknown;
  } catch {
    return unknown;
  }
}
