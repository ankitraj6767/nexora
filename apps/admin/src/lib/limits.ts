/**
 * Server-enforced limits the console checks before sending a request.
 *
 * A separate module from `action-result.ts` because client components import these as values, and that
 * file imports `ApiError` and with it `next/headers`, which cannot enter a client bundle.
 *
 * Checking locally is not a control — the server enforces every one of these — it is so the reviewer is
 * told which field is short before the request, rather than receiving a `400 JUSTIFICATION_REQUIRED`
 * that names no field.
 */

/** `AuthorizationInterceptor`'s minimum for `X-Nexora-Justification`, after stripping. */
export const JUSTIFICATION_MIN = 20;

/** The longest reason any of the admin write bodies accept (`@Size(max = 500)`). */
export const REASON_MAX = 500;

/** `StaffRoleService`: a grant's expiry may be at most this far in the future. */
export const GRANT_MAX_DAYS = 365;
