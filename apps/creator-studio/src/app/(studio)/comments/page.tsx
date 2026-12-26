import type { Metadata } from 'next';
import Link from 'next/link';
import { shortDate } from '@/lib/format';
import { AccessNotice, EmptyState, ErrorNote, PageHeader } from '@/components/ui';
import { CommentControlsForm } from './CommentControlsForm';
import { HeldCommentCard } from './HeldCommentCard';
import { ModerationButton } from './ModerationButton';
import { unrestrictAccount } from './actions';
import { readComments, commentsHref, restrictionBoundary, RESTRICTED_SHOWN } from './comments-read';

export const metadata: Metadata = { title: 'Comments' };

/**
 * Comment moderation across everything the creator has written.
 *
 * Three reads, each degrading on its own:
 *
 *   - `GET /creators/me/comments/held` — comments waiting for a decision across the creator's recent posts,
 *     oldest first, paged with the server's signed cursor in `?cursor=`;
 *   - `GET /comments/controls` — who may comment and whose comments wait, account-wide;
 *   - `GET /graph/restrictions` — accounts whose comments are silently held, with a way to lift it.
 *
 * Per-post management (published comments, hide, pin) is on each post's page, linked from every held card.
 */
export default async function CommentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    cursor?: string | string[];
    before?: string | string[];
    beforeId?: string | string[];
  }>;
}) {
  const { cursor, before, beforeId } = await searchParams;
  const result = await readComments(cursor, before, beforeId);
  const held = result.held.status === 'ready' ? result.held.value : null;
  const controls = result.controls.status === 'ready' ? result.controls.value : null;
  const restricted = result.restricted.status === 'ready' ? result.restricted.value : null;
  const boundary = restrictionBoundary(before, beforeId);
  const older = restricted?.length === RESTRICTED_SHOWN ? restricted.at(-1) : undefined;

  return (
    <>
      <PageHeader
        title="Comments"
        description="Review held comments and choose who can comment on your posts."
      />

      <section aria-labelledby="held-heading" className="mb-32">
        <h2
          id="held-heading"
          className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted"
        >
          Waiting for review
        </h2>
        {result.held.status === 'unavailable' ? (
          <div className="space-y-8">
            <ErrorNote message="Held comments could not be confirmed." />
            <Link href={commentsHref(undefined, boundary)} className="nx-btn-secondary">
              {cursor != null ? 'Back to the start' : 'Try again'}
            </Link>
          </div>
        ) : held === null ? (
          <AccessNotice what="held comments" />
        ) : held.items.length === 0 ? (
          <EmptyState
            title={
              held.nextCursor
                ? 'No comments on this page'
                : cursor
                  ? 'No more held comments'
                  : 'Nothing waiting'
            }
            body={
              held.nextCursor
                ? 'More held comments are available on the next page.'
                : cursor
                  ? 'You have reached the end of the queue.'
                  : 'Comments caught by your settings, or from accounts you restricted, appear here for you to approve or delete.'
            }
            action={
              held.nextCursor ? (
                <Link href={commentsHref(held.nextCursor, boundary)} className="nx-btn-secondary">
                  Next page
                </Link>
              ) : cursor ? (
                <Link href={commentsHref(undefined, boundary)} className="nx-btn-secondary">
                  Back to the start
                </Link>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="space-y-12">
              {held.items.map((comment) => (
                <HeldCommentCard key={comment.commentId} comment={comment} />
              ))}
            </div>
            <nav aria-label="Held comments pages" className="mt-12 flex gap-12">
              {cursor ? (
                <Link href={commentsHref(undefined, boundary)} className="nx-btn-secondary">
                  Back to the start
                </Link>
              ) : null}
              {held.nextCursor ? (
                <Link href={commentsHref(held.nextCursor, boundary)} className="nx-btn-secondary">
                  Next page
                </Link>
              ) : null}
            </nav>
          </>
        )}
        <p className="mt-8 text-xs text-text-subtle">
          Covers your 500 most recent posts. Approving publishes the comment; the person who wrote
          it is never told it was held because you restricted them or because of your interaction
          limits.
        </p>
      </section>

      <section aria-labelledby="controls-heading" className="mb-32">
        <h2
          id="controls-heading"
          className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted"
        >
          Comment settings
        </h2>
        {result.controls.status === 'unavailable' ? (
          <ErrorNote message="Comment settings could not be confirmed." />
        ) : controls ? (
          <CommentControlsForm controls={controls} />
        ) : (
          <AccessNotice what="comment settings" />
        )}
      </section>

      <section aria-labelledby="restricted-heading">
        <h2
          id="restricted-heading"
          className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted"
        >
          Restricted accounts
        </h2>
        {result.restricted.status === 'unavailable' ? (
          <div className="space-y-8">
            <ErrorNote message="Your restricted accounts could not be confirmed." />
            <Link href={commentsHref(cursor, null)} className="nx-btn-secondary">
              {before != null || beforeId != null ? 'Back to the newest' : 'Try again'}
            </Link>
          </div>
        ) : restricted === null ? (
          <AccessNotice what="your restricted accounts" />
        ) : restricted.length === 0 ? (
          <p className="text-sm text-text-muted">
            {boundary
              ? 'No restricted accounts on this page.'
              : 'You haven’t restricted anyone. Restricting an account holds its comments on your posts for you to review, without telling them.'}
          </p>
        ) : (
          <ul className="nx-card divide-y divide-border">
            {restricted.map((account) => (
              <li key={account.userId} className="flex flex-wrap items-center gap-12 px-16 py-12">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-text">
                    {account.displayName ?? (account.handle ? `@${account.handle}` : 'Account')}
                  </div>
                  <div className="text-xs text-text-subtle">
                    {account.handle ? `@${account.handle}` : null}
                    {account.since ? ` · since ${shortDate(account.since)}` : null}
                  </div>
                </div>
                <div className="ml-auto">
                  <ModerationButton
                    action={unrestrictAccount}
                    fields={{ userId: account.userId }}
                    label="Unrestrict"
                    pendingLabel="Removing…"
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
        {restricted && (boundary || older) ? (
          <nav aria-label="Restricted account pages" className="mt-12 flex gap-8">
            {boundary ? (
              <Link href={commentsHref(cursor, null)} className="nx-btn-secondary">
                Back to the newest
              </Link>
            ) : null}
            {older ? (
              <Link
                href={commentsHref(cursor, { since: older.since, userId: older.userId })}
                className="nx-btn-secondary"
              >
                Older restrictions
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </>
  );
}
