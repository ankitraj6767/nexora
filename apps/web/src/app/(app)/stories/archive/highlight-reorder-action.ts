'use server';
import { api, ApiError } from '@/lib/api';
import { exactOwnHighlights, storyArchiveOwner } from '@/lib/story-archive-receipt';
import type { StoryHighlightView } from '@/lib/types';
import { readOwnHighlights } from './story-archive-reads';
export type HighlightReorderReceipt =
  | { kind: 'confirmed'; items: StoryHighlightView[] }
  | { kind: 'review' | 'retired' | 'rejected' };
function order(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= 100 &&
    value.every(storyArchiveOwner) &&
    new Set(value).size === value.length
  );
}
function same(ids: readonly string[], rows: readonly StoryHighlightView[], dense = false) {
  return (
    ids.length === rows.length &&
    ids.every((id, index) => rows[index]?.id === id && (!dense || rows[index]?.position === index))
  );
}
/** Current complete own baseline, native PUT200 ordered receipts, independent exact current
 * order. This is not CAS: the native contract has no expected version between read and write. */
export async function reorderOwnHighlights(input: {
  owner: string;
  baseline: string[];
  desired: string[];
}): Promise<HighlightReorderReceipt> {
  if (typeof input !== 'object' || input === null) return { kind: 'rejected' };
  if (!storyArchiveOwner(input.owner)) return { kind: 'retired' };
  if (
    !order(input.baseline) ||
    !order(input.desired) ||
    input.baseline.length !== input.desired.length ||
    input.baseline.some((id) => !input.desired.includes(id)) ||
    input.baseline.every((id, index) => id === input.desired[index])
  )
    return { kind: 'rejected' };
  const owner = input.owner,
    baseline = [...input.baseline],
    desired = [...input.desired];
  try {
    const before = await readOwnHighlights(owner);
    if (before.kind === 'retired') return { kind: 'retired' };
    if (before.kind !== 'ready' || before.owner !== owner || !same(baseline, before.value))
      return { kind: 'review' };
    let raw: unknown;
    try {
      raw = await api<unknown>('/api/v1/stories/highlights/order', {
        method: 'PUT',
        body: { highlightIds: desired },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      });
    } catch (error) {
      if (error instanceof ApiError && [400, 403, 422].includes(error.status))
        return { kind: 'rejected' };
      return { kind: 'review' };
    }
    const receipt = exactOwnHighlights(raw, owner);
    if (!receipt || !same(desired, receipt, true)) return { kind: 'review' };
    const after = await readOwnHighlights(owner);
    if (after.kind !== 'ready' || after.owner !== owner || !same(desired, after.value, true))
      return { kind: 'review' };
    return { kind: 'confirmed', items: after.value };
  } catch {
    return { kind: 'review' };
  }
}
