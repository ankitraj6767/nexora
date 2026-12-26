import { ApiError } from './api';
import type { AccountState } from './types';
import type { ConfirmedRoleChange } from './role-receipt';
import type { LabeledInvitationRevocation } from './invitation-receipt';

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
  /** The factor or authorized retry transport did not yield an authoritative result; review before another decision. */
  actionUnconfirmed?: true;
  /** Exact account and state returned by a successful account-state write. */
  confirmedAccountState?: { userId: string; state: AccountState };
  confirmedRoleChange?: ConfirmedRoleChange;
  roleChangeUnconfirmed?: boolean;
  confirmedInvitationRevocation?: LabeledInvitationRevocation;
  invitationRevocationUnconfirmed?: boolean;
  /** The server wants a fresh second factor. The client shows the step-up prompt and retries. */
  needsStepUp?: boolean;
  /** The caller's role needs a hardware factor this session does not carry. Not fixable by a code. */
  needsPasskey?: boolean;
  /** The API's error code, when there was one. */
  code?: string;
  /**
   * Per-field messages from a `400 VALIDATION_FAILED`, keyed by the server's field name (`value`,
   * `endsAt`, `target.countries`). A form renders each next to its input with `aria-describedby`.
   */
  fieldErrors?: Record<string, string>;
  /** The field-error codes, keyed the same way (`OUT_OF_BOUNDS`, `BEFORE_START`). */
  fieldCodes?: Record<string, string>;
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
  if (error.fieldErrors.length > 0) {
    /*
     * The top-level sentence on a validation failure is generic; the specific ones are per field. Both are
     * returned: the map for the form to place next to its inputs, and the joined text so a caller that
     * renders only `error` still says what was wrong rather than "isn't valid".
     */
    const fieldErrors: Record<string, string> = {};
    const fieldCodes: Record<string, string> = {};
    for (const detail of error.fieldErrors) {
      fieldErrors[detail.field] = detail.message;
      fieldCodes[detail.field] = detail.code;
    }
    return {
      code: error.code,
      fieldErrors,
      fieldCodes,
      error: `${error.message} ${error.fieldErrors.map((detail) => detail.message).join(' ')}${reference}`,
    };
  }
  return { code: error.code, error: `${error.message}${reference}` };
}
