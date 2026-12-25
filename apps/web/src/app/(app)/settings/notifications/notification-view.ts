export interface CategoryPreference {
  category: string;
  inApp: boolean;
  push: boolean;
  email: boolean;
}

export interface NotificationPreferencesView {
  categories: CategoryPreference[];
  previewMode: PreviewMode;
  quietHoursStart?: number | null;
  quietHoursEnd?: number | null;
  pushAvailable: boolean;
  emailAvailable: boolean;
  customised: boolean;
}

export function hour(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23;
}

export function completePreferences(value: unknown): value is NotificationPreferencesView {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const view = value as Record<string, unknown>;
  if (
    !Array.isArray(view.categories) ||
    view.categories.length > 64 ||
    (view.previewMode !== 'FULL' &&
      view.previewMode !== 'SENDER_ONLY' &&
      view.previewMode !== 'GENERIC') ||
    typeof view.customised !== 'boolean' ||
    typeof view.pushAvailable !== 'boolean' ||
    typeof view.emailAvailable !== 'boolean'
  )
    return false;
  if (
    !(view.quietHoursStart == null && view.quietHoursEnd == null) &&
    !(hour(view.quietHoursStart) && hour(view.quietHoursEnd))
  )
    return false;

  const seen = new Set<string>();
  for (const item of view.categories) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return false;
    const row = item as Record<string, unknown>;
    if (
      typeof row.category !== 'string' ||
      !/^[A-Z][A-Z0-9_]{0,63}$/.test(row.category) ||
      seen.has(row.category) ||
      typeof row.inApp !== 'boolean' ||
      typeof row.push !== 'boolean' ||
      typeof row.email !== 'boolean'
    )
      return false;
    seen.add(row.category);
  }
  return true;
}

export function isWholePreferenceJson(headers: Headers): boolean {
  const media = headers.get('content-type');
  return (
    !headers.has('content-range') &&
    media !== null &&
    !media.includes(',') &&
    media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  );
}

export function sameChannels(
  left: Pick<CategoryPreference, 'inApp' | 'push' | 'email'>,
  right: Pick<CategoryPreference, 'inApp' | 'push' | 'email'>,
): boolean {
  return left.inApp === right.inApp && left.push === right.push && left.email === right.email;
}

export type PreviewMode = 'FULL' | 'SENDER_ONLY' | 'GENERIC';
export type QuietHours = { start: number | null; end: number | null };
export type DeliveryChange =
  | { kind: 'preview'; before: PreviewMode; value: PreviewMode }
  | { kind: 'quiet'; before: QuietHours; value: QuietHours };
export function previewMode(value: unknown): value is PreviewMode {
  return value === 'FULL' || value === 'SENDER_ONLY' || value === 'GENERIC';
}
export function quietPair(value: unknown): value is QuietHours {
  if (!value || typeof value !== 'object' || !('start' in value) || !('end' in value)) return false;
  return (value.start === null && value.end === null) || (hour(value.start) && hour(value.end));
}
export function quietHours(view: NotificationPreferencesView): QuietHours {
  return { start: view.quietHoursStart ?? null, end: view.quietHoursEnd ?? null };
}
export function sameQuiet(left: QuietHours, right: QuietHours): boolean {
  return left.start === right.start && left.end === right.end;
}
export function deliveryMatches(
  view: NotificationPreferencesView,
  change: DeliveryChange,
): boolean {
  return change.kind === 'preview'
    ? view.previewMode === change.value
    : sameQuiet(quietHours(view), change.value);
}
