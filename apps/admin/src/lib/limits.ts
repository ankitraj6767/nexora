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

/**
 * The shortest `note` the triage, approval-decision and dead-letter bodies accept (`@Size(min = 3)`).
 *
 * The console asks for more than this where the note is the only record of why — see each form — but
 * never less, because a note the server would refuse is a round trip that can only fail.
 */
export const NOTE_MIN = 3;

/** `DeadLetterController.NoteRequest`: `@Size(max = 900)`. */
export const DEAD_LETTER_NOTE_MAX = 900;

/** Approval request bodies: `justification` / `reason` are `@Size(min = 10, max = 500)`. */
export const APPROVAL_REASON_MIN = 10;

/** `AnnouncementController.AnnouncementRequest`: title and body maxima. */
export const ANNOUNCEMENT_TITLE_MAX = 200;
export const ANNOUNCEMENT_BODY_MAX = 2000;

/** `AccountRiskService`: a trust-level override may run for at most this long. */
export const TRUST_OVERRIDE_MAX_DAYS = 90;
/** `ModerationConsoleController.OpenCaseRequest.note`: `@Size(min = 10, max = 1000)`. */
export const CASE_NOTE_MIN = 10;
export const CASE_NOTE_MAX = 1000;
/** `ModerationCaseWorkController.NoteRequest.body` (`CaseNoteService.BODY_MIN`/`BODY_MAX`). */
export const REVIEW_NOTE_MIN = 3;
export const REVIEW_NOTE_MAX = 1000;
/** `ModerationController.EscalateRequest.note`: `@Size(max = 500)`. Optional. */
export const ESCALATION_NOTE_MAX = 500;

/** `AdminStaffController.InvitationRequest.email`: `@Size(max = 254)`. */
export const INVITATION_EMAIL_MAX = 254;
/** `StaffAccountService.INVITATION_TTL`: how long an invitation link works. */
export const INVITATION_TTL_DAYS = 7;
/** `StaffInvitationController.AcceptRequest.token`: `@Size(max = 200)`. */
export const INVITATION_TOKEN_MAX = 200;

/** `IncidentService.TITLE_MAX` / `SUMMARY_MAX`, and the `admin_incident` columns (V1070). */
export const INCIDENT_TITLE_MAX = 200;
export const INCIDENT_SUMMARY_MAX = 4000;
