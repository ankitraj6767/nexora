import { completeLoginJson, completeSessionReceipt } from '@/lib/login-receipts';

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
/** Email and phone registration share the same flat native TokenResponse. */
export const confirmedEmailSession = completeSessionReceipt;
export const completeAuthJson = completeLoginJson;
