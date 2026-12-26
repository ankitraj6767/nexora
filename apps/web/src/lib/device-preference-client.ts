import { THEME_COOKIE, THEMES } from './theme';
import { DATA_SAVER_COOKIE, DATA_SAVER_CHOICES } from './data-saver';
import {
  MOTION_COOKIE,
  MOTION_CHOICES,
  CONTRAST_COOKIE,
  CONTRAST_CHOICES,
  TEXT_SIZE_COOKIE,
  TEXT_SIZE_CHOICES,
  type AccessibilityPreferences,
} from './accessibility';

type DeviceChoice = 'theme' | 'dataSaver';
type AccessibilityChoice = keyof AccessibilityPreferences;
type ChoiceKey = DeviceChoice | AccessibilityChoice;
const preference = {
  theme: { name: THEME_COOKIE, choices: THEMES, fallback: 'system' },
  dataSaver: { name: DATA_SAVER_COOKIE, choices: DATA_SAVER_CHOICES, fallback: 'system' },
  motion: { name: MOTION_COOKIE, choices: MOTION_CHOICES, fallback: 'system' },
  textSize: { name: TEXT_SIZE_COOKIE, choices: TEXT_SIZE_CHOICES, fallback: 'default' },
  contrast: { name: CONTRAST_COOKIE, choices: CONTRAST_CHOICES, fallback: 'system' },
} as const satisfies Record<
  ChoiceKey,
  { name: string; choices: readonly string[]; fallback: string }
>;
/** Read only the intended readable device cookie. Duplicate names are ambiguous, not a receipt. */
export function confirmedDeviceCookie(key: ChoiceKey, value: string, cookieText: string): boolean {
  const selected = preference[key];
  if (!selected || !(selected.choices as readonly string[]).includes(value)) return false;
  const { name, fallback } = selected;
  const values = cookieText
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(name + '='))
    .map((part) => part.slice(name.length + 1));
  return value === fallback ? values.length === 0 : values.length === 1 && values[0] === value;
}
async function savePreference(
  endpoint: '/api/device-preferences' | '/api/accessibility',
  key: ChoiceKey,
  value: string,
): Promise<boolean> {
  const selected = preference[key];
  if (!selected || !(selected.choices as readonly string[]).includes(value)) return false;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.status === 204 && confirmedDeviceCookie(key, value, document.cookie);
  } catch {
    return false;
  }
}
/** Exact device-local acknowledgement and live cookie confirmation. Never auto-replay an unknown result. */
export async function saveDevicePreference(key: DeviceChoice, value: string): Promise<boolean> {
  if (key !== 'theme' && key !== 'dataSaver') return false;
  return savePreference('/api/device-preferences', key, value);
}
/** Preserve the accessibility endpoint and independent key receipts. */
export async function saveAccessibilityPreference(
  key: AccessibilityChoice,
  value: string,
): Promise<boolean> {
  if (key !== 'motion' && key !== 'textSize' && key !== 'contrast') return false;
  return savePreference('/api/accessibility', key, value);
}
