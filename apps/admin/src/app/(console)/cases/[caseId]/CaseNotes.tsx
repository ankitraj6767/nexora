'use client';

import { useState } from 'react';
import type { CaseNotesRead } from '@/lib/case-notes';
import { shortId, timestamp } from '@/lib/format';
import { Empty, ReadFailure } from '../../Panel';
import { NoteForm } from './NoteForm';

export function CaseNotes({
  caseId,
  initialNotes,
  lock,
  notesCursor,
}: {
  caseId: string;
  initialNotes: CaseNotesRead;
  lock?: string;
  notesCursor?: string;
}) {
  const [updated, setUpdated] = useState<{ basis: CaseNotesRead; page: CaseNotesRead } | null>(
    null,
  );
  // A newer page read (including a refusal) supersedes any earlier action-local page.
  if (updated && updated.basis !== initialNotes) {
    setUpdated(null);
  }
  const notes = updated?.basis === initialNotes ? updated.page : initialNotes;
  return (
    <>
      {notes.status !== 'ok' ? (
        <ReadFailure result={notes} permission="moderation:case:read" />
      ) : notes.data.items.length === 0 && !notesCursor && !notes.data.nextCursor ? (
        <Empty hint="Staff-raised cases start with the note that raised them.">No notes yet.</Empty>
      ) : (
        <>
          <ol className="divide-y divide-border" aria-label="Case notes, oldest first">
            {notes.data.items.map((note) => (
              <li key={note.noteId} className="px-16 py-12 text-sm">
                <div className="flex flex-wrap items-center gap-8 text-xs text-text-muted">
                  <span className="font-medium text-text">
                    {note.byYou ? (
                      'You'
                    ) : note.authorHandle ? (
                      `@${note.authorHandle}`
                    ) : (
                      <span title={note.authorId}>{shortId(note.authorId)}</span>
                    )}
                  </span>
                  {note.kind === 'ESCALATION' ? (
                    <span className="nx-pill-warning">
                      Escalation
                      {note.fromQueue && note.toQueue
                        ? note.fromQueue === note.toQueue
                          ? ` · stayed in ${note.toQueue}`
                          : ` · ${note.fromQueue} → ${note.toQueue}`
                        : ''}
                    </span>
                  ) : (
                    <span className="nx-pill-neutral">Note</span>
                  )}
                  <time className="ml-auto" dateTime={note.createdAt}>
                    {timestamp(note.createdAt)}
                  </time>
                </div>
                <p className="mt-4 whitespace-pre-wrap break-words text-text">{note.body}</p>
              </li>
            ))}
          </ol>
          <NotesPager
            caseId={caseId}
            lock={lock}
            cursor={notesCursor}
            next={notes.data.nextCursor}
          />
        </>
      )}
      {notes.status !== 'ok' && notes.status !== 'forbidden' && notesCursor ? (
        <NotesPager caseId={caseId} lock={lock} cursor={notesCursor} next={null} />
      ) : null}
      <NoteForm
        caseId={caseId}
        pageRequest={notes.status === 'ok' ? { cursor: notesCursor } : undefined}
        onRead={(page) => setUpdated({ basis: initialNotes, page })}
      />
    </>
  );
}

/** Notes are audited reads: ordinary document links do not prefetch the next page. */
function NotesPager({
  caseId,
  lock,
  cursor,
  next,
}: {
  caseId: string;
  lock?: string;
  cursor?: string;
  next: string | null;
}) {
  if (!cursor && !next) return null;
  const href = (selected?: string) => {
    const query = new URLSearchParams();
    if (lock) query.set('lock', lock);
    if (selected) query.set('notesCursor', selected);
    return '/cases/' + encodeURIComponent(caseId) + (query.size ? '?' + query.toString() : '');
  };
  return (
    <nav
      aria-label="Notes pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {cursor ? (
        <a href={href()} className="nx-btn-ghost">
          Back to the first page
        </a>
      ) : null}
      {next ? (
        <a href={href(next)} className="nx-btn-secondary ml-auto">
          Next page
        </a>
      ) : null}
    </nav>
  );
}
