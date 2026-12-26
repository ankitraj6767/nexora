import { THEME_COOKIE, isTheme } from './theme';
import { DATA_SAVER_COOKIE, isDataSaverChoice } from './data-saver';

type DeviceChoice = 'theme' | 'dataSaver';
/** Read only the intended readable device cookie. Duplicate names are ambiguous, not a receipt. */
export function confirmedDeviceCookie(
  key: DeviceChoice,
  value: string,
  cookieText: string,
): boolean {
  const name = key === 'theme' ? THEME_COOKIE : DATA_SAVER_COOKIE;
  const values = cookieText
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(name + '='))
    .map((part) => part.slice(name.length + 1));
  return value === 'system' ? values.length === 0 : values.length === 1 && values[0] === value;
}
/** Exact device-local acknowledgement and live cookie confirmation. Never auto-replay an unknown result. */
export async function saveDevicePreference(key: DeviceChoice, value: string): Promise<boolean> {
  if (key === 'theme' ? !isTheme(value) : key === 'dataSaver' ? !isDataSaverChoice(value) : true)
    return false;
  try {
    const response = await fetch('/api/device-preferences', {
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
