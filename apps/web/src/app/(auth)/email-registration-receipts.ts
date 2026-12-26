import type { TokenResponse } from '@/lib/types';

/** The native uniform response masks exactly the email submitted, not an account lookup. */
function maskedSubmittedEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at);
  if (local.length <= 2) return '*'.repeat(local.length) + domain;
  return (
    local.charAt(0) +
    '*'.repeat(Math.min(5, local.length - 2)) +
    local.charAt(local.length - 1) +
    domain
  );
}
function row(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function confirmedEmailPending(value: unknown, requestedEmail: string): boolean {
  const receipt = row(value);
  return (
    !!receipt &&
    receipt.channel === 'EMAIL' &&
    receipt.destinationHint === maskedSubmittedEmail(requestedEmail) &&
    typeof receipt.validForSeconds === 'number' &&
    Number.isSafeInteger(receipt.validForSeconds) &&
    receipt.validForSeconds > 0
  );
}
function token(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/\s/.test(value);
}
function instant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
/** The native flat TokenResponse must be complete before local session persistence. */
export function confirmedEmailSession(value: unknown): value is TokenResponse {
  const receipt = row(value);
  return (
    !!receipt &&
    receipt.tokenType === 'Bearer' &&
    token(receipt.accessToken) &&
    token(receipt.refreshToken) &&
    typeof receipt.expiresIn === 'number' &&
    Number.isSafeInteger(receipt.expiresIn) &&
    receipt.expiresIn > 0 &&
    instant(receipt.accessTokenExpiresAt) &&
    instant(receipt.refreshTokenExpiresAt) &&
    typeof receipt.sessionId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(receipt.sessionId)
  );
}
export function completeAuthJson(headers: Headers): boolean {
  const media = headers.get('content-type');
  return (
    !headers.has('content-range') &&
    media !== null &&
    !media.includes(',') &&
    media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  );
}
