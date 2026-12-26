'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid } from '@/lib/validate';
import {
  category,
  checkedPreference,
  samePreference,
  type Preference,
  type Category,
} from './preferences';
import { readWellbeing, WELLBEING_PATH } from './read';
export type WellbeingResult =
  | { status: 'confirmed'; preferences: Preference[]; message: string }
  | { status: 'refused' | 'unconfirmed'; message: string };
const unknown: WellbeingResult = {
  status: 'unconfirmed',
  message:
    'Your current wellbeing preferences could not be confirmed. Refresh them before making another change.',
};
const refused: WellbeingResult = {
  status: 'refused',
  message: 'Your current session cannot change these preferences.',
};
function failure(error: unknown): WellbeingResult {
  return error instanceof ApiError && error.isForbidden ? refused : unknown;
}
async function current(actorId: string) {
  const state = await readWellbeing(actorId);
  if (state.status !== 'ready') return { status: state.status } as const;
  return state.actorId === actorId
    ? ({ status: 'ready', preferences: state.preferences } as const)
    : ({ status: 'unavailable' } as const);
}
export async function optOutCategory(
  actorId: string,
  requested: Category,
): Promise<WellbeingResult> {
  if (!isUuid(actorId) || !category(requested)) return unknown;
  try {
    const before = await current(actorId);
    if (before.status !== 'ready') return before.status === 'denied' ? refused : unknown;
    const existing = before.preferences.find((row) => row.category === requested);
    if (existing)
      return {
        status: 'confirmed',
        preferences: before.preferences,
        message: 'Already opted out. Your current preference was not changed.',
      };
    const receipt = checkedPreference(
      await api<unknown>(WELLBEING_PATH, {
        method: 'POST',
        body: { category: requested },
        expectedStatus: 200,
      }),
    );
    if (receipt?.category !== requested) return unknown;
    const after = await current(actorId);
    if (after.status !== 'ready' || !after.preferences.some((row) => samePreference(row, receipt)))
      return unknown;
    return { status: 'confirmed', preferences: after.preferences, message: 'Opt-out confirmed.' };
  } catch (error) {
    return failure(error);
  }
}
export async function optInCategory(
  actorId: string,
  displayed: Preference,
): Promise<WellbeingResult> {
  const expected = checkedPreference(displayed);
  if (!isUuid(actorId) || !expected) return unknown;
  try {
    const before = await current(actorId);
    if (before.status !== 'ready') return before.status === 'denied' ? refused : unknown;
    if (!before.preferences.some((row) => samePreference(row, expected))) return unknown;
    const receipt = await api<void>(
      WELLBEING_PATH +
        '/' +
        encodeURIComponent(expected.category) +
        '?' +
        new URLSearchParams({ preferenceId: expected.preferenceId }).toString(),
      { method: 'DELETE', expectedStatus: 204 },
    );
    if (receipt !== undefined) return unknown;
    const after = await current(actorId);
    if (
      after.status !== 'ready' ||
      after.preferences.some((row) => row.category === expected.category)
    )
      return unknown;
    return { status: 'confirmed', preferences: after.preferences, message: 'Opt-out removed.' };
  } catch (error) {
    return failure(error);
  }
}
