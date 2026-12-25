import type { ConnectedAccountsStatus } from './ConnectedAccountsPanel';
import type { PasskeyView } from './PasskeysPanel';
import type { PhoneStatus } from './PhonePanel';
import type { Factors } from './useStepUp';
import { readPhoneState } from './phone-receipts';

interface MfaStatus {
  totpEnrolled: boolean;
  recoveryCodesRemaining: number;
  webauthnCredentials: number;
  webauthnAvailable: boolean;
}

type Read<T> = { kind: 'ready'; value: T } | { kind: 'unavailable' };
type Passkeys = Read<PasskeyView[]> | { kind: 'disabled' };
type ReadSecurityEndpoint = (path: string, options?: { anonymous: true }) => Promise<unknown>;

type SecurityRead =
  | { kind: 'mfaUnavailable' }
  | {
      kind: 'ready';
      mfa: MfaStatus;
      factors: Factors | null;
      passkeys: Passkeys;
      phone: Read<PhoneStatus>;
      connected: Read<ConnectedAccountsStatus>;
    };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function optionalText(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string';
}

function textList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((row) => typeof row === 'string');
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function confirmation(value: unknown): value is 'password' | 'step-up' {
  return value === 'password' || value === 'step-up';
}

function isMfa(value: unknown): value is MfaStatus {
  return (
    record(value) &&
    typeof value.totpEnrolled === 'boolean' &&
    count(value.recoveryCodesRemaining) &&
    count(value.webauthnCredentials) &&
    typeof value.webauthnAvailable === 'boolean'
  );
}

function isPasskeyList(value: unknown): value is PasskeyView[] {
  if (!Array.isArray(value)) {
    return false;
  }
  const ids = new Set<string>();
  const rows: unknown[] = value;
  for (const row of rows) {
    if (
      !record(row) ||
      typeof row.id !== 'string' ||
      row.id.length === 0 ||
      ids.has(row.id) ||
      !optionalText(row.label) ||
      typeof row.backedUp !== 'boolean' ||
      typeof row.userVerificationCapable !== 'boolean' ||
      !timestamp(row.createdAt)
    ) {
      return false;
    }
    ids.add(row.id);
  }
  return true;
}

function isPhone(value: unknown): value is PhoneStatus {
  return (
    record(value) &&
    typeof value.available === 'boolean' &&
    confirmation(value.confirmWith) &&
    textList(value.allowedPrefixes) &&
    (value.available
      ? readPhoneState(value) !== null
      : value.number == null && value.lastDigits == null)
  );
}

export function isConnected(value: unknown): value is ConnectedAccountsStatus {
  return (
    record(value) &&
    confirmation(value.confirmWith) &&
    typeof value.hasPassword === 'boolean' &&
    textList(value.providers) &&
    Array.isArray(value.connected) &&
    value.connected.every(
      (row: unknown) =>
        record(row) &&
        typeof row.provider === 'string' &&
        optionalText(row.email) &&
        timestamp(row.linkedAt),
    )
  );
}

function isWebauthnConfig(value: unknown): value is { capabilities: { webauthn: boolean } } {
  return (
    record(value) && record(value.capabilities) && typeof value.capabilities.webauthn === 'boolean'
  );
}

async function checked<T>(
  read: () => Promise<unknown>,
  valid: (value: unknown) => value is T,
): Promise<Read<T>> {
  try {
    const value = await read();
    if (valid(value)) {
      return { kind: 'ready', value };
    }
  } catch {
    // A failed or malformed read is not an empty account. Leave its controls closed.
  }
  return { kind: 'unavailable' };
}

/** Own-account reads only. A missing credential list is not a missing registered step-up factor. */
export async function readSecuritySettings(read: ReadSecurityEndpoint): Promise<SecurityRead> {
  const status = await checked(() => read('/api/v1/auth/mfa'), isMfa);
  if (status.kind !== 'ready') {
    return { kind: 'mfaUnavailable' };
  }

  const mfa = status.value;
  const [phone, connected, webauthn] = await Promise.all([
    checked(() => read('/api/v1/auth/contact/phone'), isPhone),
    checked(() => read('/api/v1/auth/oauth'), isConnected),
    mfa.webauthnAvailable
      ? checked(() => read('/api/v1/meta/config', { anonymous: true }), isWebauthnConfig)
      : null,
  ]);
  const code = mfa.totpEnrolled || mfa.recoveryCodesRemaining > 0;
  const passkey = webauthn?.kind === 'ready' && webauthn.value.capabilities.webauthn;
  const hasRegisteredKey = mfa.webauthnCredentials > 0;
  // If a passkey might be the only usable factor but its capability could not be verified, do not
  // tell the person they have no factor or offer a password path. A verified code remains usable.
  const factors =
    webauthn?.kind === 'unavailable' && hasRegisteredKey && !code
      ? null
      : { code, passkey: passkey && hasRegisteredKey };

  let passkeys: Passkeys = { kind: 'disabled' };
  if (passkey) {
    passkeys = await checked(() => read('/api/v1/auth/webauthn/credentials'), isPasskeyList);
    // The two authenticated reads can straddle a change. Don't render an inconsistent list as fact.
    if (passkeys.kind === 'ready' && passkeys.value.length !== mfa.webauthnCredentials) {
      passkeys = { kind: 'unavailable' };
    }
  } else if (webauthn?.kind === 'unavailable') {
    passkeys = { kind: 'unavailable' };
  }

  return { kind: 'ready', mfa, factors, passkeys, phone, connected };
}
