'use server';

import { api, ApiError } from '@/lib/api';
import type { ActionResult } from '../../actions';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { readNotificationPreferences } from './notification-read';
import {
  completePreferences,
  isWholePreferenceJson,
  sameChannels,
  previewMode,
  quietPair,
  quietHours,
  sameQuiet,
  deliveryMatches,
  type DeliveryChange,
  type CategoryPreference,
  type NotificationPreferencesView,
} from './notification-view';

export type { CategoryPreference, NotificationPreferencesView } from './notification-view';

const SAVE_FAILED = 'We could not save that change.';
const review = { ok: false, code: 'NOTIFICATION_PREFS_REVIEW' } as const;
type Channels = Pick<CategoryPreference, 'inApp' | 'push' | 'email'>;
const channelKeys = ['inApp', 'push', 'email'] as const;

function validChannels(value: unknown): value is Channels {
  return (
    !!value &&
    typeof value === 'object' &&
    channelKeys.every(
      (key) => key in value && typeof (value as Record<string, unknown>)[key] === 'boolean',
    )
  );
}

/** One explicit category change; verify the rendered owner, current known baseline and all
 * three policy values. The existing backend merge preserves other rows; the precheck is
 * not an atomic conditional write for another device changing this same category. */
export async function setCategoryChannels(
  userId: string,
  binding: string,
  category: string,
  before: Channels,
  channels: Channels,
): Promise<ActionResult & { view?: NotificationPreferencesView }> {
  if (
    typeof category !== 'string' ||
    !/^[A-Z][A-Z0-9_]{0,63}$/.test(category) ||
    !validChannels(before) ||
    !validChannels(channels) ||
    channelKeys.filter((key) => before[key] !== channels[key]).length !== 1
  )
    return review;
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return review;
    const fresh = await readNotificationPreferences();
    const current = fresh?.categories.find((row) => row.category === category);
    if (!fresh || !current || !sameChannels(current, before)) return review;
    if (
      (!fresh.pushAvailable && channels.push !== before.push) ||
      (!fresh.emailAvailable && channels.email !== before.email)
    )
      return review;
    const enabled = [
      ...(channels.inApp ? ['IN_APP'] : []),
      ...(channels.push ? ['PUSH'] : []),
      ...(channels.email ? ['EMAIL'] : []),
    ];
    let completeJson = false;
    const view = await api<unknown>('/api/v1/users/me/notification-preferences', {
      method: 'PATCH',
      body: { categories: { [category]: enabled } },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders: (headers) => {
        completeJson = isWholePreferenceJson(headers);
      },
    });
    if (!completeJson || !completePreferences(view)) return review;
    const confirmed = view.categories.find((row) => row.category === category);
    const returned = new Set(view.categories.map((row) => row.category));
    if (
      !confirmed ||
      !sameChannels(confirmed, channels) ||
      !fresh.categories.every((row) => returned.has(row.category))
    )
      return review;
    return { ok: true, view };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 403, 408, 409].includes(error.status) &&
      error.code !== 'UNKNOWN'
    )
      return { ok: false, error: error.message || SAVE_FAILED, code: error.code };
    return review;
  }
}

/** Persist only the explicitly selected preview or complete quiet-hours window. A fresh
 * baseline protects against known stale edits; the backend's merge keeps other fields. */
export async function setNotificationDelivery(
  userId: string,
  binding: string,
  change: DeliveryChange,
): Promise<ActionResult & { view?: NotificationPreferencesView }> {
  if (!change || typeof change !== 'object') return review;
  if (change.kind === 'preview') {
    if (!previewMode(change.before) || !previewMode(change.value) || change.before === change.value)
      return review;
  } else if (change.kind === 'quiet') {
    if (
      !quietPair(change.before) ||
      !quietPair(change.value) ||
      sameQuiet(change.before, change.value)
    )
      return review;
  } else return review;
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return review;
    const fresh = await readNotificationPreferences();
    if (
      !fresh ||
      (change.kind === 'preview'
        ? fresh.previewMode !== change.before
        : !sameQuiet(quietHours(fresh), change.before))
    )
      return review;
    const body =
      change.kind === 'preview'
        ? { previewMode: change.value }
        : change.value.start === null
          ? { clearQuietHours: true }
          : { quietHoursStart: change.value.start, quietHoursEnd: change.value.end };
    let completeJson = false;
    const view = await api<unknown>('/api/v1/users/me/notification-preferences', {
      method: 'PATCH',
      body,
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders: (headers) => {
        completeJson = isWholePreferenceJson(headers);
      },
    });
    if (!completeJson || !completePreferences(view) || !deliveryMatches(view, change))
      return review;
    const returned = new Set(view.categories.map((row) => row.category));
    if (!fresh.categories.every((row) => returned.has(row.category))) return review;
    return { ok: true, view };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 403, 408, 409].includes(error.status) &&
      error.code !== 'UNKNOWN'
    )
      return { ok: false, error: error.message || SAVE_FAILED, code: error.code };
    return review;
  }
}
