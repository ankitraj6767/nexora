'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ArchiveControls } from './ArchiveControls';
import type { ArchiveRow } from './archive-receipt';
export function ArchivedPostRow({
  post,
  dateLabel,
}: {
  post: Pick<ArchiveRow, 'body' | 'archivedAt' | 'restoreTarget'>;
  dateLabel: string;
}) {
  const [restored, setRestored] = useState(false);
  if (restored)
    return (
      <li className="nx-card p-16 space-y-8">
        <p role="status" className="text-sm text-success">
          Post is restored.
        </p>
        <Link href="/content" prefetch={false} className="nx-btn-secondary">
          Back to content
        </Link>
      </li>
    );
  return (
    <li className="nx-card p-16">
      <p className="mb-8 text-xs text-text-subtle">
        Archived <time dateTime={post.archivedAt}>{dateLabel}</time> UTC
      </p>
      <p className="whitespace-pre-wrap break-words text-base text-text">
        {post.body || <span className="text-text-subtle">No caption</span>}
      </p>
      {post.restoreTarget ? (
        <ArchiveControls
          target={post.restoreTarget}
          verb="restore"
          onChanged={() => setRestored(true)}
        />
      ) : null}
    </li>
  );
}
