import { ApiError } from './api';

/**
 * The result every console Server Action returns, and the one translation from an API failure to it.
 *
 * <h2>Why one shape rather than one per screen</h2>
 * The console's writes fail in a small number of ways that each need a different remedy, and the remedy is
 * what the reviewer needs to read: sign in with a passkey, re-enter a code, ask for a permission, fix a
 * field. Seven screens each deciding how to word those drift apart, and then the same `403` reads as "you
 * can't" on one screen and "something went wrong" on another. So the decision is made once, here.
 *
 * <h2>Refusals name the permission and keep the request id</h2>
 * A refusal is the API's answer, rendered, not a UI guess. The permission a control needs is passed in by
 * the caller — the server's `403` body deliberately does not name it — so the reviewer can ask for the
 * right thing, which is the same rule `NoAccess` follows for panels. The request id is kept because it is
 * what makes a report about a refused action traceable in the access log.
 *
 * Server-only: this imports `ApiError`, which imports `next/headers`. Client components import the *type*
 * from here, which is erased.
 */
export interface ActionResult {
  error?: string;
  success?: string;
  /** The server wants a fresh second factor. The client shows the step-up prompt and retries. */
  needsStepUp?: boolean;
  /** The caller's role needs a hardware factor this session does not carry. Not fixable by a code. */
  needsPasskey?: boolean;
  /** The API's error code, when there was one. */
  code?: string;
}

export function describeFailure(
  error: unknown,
  permission: string | undefined,
  fallback = 'We could not reach the API. Try again.',
): ActionResult {
  if (!(error instanceof ApiError)) {
    return { error: fallback };
  }
  const reference = error.requestId ? ` (request ${error.requestId})` : '';
  if (error.needsStrongerFactor) {
    return {
      needsPasskey: true,
      code: error.code,
      error: `Your role requires a security key or passkey for this, and this console session was opened with an authenticator code. ${error.message}${reference}`,
    };
  }
  if (error.needsStepUp) {
    return {
      needsStepUp: true,
      code: error.code,
      error: 'Confirm your identity again before making this change.',
    };
  }
  if (error.isForbidden) {
    /*
     * Two different refusals arrive as 403: "your roles lack the permission" and a business rule the
     * server enforces on top of it — the grant ceiling, the self-grant refusal, "you made the original
     * decision". Both are shown with the server's own sentence, because only the server knows which it
     * was; the permission is added as context rather than as the diagnosis.
     */
    return {
      code: error.code,
      error: permission
        ? `Refused: ${error.message} This action needs ${permission}; if your roles include it, the server refused on a rule such as the grant ceiling or separation of duties.${reference}`
        : `Refused: ${error.message}${reference}`,
    };
  }
  return { code: error.code, error: `${error.message}${reference}` };
}
