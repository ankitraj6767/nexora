import type { QueueSettings } from './queue';

const SCOPE = /^as_[0-9a-f]{64}$/;
export const ANALYTICS_PRIVACY_CHANNEL = 'nx-analytics-privacy-v1';

type OptOut = { kind: 'analytics-opt-out'; scope: string };
/**
 * Document-lifetime privacy floor. A deliberate opt-out prevents any old grant
 * from reviving this scope until a fresh authorized document establishes consent.
 * No persistent raw account/session identifiers, and no broadcast of actual events.
 */
export class AnalyticsConsentFloor {
  private readonly denied = new Set<string>();

  withdraw(settings: QueueSettings): OptOut | null {
    const { scope, signedIn } = settings;
    if (!signedIn || !scope || !SCOPE.test(scope)) return null;
    this.denied.add(scope);
    return { kind: 'analytics-opt-out', scope };
  }

  receive(value: unknown, settings: QueueSettings): boolean {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !('kind' in value) ||
      !('scope' in value) ||
      Object.keys(value).length !== 2 ||
      value.kind !== 'analytics-opt-out' ||
      value.scope !== settings.scope
    )
      return false;
    return this.withdraw(settings) !== null;
  }

  effective(settings: QueueSettings): QueueSettings {
    return settings.scope && this.denied.has(settings.scope)
      ? { ...settings, consent: 'denied' }
      : settings;
  }
}
