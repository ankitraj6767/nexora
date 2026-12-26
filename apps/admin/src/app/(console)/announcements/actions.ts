'use server';

import { ApiError, api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_TITLE_MAX,
  JUSTIFICATION_MIN,
  REASON_MAX,
} from '@/lib/limits';
import { isUuid, isoInstant } from '@/lib/validate';
import type { Announcement, AnnouncementSeverity, ProfileView } from '@/lib/types';
import { SEVERITIES, announcementView, exactReceipt, sameAnnouncement, targetOf } from './receipt';

/**
 * Announcement writes: create, edit and withdraw.
 *
 * <h2>Times arrive as ISO instants, converted in the browser</h2>
 * A `datetime-local` input yields a wall-clock time with no zone. This action runs on the server, in the
 * server's zone, so converting here would shift every announcement by the operator's offset. The form
 * converts with the browser's own `Date` and sends the instant; this only re-checks that it is one.
 *
 * <h2>The server is the validator</h2>
 * The CRITICAL-cannot-be-dismissible rule, the one-year window and the targeting codes are all enforced by
 * `AnnouncementService`, and its field errors come back through `describeFailure` keyed by field, so the
 * form can show "The end has to be after the start." next to the end input rather than at the top.
 */

const PLATFORMS = ['android', 'ios', 'web', 'admin'] as const;

export interface AnnouncementInput {
  title: string;
  body: string;
  severity: AnnouncementSeverity;
  platforms: string[];
  countries: string[];
  locales: string[];
  /** ISO instant, or empty for "now" (create) / "unchanged" (edit). */
  startsAt: string;
  /** ISO instant, or empty for open-ended. */
  endsAt?: string; // undefined on edit retains the stored instant
  dismissible: boolean;
}

function check(input: AnnouncementInput): ActionResult | null {
  if (
    !input ||
    typeof input.title !== 'string' ||
    typeof input.body !== 'string' ||
    typeof input.startsAt !== 'string' ||
    (input.endsAt !== undefined && typeof input.endsAt !== 'string') ||
    typeof input.dismissible !== 'boolean' ||
    ![input.platforms, input.countries, input.locales].every(
      (values) => Array.isArray(values) && values.every((v) => typeof v === 'string'),
    )
  )
    return { error: 'The announcement draft is invalid.' };
  const fieldErrors: Record<string, string> = {};
  if (input.title.trim().length === 0 || input.title.trim().length > ANNOUNCEMENT_TITLE_MAX) {
    fieldErrors.title = `A title is 1 to ${ANNOUNCEMENT_TITLE_MAX} characters.`;
  }
  if (input.body.trim().length === 0 || input.body.trim().length > ANNOUNCEMENT_BODY_MAX) {
    fieldErrors.body = `The body is 1 to ${ANNOUNCEMENT_BODY_MAX} characters.`;
  }
  if (!SEVERITIES.includes(input.severity)) {
    fieldErrors.severity = 'Severity is INFO, WARNING or CRITICAL.';
  }
  if (input.platforms.some((platform) => !(PLATFORMS as readonly string[]).includes(platform))) {
    fieldErrors['target.platforms'] = 'Platforms are android, ios, web, admin.';
  }
  if (input.startsAt && isoInstant(input.startsAt) === null) {
    fieldErrors.startsAt = 'That is not a valid start time.';
  }
  if (input.endsAt && isoInstant(input.endsAt) === null) {
    fieldErrors.endsAt = 'That is not a valid end time.';
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { error: 'Fix the highlighted fields.', fieldErrors };
  }
  return null;
}

function bodyOf(input: AnnouncementInput) {
  return {
    title: input.title.trim(),
    body: input.body.trim(),
    severity: input.severity,
    target: {
      platforms: input.platforms,
      countries: input.countries.map((country) => country.trim().toUpperCase()).filter(Boolean),
      locales: input.locales.map((locale) => locale.trim()).filter(Boolean),
    },
    ...(input.startsAt ? { startsAt: isoInstant(input.startsAt) } : {}),
    ...(input.endsAt ? { endsAt: isoInstant(input.endsAt) } : {}),
    // Sent explicitly, including `false` for CRITICAL: the server refuses `true` with CRITICAL rather than
    // silently flipping it, and the form already forces it off.
    dismissible: input.severity === 'CRITICAL' ? false : input.dismissible,
  };
}

type CreateAnnouncementResult =
  | { kind: 'created'; announcementId: string; feedback: ActionResult }
  | { kind: 'not_created'; feedback: ActionResult }
  | { kind: 'unconfirmed' };

function definitelyRefusedCreation(error: unknown): error is ApiError {
  if (!(error instanceof ApiError)) {
    return false;
  }
  // Request validation and these exact authorization failures occur before the service inserts a row.
  // A status alone, an intermediary/error body without a known code, or a 5xx does not prove that.
  return (
    (error.status === 400 && error.code === 'VALIDATION_FAILED' && error.fieldErrors.length > 0) ||
    (error.status === 401 && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) ||
    (error.status === 403 && ['FORBIDDEN', 'MFA_REQUIRED'].includes(error.code))
  );
}

export async function createAnnouncement(
  input: AnnouncementInput,
): Promise<CreateAnnouncementResult> {
  const invalid = check(input);
  if (invalid) {
    return { kind: 'not_created', feedback: invalid };
  }
  let announcement: Announcement | null;
  const request = bodyOf(input);
  try {
    const me = await api<ProfileView>('/api/v1/users/me', READ);
    if (!isUuid(me?.userId))
      return {
        kind: 'not_created',
        feedback: {
          error: 'The current staff actor could not be confirmed. No announcement was sent.',
        },
      };
    announcement = announcementView(
      await api<unknown>(PATH, {
        method: 'POST',
        expectedStatus: 201,
        body: request,
      }),
    );
    if (
      !announcement ||
      !exactReceipt(
        announcement,
        {
          ...request,
          target: targetOf(input.platforms, input.countries, input.locales),
          startsAt: request.startsAt ?? undefined,
          endsAt: request.endsAt ?? undefined,
        },
        me.userId,
      )
    )
      return { kind: 'unconfirmed' };
  } catch (error) {
    return definitelyRefusedCreation(error)
      ? { kind: 'not_created', feedback: describeFailure(error, 'admin:announcement:write') }
      : { kind: 'unconfirmed' };
  }
  return {
    kind: 'created',
    announcementId: announcement.id,
    feedback: {
      success:
        announcement.status === 'SCHEDULED'
          ? `Scheduled “${announcement.title}”. It goes live at the start time.`
          : announcement.status === 'ACTIVE'
            ? `Published “${announcement.title}”. It is live now for everyone it targets.`
            : `Saved “${announcement.title}”. Its end time has passed.`,
    },
  };
}

/**
 * Edits an announcement.
 *
 * The PATCH is partial, but the form always sends every field it shows, because it shows all of them —
 * a field left out would read as "unchanged" on the server and as "cleared" to the operator. The end time
 * is the one exception with a distinct meaning: an empty end sends `clearEndsAt: true`, which is the only
 * way the route removes one.
 */
const PATH = '/api/v1/admin/announcements';
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
export type AnnouncementActionResult = ActionResult & { announcement?: Announcement; check?: true };
function unconfirmed(written: boolean): AnnouncementActionResult {
  return {
    check: true,
    error: written
      ? 'The announcement change could not be confirmed. Read the current announcement before another decision.'
      : 'The current announcement or actor could not be confirmed. No change was attempted. Read the current announcement.',
  };
}
function refusal(error: unknown, written: boolean): AnnouncementActionResult {
  return definitelyRefusedCreation(error)
    ? describeFailure(error, 'admin:announcement:write')
    : unconfirmed(written);
}
export async function readAnnouncement(displayed: Announcement): Promise<AnnouncementActionResult> {
  const target = announcementView(displayed);
  if (!target) return { error: 'The announcement is invalid.' };
  try {
    const announcement = announcementView(
      await api<unknown>(`${PATH}/${encodeURIComponent(target.id)}`, READ),
    );
    if (announcement?.id !== target.id) return unconfirmed(false);
    return { announcement };
  } catch (error) {
    return refusal(error, false);
  }
}
export async function updateAnnouncement(
  displayed: Announcement,
  input: AnnouncementInput,
): Promise<AnnouncementActionResult> {
  const target = announcementView(displayed);
  if (!target || target.status === 'WITHDRAWN')
    return { error: 'That is not an editable announcement.' };
  const invalid = check(input);
  if (invalid) return invalid;
  const path = `${PATH}/${encodeURIComponent(target.id)}`;
  let actor: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', READ);
    if (!isUuid(me?.userId)) return unconfirmed(false);
    actor = me.userId;
    const fresh = announcementView(await api<unknown>(path, READ));
    if (!fresh || !sameAnnouncement(fresh, target) || fresh.status === 'WITHDRAWN')
      return unconfirmed(false);
  } catch (error) {
    return refusal(error, false);
  }
  const body = bodyOf(input);
  try {
    const announcement = announcementView(
      await api<unknown>(path, {
        method: 'PATCH',
        expectedStatus: 200,
        body: { ...body, ...(input.endsAt === '' ? { clearEndsAt: true } : {}) },
      }),
    );
    if (
      !announcement ||
      !exactReceipt(
        announcement,
        {
          ...body,
          target: targetOf(input.platforms, input.countries, input.locales),
          startsAt: body.startsAt ?? undefined,
          endsAt: input.endsAt === undefined ? target.endsAt : (body.endsAt ?? undefined),
        },
        actor,
        target,
      ) ||
      (input.endsAt === undefined && announcement.endsAt !== target.endsAt)
    )
      return unconfirmed(true);
    // The PATCH receipt proves the write, not that the current detail read agrees with it.
    // Re-read through the native route before presenting the viewer preview to the operator.
    try {
      const current = announcementView(await api<unknown>(path, READ));
      if (!current || !sameAnnouncement(current, announcement) || current.status === 'WITHDRAWN')
        return unconfirmed(true);
      return {
        announcement: current,
        success: 'Saved. Viewers see the change on their next fetch.',
      };
    } catch {
      return unconfirmed(true);
    }
  } catch (error) {
    return refusal(error, true);
  }
}

export async function withdrawAnnouncement(
  displayed: Announcement,
  reason: string,
): Promise<AnnouncementActionResult> {
  const target = announcementView(displayed);
  if (!target || target.status === 'WITHDRAWN')
    return { error: 'That is not a withdrawable announcement.' };
  if (typeof reason !== 'string') return { error: 'Write a valid justification.' };
  const trimmed = reason.trim();
  if (trimmed.length < JUSTIFICATION_MIN || trimmed.length > REASON_MAX)
    return {
      error: `Write ${JUSTIFICATION_MIN} to ${REASON_MAX} characters saying why. It is recorded on the audit row.`,
    };
  const path = `${PATH}/${encodeURIComponent(target.id)}`;
  try {
    const current = announcementView(await api<unknown>(path, READ));
    // Withdrawal explicitly names the notice; edits since render require review before another decision.
    if (!current || !sameAnnouncement(current, target) || current.status === 'WITHDRAWN')
      return unconfirmed(false);
  } catch (error) {
    return refusal(error, false);
  }
  try {
    await api<void>(path, { method: 'DELETE', expectedStatus: 204, justification: trimmed });
  } catch (error) {
    return refusal(error, true);
  }
  try {
    const receipt = announcementView(await api<unknown>(path, READ));
    if (receipt?.id !== target.id || receipt.status !== 'WITHDRAWN' || !receipt.withdrawnAt)
      return unconfirmed(true);
    return {
      announcement: receipt,
      success: 'Withdrawn. It stops showing on every client’s next fetch.',
    };
  } catch {
    return unconfirmed(true);
  }
}
