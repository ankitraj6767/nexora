import type { CaseMessage, CaseMessages } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export interface MessageContextScope {
  /** Known only for a message-target case; conversation reports resolve their anchor on the server. */
  anchorMessageId?: string;
  subjectId?: string;
}

const MESSAGE_KINDS = [
  'TEXT',
  'IMAGE',
  'VIDEO',
  'AUDIO',
  'DOCUMENT',
  'GIF',
  'STICKER',
  'SYSTEM',
  'STORY_REPLY',
];
const HOUR_NS = 3_600_000_000_000n;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Java Instant is UTC with up to nine fractional digits. Millisecond-only comparisons could
 * otherwise admit a message just after a report when both timestamps fall in the same millisecond. */
function instant(value: unknown): { value: string; ns: bigint } | null {
  if (typeof value !== 'string') return null;
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  const base = parts?.[1];
  if (!base) return null;
  const millis = Date.parse(`${base}Z`);
  if (!Number.isFinite(millis) || new Date(millis).toISOString().slice(0, 19) !== base) return null;
  return { value, ns: BigInt(millis) * 1_000_000n + BigInt((parts?.[2] ?? '').padEnd(9, '0')) };
}

/** Reject an inconsistent private context rather than forwarding a broad or unrelated response.
 * The backend continues to own authorization and access scope; this is defensive receipt checking. */
export function checkedMessageContext(
  value: unknown,
  caseId: string,
  scope: MessageContextScope = {},
): CaseMessages | null {
  const body = record(value);
  if (
    !body ||
    !uuid(body.caseId) ||
    !uuid(caseId) ||
    !sameId(body.caseId, caseId) ||
    typeof body.group !== 'boolean' ||
    typeof body.before !== 'number' ||
    typeof body.after !== 'number' ||
    !Number.isInteger(body.before) ||
    !Number.isInteger(body.after) ||
    body.before < 0 ||
    body.before > 5 ||
    body.after < 0 ||
    body.after > 5 ||
    !Array.isArray(body.messages)
  )
    return null;
  const rows: unknown[] = body.messages;
  const from = instant(body.windowFrom);
  const to = instant(body.windowTo);
  const reportedAt = instant(body.reportedAt);
  const readAt = instant(body.readAt);
  if (
    !from ||
    !to ||
    !reportedAt ||
    !readAt ||
    from.ns > to.ns ||
    to.ns > reportedAt.ns ||
    rows.length < 1 ||
    rows.length > body.before + body.after + 1
  )
    return null;

  const messages: CaseMessage[] = [];
  const ids = new Set<string>();
  const otherLabels = new Set<string>();
  let subjectId: string | undefined = scope.subjectId;
  let anchorIndex = -1;
  let anchorNs: bigint | undefined;
  let previousNs: bigint | undefined;

  for (const value of rows) {
    const row = record(value);
    if (
      !row ||
      !uuid(row.messageId) ||
      ids.has(row.messageId.toLowerCase()) ||
      typeof row.bySubject !== 'boolean' ||
      typeof row.sender !== 'string' ||
      typeof row.kind !== 'string' ||
      !MESSAGE_KINDS.includes(row.kind) ||
      typeof row.reported !== 'boolean' ||
      typeof row.unsent !== 'boolean' ||
      (row.body != null && typeof row.body !== 'string') ||
      (row.unsent && row.body != null)
    )
      return null;
    const sentAt = instant(row.sentAt);
    const editedAt = row.editedAt == null ? null : instant(row.editedAt);
    if (
      !sentAt ||
      (row.editedAt != null && !editedAt) ||
      sentAt.ns < from.ns ||
      sentAt.ns > to.ns ||
      sentAt.ns > reportedAt.ns ||
      (previousNs !== undefined && sentAt.ns < previousNs)
    )
      return null;
    previousNs = sentAt.ns;
    if (row.bySubject) {
      if (
        row.sender !== 'SUBJECT' ||
        !uuid(row.senderId) ||
        (subjectId !== undefined && !sameId(row.senderId, subjectId))
      )
        return null;
      subjectId = row.senderId;
    } else {
      if (row.senderId != null || !/^OTHER_[1-9]\d*$/.test(row.sender)) return null;
      if (!otherLabels.has(row.sender)) {
        if (row.sender !== `OTHER_${otherLabels.size + 1}`) return null;
        otherLabels.add(row.sender);
      }
    }

    if (row.reported) {
      if (
        anchorIndex >= 0 ||
        (scope.anchorMessageId !== undefined && !sameId(row.messageId, scope.anchorMessageId))
      )
        return null;
      anchorIndex = messages.length;
      anchorNs = sentAt.ns;
    }
    ids.add(row.messageId.toLowerCase());
    // Deliberately no sender identifiers, conversation identifiers or extra response fields.
    messages.push({
      messageId: row.messageId,
      sender: row.sender,
      bySubject: row.bySubject,
      kind: row.kind,
      ...(typeof row.body === 'string' ? { body: row.body } : {}),
      reported: row.reported,
      unsent: row.unsent,
      sentAt: sentAt.value,
      ...(editedAt ? { editedAt: editedAt.value } : {}),
    });
  }

  if (
    anchorIndex < 0 ||
    anchorNs === undefined ||
    anchorIndex > body.before ||
    messages.length - anchorIndex - 1 > body.after ||
    from.ns !== anchorNs - 24n * HOUR_NS ||
    to.ns !== (anchorNs + HOUR_NS < reportedAt.ns ? anchorNs + HOUR_NS : reportedAt.ns)
  )
    return null;
  return {
    caseId: body.caseId,
    group: body.group,
    before: body.before,
    after: body.after,
    windowFrom: from.value,
    windowTo: to.value,
    reportedAt: reportedAt.value,
    messages,
    readAt: readAt.value,
  };
}
