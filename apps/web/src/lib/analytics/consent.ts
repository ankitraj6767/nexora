import { cache } from 'react';
import { api } from '../api';
import { getAccessToken } from '../session';
import { analyticsScope } from './scope';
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
  scope: string | null;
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
  let token: string | undefined;
  try {
    token = await getAccessToken();
  } catch {
    return { consent: 'denied', minor: true, signedIn: true, scope: null };
  }
  const scope = analyticsScope(token);
  if (!token) return { consent: 'unknown', minor: false, signedIn: false, scope };
  if (!scope) return { consent: 'denied', minor: true, signedIn: true, scope: null };
  try {
    let whole = false;
    const response = await api<PrivacySettingsResponse>('/api/v1/privacy/settings', {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders: (headers) => {
        const media = headers.get('content-type');
        whole =
          !headers.has('content-range') &&
          media !== null &&
          !media.includes(',') &&
          media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    const rows = Array.isArray(response.settings)
      ? response.settings.filter((setting) => setting?.key === ANALYTICS_SETTING)
      : [];
    const value = rows[0]?.value;
    if (
      !whole ||
      rows.length !== 1 ||
      typeof response.minor !== 'boolean' ||
      (value !== 'true' && value !== 'false')
    )
      return { consent: 'denied', minor: true, signedIn: true, scope };
    return {
      consent: value === 'true' ? 'granted' : 'denied',
      minor: response.minor,
      signedIn: true,
      scope,
    };
  } catch {
    return { consent: 'denied', minor: true, signedIn: true, scope };
  }
});
