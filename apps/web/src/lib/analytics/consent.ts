import { cache } from 'react';
import { api } from '../api';
import { hasSession } from '../session';
import type { ConsentState } from './catalogue';

/** `GET /api/v1/privacy/settings` — `PrivacyController.SettingsResponse`. Only the fields read here. */
interface PrivacySettingsResponse {
  settings?: { key?: string; value?: string }[];
  minor?: boolean;
}

/** The setting behind `ConsentPurpose.ANALYTICS`. */
const ANALYTICS_SETTING = 'privacy.data.analytics_telemetry';

export interface AnalyticsConsent {
  consent: ConsentState;
  minor: boolean;
  signedIn: boolean;
}

/**
 * The viewer's analytics consent, as the API reports it.
 *
 * Read once per render (React `cache`) by the root layout and handed to the browser queue. It is a hint the
 * server re-verifies — the resolved flag cannot see a regional opt-in rule that still lacks a ledger grant — so it
 * can only ever make the client send *less* than the server would accept, never more.
 *
 * A signed-in viewer whose settings cannot be read is treated as `denied`, not `unknown`: `unknown` still lets the
 * strictly-necessary bucket through, and somebody who switched analytics off must not have that overridden by a
 * failed request.
 */
export const readAnalyticsConsent = cache(async (): Promise<AnalyticsConsent> => {
  if (!(await hasSession())) {
    return { consent: 'unknown', minor: false, signedIn: false };
  }
  try {
    const response = await api<PrivacySettingsResponse>('/api/v1/privacy/settings');
    const value = response.settings?.find((setting) => setting.key === ANALYTICS_SETTING)?.value;
    return {
      consent: value === 'true' ? 'granted' : 'denied',
      minor: response.minor === true,
      signedIn: true,
    };
  } catch {
    return { consent: 'denied', minor: false, signedIn: true };
  }
});
