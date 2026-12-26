/** Native provider exchange may return an exact pending signup, but never simultaneous authentication. */
export function confirmedOAuthSignup(
  value: unknown,
  now = Date.now(),
): { ticket: string; email: string; suggestedName?: string; expiresAt: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const outcome = value as Record<string, unknown>;
  if (
    outcome.status !== 'SIGNUP_REQUIRED' ||
    outcome.newDevice !== false ||
    outcome.reactivated !== false ||
    outcome.tokens != null ||
    outcome.mfa != null ||
    outcome.deviceVerification != null ||
    !outcome.signup ||
    typeof outcome.signup !== 'object' ||
    Array.isArray(outcome.signup)
  )
    return null;
  const signup = outcome.signup as Record<string, unknown>;
  if (
    typeof signup.ticket !== 'string' ||
    !signup.ticket ||
    /\s/.test(signup.ticket) ||
    typeof signup.email !== 'string' ||
    !/^[^\s@]+@[^\s@]+$/.test(signup.email) ||
    (signup.suggestedName != null && typeof signup.suggestedName !== 'string') ||
    typeof signup.expiresAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(signup.expiresAt) ||
    !(Date.parse(signup.expiresAt) > now)
  )
    return null;
  return {
    ticket: signup.ticket,
    email: signup.email,
    expiresAt: signup.expiresAt,
    ...(signup.suggestedName ? { suggestedName: signup.suggestedName } : {}),
  };
}
