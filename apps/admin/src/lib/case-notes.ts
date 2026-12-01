import { queryOf, read, type Read } from './read';
import type { CaseNote, Page } from './types';

export type CaseNotesRead = Read<Page<CaseNote>>;

/** Same permissioned, audited oldest-first read for the case page and the confirmed append action. */
export function readCaseNotes(caseId: string, cursor?: string): Promise<CaseNotesRead> {
  return read<Page<CaseNote>>(
    `/api/v1/moderation/cases/${encodeURIComponent(caseId)}/notes${queryOf({
      cursor,
      limit: '50',
    })}`,
  );
}
