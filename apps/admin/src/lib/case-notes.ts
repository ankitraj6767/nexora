import { api, ApiError, redirectUnauthenticated } from './api';
import { queryOf, type Read } from './read';
import type { CaseNote, Page } from './types';
import { isUuid } from './validate';

export type CaseNotesRead = Read<Page<CaseNote>>;
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const cursorValue = (raw: unknown): raw is string =>
  typeof raw === 'string' &&
  raw.length > 0 &&
  raw.length <= 2048 &&
  ![...raw].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const queue = (raw: unknown): raw is string =>
  typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,47}$/.test(raw);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
export function checkedCaseNotes(raw: unknown, cursor?: string): Page<CaseNote> | null {
  const page = object(raw);
  if (
    (cursor !== undefined && !cursorValue(cursor)) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > 50 ||
    page.totalCount !== null ||
    (page.nextCursor !== null && (!cursorValue(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const items: CaseNote[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  for (const value of page.items as unknown[]) {
    const n = object(value),
      at = instant(n?.createdAt);
    if (
      !n ||
      !uuid(n.noteId) ||
      seen.has(n.noteId.toLowerCase()) ||
      !uuid(n.authorId) ||
      typeof n.byYou !== 'boolean' ||
      (n.authorHandle != null &&
        (typeof n.authorHandle !== 'string' || !/^[a-z0-9_.]{1,32}$/.test(n.authorHandle))) ||
      (n.kind !== 'COMMENT' && n.kind !== 'ESCALATION') ||
      typeof n.body !== 'string' ||
      n.body.trim() === '' ||
      n.body.length > 1000 ||
      (n.kind === 'COMMENT'
        ? n.fromQueue != null || n.toQueue != null
        : !queue(n.fromQueue) || !queue(n.toQueue)) ||
      !at ||
      typeof n.createdAt !== 'string'
    )
      return null;
    const key = at + n.noteId.toLowerCase();
    if (prior !== null && key <= prior) return null;
    prior = key;
    seen.add(n.noteId.toLowerCase());
    items.push({
      noteId: n.noteId,
      authorId: n.authorId,
      byYou: n.byYou,
      kind: n.kind,
      body: n.body,
      createdAt: n.createdAt,
      ...(typeof n.authorHandle === 'string' ? { authorHandle: n.authorHandle } : {}),
      ...(queue(n.fromQueue) ? { fromQueue: n.fromQueue } : {}),
      ...(queue(n.toQueue) ? { toQueue: n.toQueue } : {}),
    });
  }
  return { items, nextCursor: page.nextCursor, totalCount: null };
}

/** Same permissioned, audited oldest-first read for the case page and confirmed append action. */
export async function readCaseNotes(caseId: string, cursor?: string): Promise<CaseNotesRead> {
  if (!uuid(caseId) || (cursor !== undefined && !cursorValue(cursor)))
    return { status: 'error', message: 'The selected case or notes cursor is invalid.' };
  try {
    const data = checkedCaseNotes(
      await api<unknown>(
        `/api/v1/moderation/cases/${encodeURIComponent(caseId)}/notes${queryOf({ cursor, limit: '50' })}`,
        { expectedStatus: 200, cache: 'no-store' },
      ),
      cursor,
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed notes page. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The notes page is unavailable. Try again.' };
  }
}
