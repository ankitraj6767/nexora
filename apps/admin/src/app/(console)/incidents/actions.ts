'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { INCIDENT_SUMMARY_MAX, INCIDENT_TITLE_MAX } from '@/lib/limits';
import { isUuid, isoInstant } from '@/lib/validate';
import type { Incident, IncidentSeverity, IncidentStatus, ProfileView } from '@/lib/types';
import {
  SEVERITIES,
  STATUSES,
  RUNBOOK,
  incidentView,
  sameIncident,
  exactOpened,
  exactEdited,
} from './receipt';

/**
 * Incident writes: open and update. There is no delete — an incident opened in error is resolved with a
 * summary saying so, because the log is what an incident review reads.
 *
 * Both need `admin:incident:write` and are audited server-side with the state before and after. Times arrive as
 * ISO instants converted in the browser, for the reason `announcements/actions.ts` gives.
 */

export interface IncidentInput {
  title: string;
  severity: IncidentSeverity;
  /** Edit only. */
  status?: IncidentStatus;
  /** ISO instant, or empty for "now" (open) / "unchanged" (edit). */
  startedAt: string;
  summary: string;
  /** `RB-NN`, or empty for none. */
  runbookId: string;
}

function check(input: IncidentInput): ActionResult | null {
  if (
    !input ||
    typeof input.title !== 'string' ||
    typeof input.startedAt !== 'string' ||
    typeof input.summary !== 'string' ||
    typeof input.runbookId !== 'string'
  )
    return { error: 'The incident draft is invalid.' };
  const fieldErrors: Record<string, string> = {};
  const title = input.title.trim();
  if (title.length === 0 || title.length > INCIDENT_TITLE_MAX) {
    fieldErrors.title = `A title is 1 to ${INCIDENT_TITLE_MAX} characters.`;
  }
  if (!SEVERITIES.includes(input.severity)) {
    fieldErrors.severity = 'Severity is SEV1, SEV2, SEV3 or SEV4.';
  }
  if (input.status !== undefined && !STATUSES.includes(input.status)) {
    fieldErrors.status = 'Status is open, mitigated or resolved.';
  }
  if (input.startedAt && isoInstant(input.startedAt) === null) {
    fieldErrors.startedAt = 'That is not a valid start time.';
  }
  if (input.summary.trim().length > INCIDENT_SUMMARY_MAX) {
    fieldErrors.summary = `The summary is at most ${INCIDENT_SUMMARY_MAX} characters.`;
  }
  const runbook = input.runbookId.trim().toUpperCase();
  if (runbook && !RUNBOOK.test(runbook)) {
    fieldErrors.runbookId = 'A runbook id looks like RB-07.';
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { error: 'Fix the highlighted fields.', fieldErrors };
  }
  return null;
}

const PATH = '/api/v1/admin/incidents';
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
type IncidentResult = ActionResult & { incident?: Incident; check?: true };
function unconfirmed(written: boolean): IncidentResult {
  return {
    check: true,
    error: written
      ? 'The incident change could not be confirmed. Read the current incident before another decision.'
      : 'The current incident or staff actor could not be confirmed. No change was attempted. Read the incident first.',
  };
}
function refusal(error: unknown, written: boolean): IncidentResult {
  if (
    error instanceof ApiError &&
    ((error.status === 400 && error.code === 'VALIDATION_FAILED' && error.fieldErrors.length > 0) ||
      (error.status === 401 && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) ||
      (error.status === 403 && ['FORBIDDEN', 'MFA_REQUIRED'].includes(error.code)))
  )
    return describeFailure(error, 'admin:incident:write');
  return unconfirmed(written);
}
function expectedOf(input: IncidentInput, status: IncidentStatus) {
  return {
    title: input.title.trim(),
    severity: input.severity,
    status,
    startedAt: isoInstant(input.startedAt) ?? undefined,
    summary: input.summary.trim() || null,
    runbookId: input.runbookId.trim().toUpperCase() || null,
  };
}
export async function openIncident(input: IncidentInput): Promise<IncidentResult> {
  const invalid = check(input);
  if (invalid) return invalid;
  const expected = expectedOf(input, 'OPEN');
  let actor: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', READ);
    if (!isUuid(me?.userId))
      return { error: 'The current staff actor could not be confirmed. No incident was opened.' };
    actor = me.userId;
  } catch (error) {
    return refusal(error, false);
  }
  try {
    const incident = incidentView(
      await api<unknown>(PATH, {
        method: 'POST',
        expectedStatus: 201,
        body: {
          title: expected.title,
          severity: expected.severity,
          ...(expected.startedAt ? { startedAt: expected.startedAt } : {}),
          ...(expected.summary ? { summary: expected.summary } : {}),
          ...(expected.runbookId ? { runbookId: expected.runbookId } : {}),
        },
      }),
    );
    if (!incident || !exactOpened(incident, expected, actor)) return unconfirmed(true);
    return { incident, success: `Opened ${incident.severity} “${incident.title}”.` };
  } catch (error) {
    return refusal(error, true);
  }
}
export async function reloadIncident(displayed: Incident): Promise<IncidentResult> {
  const target = incidentView(displayed);
  if (!target) return { error: 'That is not a valid incident.' };
  try {
    const incident = incidentView(
      await api<unknown>(`${PATH}/${encodeURIComponent(target.id)}`, READ),
    );
    if (incident?.id !== target.id) return unconfirmed(false);
    return { incident };
  } catch (error) {
    return refusal(error, false);
  }
}
export async function updateIncident(
  displayed: Incident,
  input: IncidentInput,
): Promise<IncidentResult> {
  const target = incidentView(displayed);
  if (!target) return { error: 'That is not a valid incident.' };
  const invalid = check(input);
  if (invalid) return invalid;
  const expected = expectedOf(input, input.status ?? target.status);
  const path = `${PATH}/${encodeURIComponent(target.id)}`;
  let actor: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', READ);
    if (!isUuid(me?.userId)) return unconfirmed(false);
    actor = me.userId;
    const fresh = incidentView(await api<unknown>(path, READ));
    if (!fresh || !sameIncident(fresh, target)) return unconfirmed(false);
  } catch (error) {
    return refusal(error, false);
  }
  try {
    const incident = incidentView(
      await api<unknown>(path, {
        method: 'PATCH',
        expectedStatus: 200,
        body: {
          title: expected.title,
          severity: expected.severity,
          status: expected.status,
          ...(expected.startedAt ? { startedAt: expected.startedAt } : {}),
          summary: expected.summary ?? '',
          ...(expected.runbookId ? { runbookId: expected.runbookId } : { clearRunbook: true }),
        },
      }),
    );
    if (!incident || !exactEdited(incident, target, expected, actor)) return unconfirmed(true);
    return { incident, success: `Saved. “${incident.title}” is ${incident.status.toLowerCase()}.` };
  } catch (error) {
    return refusal(error, true);
  }
}
