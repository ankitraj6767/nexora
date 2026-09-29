'use server';

import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { INCIDENT_SUMMARY_MAX, INCIDENT_TITLE_MAX } from '@/lib/limits';
import { isUuid, isoInstant } from '@/lib/validate';
import type { Incident, IncidentSeverity, IncidentStatus } from '@/lib/types';

/**
 * Incident writes: open and update. There is no delete — an incident opened in error is resolved with a
 * summary saying so, because the log is what an incident review reads.
 *
 * Both need `admin:incident:write` and are audited server-side with the state before and after. Times arrive as
 * ISO instants converted in the browser, for the reason `announcements/actions.ts` gives.
 */

const SEVERITIES: readonly IncidentSeverity[] = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
const STATUSES: readonly IncidentStatus[] = ['OPEN', 'MITIGATED', 'RESOLVED'];
const RUNBOOK = /^RB-\d{2,3}$/;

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

export async function openIncident(
  input: IncidentInput,
): Promise<ActionResult & { incident?: Incident }> {
  const invalid = check(input);
  if (invalid) {
    return invalid;
  }
  const runbook = input.runbookId.trim().toUpperCase();
  let incident: Incident;
  try {
    incident = await api<Incident>('/api/v1/admin/incidents', {
      method: 'POST',
      body: {
        title: input.title.trim(),
        severity: input.severity,
        ...(input.startedAt ? { startedAt: isoInstant(input.startedAt) } : {}),
        ...(input.summary.trim() ? { summary: input.summary.trim() } : {}),
        ...(runbook ? { runbookId: runbook } : {}),
      },
    });
  } catch (error) {
    return describeFailure(error, 'admin:incident:write');
  }
  revalidatePath('/incidents');
  revalidatePath('/');
  return { incident, success: `Opened ${incident.severity} “${incident.title}”.` };
}

/**
 * Saves every field the form shows. An empty runbook sends `clearRunbook: true` and an empty summary clears it,
 * so what the operator sees is what is stored.
 */
export async function updateIncident(
  incidentId: string,
  input: IncidentInput,
): Promise<ActionResult & { incident?: Incident }> {
  if (!isUuid(incidentId)) {
    return { error: 'That is not a valid id.' };
  }
  const invalid = check(input);
  if (invalid) {
    return invalid;
  }
  const runbook = input.runbookId.trim().toUpperCase();
  let incident: Incident;
  try {
    incident = await api<Incident>(`/api/v1/admin/incidents/${encodeURIComponent(incidentId)}`, {
      method: 'PATCH',
      body: {
        title: input.title.trim(),
        severity: input.severity,
        ...(input.status ? { status: input.status } : {}),
        ...(input.startedAt ? { startedAt: isoInstant(input.startedAt) } : {}),
        summary: input.summary.trim(),
        ...(runbook ? { runbookId: runbook } : { clearRunbook: true }),
      },
    });
  } catch (error) {
    return describeFailure(error, 'admin:incident:write');
  }
  revalidatePath('/incidents');
  revalidatePath(`/incidents/${incidentId}`);
  revalidatePath('/');
  return { incident, success: `Saved. “${incident.title}” is ${incident.status.toLowerCase()}.` };
}
