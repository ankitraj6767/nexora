'use server';

import { revalidatePath } from 'next/cache';
import { ApiError, api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_TITLE_MAX,
  JUSTIFICATION_MIN,
  REASON_MAX,
} from '@/lib/limits';
import { isUuid, isoInstant } from '@/lib/validate';
import type { Announcement, AnnouncementSeverity } from '@/lib/types';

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

const SEVERITIES: readonly AnnouncementSeverity[] = ['INFO', 'WARNING', 'CRITICAL'];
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
  endsAt: string;
  dismissible: boolean;
}

function check(input: AnnouncementInput): ActionResult | null {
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
  let announcement: Announcement;
  try {
    announcement = await api<Announcement>('/api/v1/admin/announcements', {
      method: 'POST',
      body: bodyOf(input),
    });
  } catch (error) {
    return definitelyRefusedCreation(error)
      ? { kind: 'not_created', feedback: describeFailure(error, 'admin:announcement:write') }
      : { kind: 'unconfirmed' };
  }
  if (
    !isUuid(announcement?.id) ||
    typeof announcement.title !== 'string' ||
    !announcement.title.trim() ||
    !['SCHEDULED', 'ACTIVE', 'ENDED'].includes(announcement.status)
  ) {
    return { kind: 'unconfirmed' };
  }
  revalidatePath('/announcements');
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
export async function updateAnnouncement(
  announcementId: string,
  input: AnnouncementInput,
): Promise<ActionResult & { announcement?: Announcement }> {
  if (!isUuid(announcementId)) {
    return { error: 'That is not a valid id.' };
  }
  const invalid = check(input);
  if (invalid) {
    return invalid;
  }
  let announcement: Announcement;
  try {
    announcement = await api<Announcement>(
      `/api/v1/admin/announcements/${encodeURIComponent(announcementId)}`,
      {
        method: 'PATCH',
        body: { ...bodyOf(input), ...(input.endsAt ? {} : { clearEndsAt: true }) },
      },
    );
  } catch (error) {
    return describeFailure(error, 'admin:announcement:write');
  }
  revalidatePath('/announcements');
  revalidatePath(`/announcements/${announcementId}`);
  return { announcement, success: 'Saved. Viewers see the change on their next fetch.' };
}

/** Withdraws (soft-deletes). Idempotent on the server; requires `X-Nexora-Justification`. */
export async function withdrawAnnouncement(
  announcementId: string,
  reason: string,
): Promise<ActionResult> {
  if (!isUuid(announcementId)) {
    return { error: 'That is not a valid id.' };
  }
  const trimmed = reason.trim();
  if (trimmed.length < JUSTIFICATION_MIN || trimmed.length > REASON_MAX) {
    return {
      error: `Write ${JUSTIFICATION_MIN} to ${REASON_MAX} characters saying why. It is recorded on the audit row.`,
    };
  }
  try {
    await api<void>(`/api/v1/admin/announcements/${encodeURIComponent(announcementId)}`, {
      method: 'DELETE',
      justification: trimmed,
    });
  } catch (error) {
    return describeFailure(error, 'admin:announcement:write');
  }
  revalidatePath('/announcements');
  revalidatePath(`/announcements/${announcementId}`);
  return { success: 'Withdrawn. It stops showing on every client’s next fetch.' };
}
