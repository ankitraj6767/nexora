import type { AssertionOptionsJSON } from './webauthn-client';

const transportNames = new Set(['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card']);
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
/** Native WebAuthn challenge is 32 bytes encoded as canonical unpadded base64url. */
function challenge(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);
}
function rpId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 253 &&
    value.split('.').every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))
  );
}
function credentialId(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value))
    return false;
  const remainder = value.length % 4;
  if (remainder === 1) return false;
  if (remainder === 2) return /[AQgw]$/.test(value);
  if (remainder === 3) return /[AEIMQUYcgkosw048]$/.test(value);
  return true;
}
function allowedCredentials(value: unknown): AssertionOptionsJSON['allowCredentials'] | null {
  if (!Array.isArray(value) || value.length > 10) return null;
  const ids = new Set<string>();
  const rows: AssertionOptionsJSON['allowCredentials'] = [];
  for (const item of value as unknown[]) {
    const row = record(item);
    if (
      !row ||
      !credentialId(row.id) ||
      ids.has(row.id) ||
      !Array.isArray(row.transports) ||
      row.transports.length > transportNames.size
    )
      return null;
    const transports = (row.transports as unknown[]).filter(
      (name): name is string => typeof name === 'string' && transportNames.has(name),
    );
    if (
      transports.length !== row.transports.length ||
      new Set(transports).size !== transports.length
    )
      return null;
    ids.add(row.id);
    rows.push({ id: row.id, transports });
  }
  return rows;
}
/** Preserve the two real native assertion contracts: passwordless discoverable credentials
 * always require UV; MFA uses its enrolled allow-list and the actual configured UV policy. */
export function confirmedPasskeyLoginOptions(
  value: unknown,
  mode: 'passwordless' | 'mfa',
): AssertionOptionsJSON | null {
  const receipt = record(value);
  if (
    !receipt ||
    !challenge(receipt.challenge) ||
    !rpId(receipt.rpId) ||
    typeof receipt.timeoutMs !== 'number' ||
    !Number.isSafeInteger(receipt.timeoutMs) ||
    receipt.timeoutMs <= 0 ||
    receipt.timeoutMs > 0xffffffff
  )
    return null;
  const allowed = allowedCredentials(receipt.allowCredentials);
  if (!allowed) return null;
  if (mode === 'passwordless') {
    if (receipt.userVerification !== 'required' || allowed.length !== 0) return null;
  } else if (
    (receipt.userVerification !== 'required' && receipt.userVerification !== 'preferred') ||
    allowed.length === 0
  )
    return null;
  return {
    challenge: receipt.challenge,
    rpId: receipt.rpId,
    timeoutMs: receipt.timeoutMs,
    allowCredentials: allowed,
    userVerification: receipt.userVerification,
  };
}
