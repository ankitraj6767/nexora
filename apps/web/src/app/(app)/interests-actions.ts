'use server';

import { api, ApiError } from '@/lib/api';
import { getT } from '@/i18n/server';
import type { InterestTopic, MyInterests } from '@/lib/types';
import type { ActionResult } from './actions';
import { verifyCurrentStepUpScope } from './settings/security/step-up-actions';

export type InterestOwner = { userId: string; binding: string };
export type InterestData = { topics: InterestTopic[]; view: MyInterests };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const review = { ok: false, code: 'INTEREST_REVIEW' } as const;
function key(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 48 &&
    value === value.trim() &&
    value === value.toLowerCase()
  );
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
function vocabulary(value: unknown): value is InterestTopic[] {
  if (!Array.isArray(value) || value.length > 1000) return false;
  const ids = new Set<string>(),
    keys = new Set<string>();
  return value.every((item: unknown) => {
    if (
      !object(item) ||
      !uuid(item.id) ||
      !key(item.key) ||
      ids.has(item.id) ||
      keys.has(item.key) ||
      typeof item.category !== 'string' ||
      !item.category.trim() ||
      !Number.isInteger(item.sortOrder) ||
      !Array.isArray(item.hashtags) ||
      !item.hashtags.every((tag: unknown) => typeof tag === 'string')
    )
      return false;
    ids.add(item.id);
    keys.add(item.key);
    return true;
  });
}
function complete(value: unknown, topics: InterestTopic[]): value is MyInterests {
  if (
    !object(value) ||
    typeof value.maxInterests !== 'number' ||
    !Number.isInteger(value.maxInterests) ||
    value.maxInterests < 1 ||
    value.maxInterests > 60 ||
    !Array.isArray(value.interests) ||
    value.interests.length > value.maxInterests
  )
    return false;
  const keys = new Set<string>();
  const byKey = new Map(topics.map((topic) => [topic.key, topic]));
  return value.interests.every((item: unknown) => {
    if (
      !object(item) ||
      !key(item.key) ||
      keys.has(item.key) ||
      !uuid(item.topicId) ||
      typeof item.chosenAt !== 'string' ||
      !Number.isFinite(Date.parse(item.chosenAt))
    )
      return false;
    const topic = byKey.get(item.key);
    if (topic?.id !== item.topicId || topic.category !== item.category) return false;
    keys.add(item.key);
    return true;
  });
}
function identical(view: MyInterests, keys: string[]): boolean {
  return (
    view.interests.length === keys.length && view.interests.every((row) => keys.includes(row.key))
  );
}
function validKeys(value: unknown, data: InterestData): value is string[] {
  if (
    !Array.isArray(value) ||
    value.length > data.view.maxInterests ||
    new Set(value).size !== value.length
  )
    return false;
  const available = new Set(data.topics.map((topic) => topic.key));
  return value.every((value: unknown) => key(value) && available.has(value));
}
async function json(path: string, body?: { keys: string[] }): Promise<unknown> {
  let whole = false;
  const result = await api<unknown>(path, {
    ...(body ? { method: 'PUT', body } : {}),
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 262144,
    onHeaders(headers) {
      whole =
        !headers.has('content-range') &&
        headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
    },
  });
  if (!whole) throw new Error('Interests unavailable');
  return result;
}
function projectView(view: MyInterests): MyInterests {
  return {
    maxInterests: view.maxInterests,
    interests: view.interests.map(({ topicId, key, category, chosenAt }) => ({
      topicId,
      key,
      category,
      chosenAt,
    })),
  };
}
function projectTopics(topics: InterestTopic[]): InterestTopic[] {
  return topics.map(({ id, key, category, sortOrder, hashtags }) => ({
    id,
    key,
    category,
    sortOrder,
    hashtags: [...hashtags],
  }));
}
async function readData(): Promise<InterestData | null> {
  const topics = await json('/api/v1/interests');
  if (!vocabulary(topics)) return null;
  const view = await json('/api/v1/users/me/interests');
  return complete(view, topics) ? { topics: projectTopics(topics), view: projectView(view) } : null;
}
export async function readOwnedInterests(owner: InterestOwner): Promise<InterestData | null> {
  try {
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) return null;
    const data = await readData();
    return data && (await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok ? data : null;
  } catch {
    return null;
  }
}
/** The replacement contract is set-valued. Do not silently trim, deduplicate, truncate, or
 * substitute a missing receipt. The current-own precheck is not a cross-device atomic CAS. */
export async function saveInterests(
  owner: InterestOwner,
  baseline: string[],
  keys: string[],
): Promise<ActionResult & { interests?: MyInterests }> {
  const t = await getT();
  let data: InterestData | null = null;
  try {
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) return review;
    data = await readData();
    if (
      !data ||
      !validKeys(baseline, data) ||
      !validKeys(keys, data) ||
      !identical(data.view, baseline)
    )
      return review;
    if (identical(data.view, keys)) return { ok: true, interests: data.view };
    const receipt = await json('/api/v1/users/me/interests', { keys });
    if (
      !complete(receipt, data.topics) ||
      receipt.maxInterests !== data.view.maxInterests ||
      !identical(receipt, keys)
    )
      return review;
  } catch (error) {
    if (error instanceof ApiError && [400, 422].includes(error.status) && error.code !== 'UNKNOWN')
      return { ok: false, error: error.message, code: error.code };
    return review;
  }
  try {
    if (!data || !(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) return review;
    const stored = await json('/api/v1/users/me/interests');
    if (
      !complete(stored, data.topics) ||
      stored.maxInterests !== data.view.maxInterests ||
      !identical(stored, keys)
    )
      return review;
    return (await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok
      ? { ok: true, interests: projectView(stored) }
      : review;
  } catch {
    return { ok: false, code: 'INTEREST_REVIEW', error: t('interests.saveUnconfirmed') };
  }
}
