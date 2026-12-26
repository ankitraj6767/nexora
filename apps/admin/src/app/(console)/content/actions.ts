'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { CASE_NOTE_MAX, CASE_NOTE_MIN, JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import {
  CASE_TARGET_TYPES,
  LOOKUP_TARGET_TYPES,
  type ContentSnapshot,
  type LookupTargetType,
  type StaffCaseOpened,
} from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { exactSnapshot, exactOpened, statusForOpenedBody } from './receipt';

/**
 * The content lookup's two calls: the audited snapshot read and a staff-raised case.
 *
 * Plain async functions, like the account screen's, because both sit behind a written reason and one
 * behind a confirmation. Every argument is re-checked here: a Server Action is a public endpoint.
 */

function isLookupType(value: string): value is LookupTargetType {
  return (LOOKUP_TARGET_TYPES as readonly string[]).includes(value);
}

/**
 * The permission a snapshot read needs for this type. The route's own is `posts:post:read:case`; a page, a
 * community and an account each add their staff read on top (`StaffTargetResolver.requireTypePermission`).
 */
function readPermissionFor(type: LookupTargetType): string {
  switch (type) {
    case 'MEDIA':
      return 'posts:post:read:case and media:asset:read:case';
    case 'PAGE':
      return 'posts:post:read:case and pages:page:read';
    case 'COMMUNITY':
      return 'posts:post:read:case and communities:community:read';
    case 'PROFILE':
      return 'posts:post:read:case and admin:user:read';
    default:
      return 'posts:post:read:case';
  }
}

/**
 * Reads a content snapshot with `X-Nexora-Justification`.
 *
 * The justification travels as a request header, so it is folded to one line (a header cannot carry a line
 * break) and refused if it holds characters outside printable ASCII, which `fetch` would reject before the
 * request left — surfacing as "could not reach the API" for a request that was never sent.
 */
export async function readContent(
  targetType: string,
  targetId: string,
  justification: string,
): Promise<ActionResult & { snapshot?: ContentSnapshot }> {
  if (!isLookupType(targetType)) {
    return { error: 'Choose a target type the lookup supports.' };
  }
  if (!isUuid(targetId)) {
    return { error: 'That is not a valid id. Target ids are UUIDs.' };
  }
  const folded = justification.replace(/\s+/g, ' ').trim();
  if (folded.length < JUSTIFICATION_MIN) {
    return {
      error: `Write at least ${JUSTIFICATION_MIN} characters explaining why. This is recorded against your account.`,
    };
  }
  if (folded.length > REASON_MAX) {
    return { error: `The justification can be at most ${REASON_MAX} characters.` };
  }
  if (!/^[\x20-\x7E]+$/.test(folded)) {
    return {
      error:
        'Use plain ASCII characters in the justification. It is sent as a request header, which cannot carry other characters.',
    };
  }
  try {
    const snapshot = await api<ContentSnapshot>(
      `/api/v1/moderation/content/${encodeURIComponent(targetType)}/${encodeURIComponent(targetId)}`,
      { justification: folded, expectedStatus: 200 },
    );
    if (!exactSnapshot(snapshot, targetType, targetId)) {
      return {
        error:
          'We could not confirm the exact content snapshot. Nothing has been displayed; the read may have been audited.',
      };
    }
    return { snapshot, success: 'Read and recorded in the audit trail with your reason.' };
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      (error.status >= 200 && error.status < 300) ||
      error.status === 408 ||
      error.status >= 500
    ) {
      return {
        error:
          'We could not confirm the content read. Nothing has been displayed; the read may have been audited.',
      };
    }
    return describeFailure(error, readPermissionFor(targetType));
  }
}

/** A report reason's shape. The server holds the closed set and refuses anything else with a `400`. */
const REASON_PATTERN = /^[A-Z][A-Z_]{0,47}$/;

/**
 * Opens a staff-raised case on a target, or joins the one already open there.
 *
 * `201` with `created: true` for a new case and `200` with `created: false` for an existing one; the body
 * and native status must agree. `severity` may only raise the reason's policy severity.
 */
export async function openCase(
  targetType: string,
  targetId: string,
  reason: string,
  note: string,
  severity: number | null,
): Promise<ActionResult & { opened?: StaffCaseOpened }> {
  if (!(CASE_TARGET_TYPES as readonly string[]).includes(targetType)) {
    return {
      error:
        'Choose a target type a case can be opened on. Open a case on the post a video or an image belongs to.',
    };
  }
  if (!isUuid(targetId)) {
    return { error: 'That is not a valid id. Target ids are UUIDs.' };
  }
  if (!REASON_PATTERN.test(reason)) {
    return { error: 'Choose a reason from the list.' };
  }
  const trimmed = note.trim();
  if (trimmed.length < CASE_NOTE_MIN || trimmed.length > CASE_NOTE_MAX) {
    return {
      error: `The note must be between ${CASE_NOTE_MIN} and ${CASE_NOTE_MAX} characters.`,
    };
  }
  if (severity !== null && (!Number.isInteger(severity) || severity < 1 || severity > 5)) {
    return { error: 'Severity is 1 to 5, or leave it at the reason’s policy default.' };
  }
  let opened: StaffCaseOpened;
  try {
    opened = await api<StaffCaseOpened>('/api/v1/moderation/cases', {
      method: 'POST',
      expectedStatuses: [200, 201],
      expectedStatusForBody: statusForOpenedBody,
      body: {
        targetType,
        targetId,
        reason,
        note: trimmed,
        ...(severity !== null ? { severity } : {}),
      },
    });
    if (!exactOpened(opened, targetType, targetId, reason, severity)) return unconfirmedOpen();
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      (error.status >= 200 && error.status < 300) ||
      error.status === 408 ||
      error.status === 409 ||
      error.status >= 500
    )
      return unconfirmedOpen();
    return describeFailure(error, 'moderation:case:create');
  }
  return {
    opened,
    success: opened.created
      ? 'Case opened and queued for review.'
      : 'A case was already open on this target. Your note was added to it; no new case was created.',
  };
}

function unconfirmedOpen(): ActionResult {
  return {
    actionUnconfirmed: true,
    error:
      'We could not confirm this case or note was recorded. Review cases about this target and their notes before submitting again.',
  };
}
