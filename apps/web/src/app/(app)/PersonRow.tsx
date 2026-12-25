'use client';

import Link from 'next/link';
import type { ProfileSummary } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { useT } from '@/i18n/client';
import { Avatar } from './Avatar';

/**
 * One person in a list: followers, following, friends, requests, blocks.
 *
 * <h2>The unavailable branch is the interesting one</h2>
 * Every list on the graph is a list of *ids*, and `GET /users/summaries` omits any id the viewer may not
 * see. So a row can legitimately have no person behind it — the account is blocked in one direction,
 * has gone private, or is gone entirely — and the three cases are indistinguishable on purpose.
 *
 * Rendering that as a skeleton forever, or dropping the row silently, would both be worse than saying
 * so. Dropping it is the subtly harmful one: a friends list showing 8 rows above a count of 12 reads as
 * a loading bug, and there is no way for the reader to learn that four of their friends are simply not
 * visible to them right now. So the row stays, occupies its place in the count, and is honest about
 * carrying no name.
 *
 * The one thing it must not do is link anywhere. There is no handle to link to, and a link built from
 * the raw id would 404 while also putting an identifier in the URL bar.
 *
 * Ordinary actions also require a reachable account. A caller may explicitly supply an unavailable
 * action only when the authenticated caller owns the relationship being undone (such as an unblock).
 */
export function PersonRow({
  summary,
  /** Optional relationship timestamp — "following since", "blocked on", "asked on". */
  since,
  sinceLabel,
  /** Rendered on the right: follow buttons, accept/decline, unblock. */
  action,
  unavailableAction,
  stackActionOnMobile = false,
}: {
  summary: ProfileSummary | undefined;
  since?: string;
  sinceLabel?: string;
  action?: React.ReactNode;
  /** Only for an authorized owner of a relationship record; never a control needing a profile read. */
  unavailableAction?: React.ReactNode;
  /** Expand a multi-control confirmation on its own row at narrow widths. */
  stackActionOnMobile?: boolean;
}) {
  const t = useT();
  const rowClass = stackActionOnMobile
    ? 'flex flex-wrap items-center gap-12 p-12 sm:flex-nowrap'
    : 'flex items-center gap-12 p-12';
  const actionClass = stackActionOnMobile
    ? 'w-full min-w-0 sm:w-auto sm:max-w-[60%] sm:shrink-0'
    : 'shrink-0';
  if (!summary) {
    return (
      <div className={rowClass}>
        <Avatar displayName="?" size="md" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-text-muted">{t('people.unavailable')}</p>
          <p className="text-xs text-text-subtle">{t('people.unavailableBody')}</p>
        </div>
        {/* Never reuse ordinary actions or links. Only the caller's explicit relationship-owned undo. */}
        {unavailableAction ? <div className={actionClass}>{unavailableAction}</div> : null}
      </div>
    );
  }

  const name = summary.displayName ?? summary.handle;

  return (
    <div className={rowClass}>
      <Link
        href={`/u/${summary.handle}`}
        className="nx-focusable rounded-full"
        tabIndex={-1}
        aria-hidden="true"
      >
        <Avatar displayName={name} size="md" />
      </Link>

      <div className="min-w-0 flex-1">
        <Link
          href={`/u/${summary.handle}`}
          className="nx-focusable flex items-center gap-6 rounded-sm text-sm font-semibold text-text hover:underline"
        >
          <span className="truncate">{name}</span>
          {summary.verified ? (
            <span
              title={t('common.verified')}
              className="shrink-0 rounded-full bg-accent px-6 text-2xs font-semibold text-text-on-accent"
            >
              <span aria-hidden="true">✓</span>
              <span className="sr-only">{t('common.verified')}</span>
            </span>
          ) : null}
        </Link>
        <p className="truncate text-xs text-text-muted">
          @{summary.handle}
          {since && sinceLabel ? (
            <>
              <span aria-hidden="true"> · </span>
              {sinceLabel}{' '}
              <time dateTime={since} title={absoluteTime(since)}>
                {relativeTime(since)}
              </time>
            </>
          ) : null}
        </p>
      </div>

      {action ? <div className={actionClass}>{action}</div> : null}
    </div>
  );
}
