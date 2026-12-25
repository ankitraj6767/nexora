import type { RegistrationOptionsJSON } from '@/lib/webauthn-client';
import { emailUuid } from './email-receipts';

export const bindingShape = /^[0-9a-f]{64}$/;

function row(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max;
}

function base64url(value: unknown, maxBytes: number, exactBytes?: number): value is string {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length > Math.ceil((maxBytes * 4) / 3)
  )
    return false;
  const bytes = Buffer.from(value, 'base64url');
  return (
    bytes.length > 0 &&
    bytes.length <= maxBytes &&
    (exactBytes === undefined || bytes.length === exactBytes) &&
    bytes.toString('base64url') === value
  );
}

export function ownRegistrationOptions(
  raw: unknown,
  userId: string,
  handle: string,
): RegistrationOptionsJSON | null {
  const options = row(raw);
  if (
    !options ||
    !emailUuid.test(userId) ||
    !base64url(options.challenge, 32, 32) ||
    !text(options.rpId, 253) ||
    !/^[a-z0-9.-]+$/i.test(options.rpId) ||
    !text(options.rpName, 256) ||
    options.userHandle !== Buffer.from(userId.replace(/-/g, ''), 'hex').toString('base64url') ||
    options.userName !== handle ||
    options.userDisplayName !== handle ||
    !Array.isArray(options.algorithms) ||
    options.algorithms.length === 0 ||
    options.algorithms.length > 20 ||
    !options.algorithms.every(
      (value): value is number => typeof value === 'number' && Number.isSafeInteger(value),
    ) ||
    typeof options.timeoutMs !== 'number' ||
    !Number.isSafeInteger(options.timeoutMs) ||
    options.timeoutMs < 1 ||
    options.timeoutMs > 600000 ||
    !Array.isArray(options.excludeCredentials) ||
    options.excludeCredentials.length > 10 ||
    !options.excludeCredentials.every((value): value is string => base64url(value, 1024)) ||
    (options.userVerification !== 'preferred' && options.userVerification !== 'required') ||
    (options.residentKey !== undefined &&
      options.residentKey !== 'preferred' &&
      options.residentKey !== 'required' &&
      options.residentKey !== 'discouraged')
  )
    return null;
  return {
    challenge: options.challenge,
    rpId: options.rpId,
    rpName: options.rpName,
    userHandle: options.userHandle,
    userName: handle,
    userDisplayName: handle,
    algorithms: options.algorithms,
    timeoutMs: options.timeoutMs,
    excludeCredentials: options.excludeCredentials,
    userVerification: options.userVerification,
    ...(options.residentKey ? { residentKey: options.residentKey } : {}),
  };
}

/** A local correlation check only; origin and all cryptographic attestation checks remain server-authoritative. */
export function matchesRegistrationChallenge(response: unknown, challenge: string): boolean {
  if (typeof response !== 'string' || response.length > 20000 || !base64url(challenge, 32, 32))
    return false;
  try {
    const outer = row(JSON.parse(response));
    const data = row(outer?.response);
    if (
      outer?.type !== 'public-key' ||
      !base64url(outer.rawId, 1024) ||
      outer.id !== outer.rawId ||
      !base64url(data?.clientDataJSON, 8192) ||
      !base64url(data?.attestationObject, 15000)
    )
      return false;
    const client = row(JSON.parse(Buffer.from(data.clientDataJSON, 'base64url').toString('utf8')));
    return client?.type === 'webauthn.create' && client.challenge === challenge;
  } catch {
    return false;
  }
}

function utc(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)
  )
    return false;
  const seconds = value.slice(0, 19);
  const ms = Date.parse(seconds + 'Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === seconds;
}

export function readPasskeyReceipt(raw: unknown, label: string | null): { id: string } | null {
  const credential = row(raw);
  return typeof credential?.id === 'string' &&
    emailUuid.test(credential.id) &&
    (credential.label ?? null) === label &&
    typeof credential.backedUp === 'boolean' &&
    typeof credential.userVerificationCapable === 'boolean' &&
    utc(credential.createdAt)
    ? { id: credential.id }
    : null;
}
