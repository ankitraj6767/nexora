/** Native step-up receipts must be current and match the server's documented 15-minute window. */
export function staffStepUpProof(value: unknown, start: number, end: number): boolean {
  if (!value || typeof value !== 'object') return false;
  const receipt = value as { steppedUpAt?: unknown; validForSeconds?: unknown };
  if (typeof receipt.steppedUpAt !== 'string' || receipt.validForSeconds !== 900) return false;
  const time = Date.parse(receipt.steppedUpAt);
  return Number.isFinite(time) && time >= start - 60_000 && time <= end + 60_000;
}

/** Check public challenge binding defensively before the API performs cryptographic verification.
 * Never log the response or reconstruct the assertion. */
export function matchesStaffStepUpChallenge(
  assertion: unknown,
  expectedChallenge: unknown,
): assertion is string {
  if (
    typeof assertion !== 'string' ||
    !assertion.trim() ||
    assertion.length > 20_000 ||
    typeof expectedChallenge !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(expectedChallenge)
  )
    return false;
  try {
    const value = JSON.parse(assertion) as { response?: { clientDataJSON?: unknown } };
    const encoded = value?.response?.clientDataJSON;
    if (typeof encoded !== 'string' || encoded.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(encoded))
      return false;
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      type?: unknown;
      challenge?: unknown;
    };
    return data.type === 'webauthn.get' && data.challenge === expectedChallenge;
  } catch {
    return false;
  }
}
