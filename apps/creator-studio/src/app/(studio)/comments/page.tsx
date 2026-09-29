import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { shortDate } from '@/lib/format';
import { AccessNotice, EmptyState, PageHeader } from '@/components/ui';
import type { CommentControls, CreatorHeldComment, ListedAccount, Page } from '@/lib/types';
import { CommentControlsForm } from './CommentControlsForm';
import { HeldCommentCard } from './HeldCommentCard';
import { ModerationButton } from './ModerationButton';
import { unrestrictAccount } from './actions';

export const metadata: Metadata = { title: 'Comments' };

/** Restricted accounts listed here; the rest are in the main app's settings. */
const RESTRICTED_SHOWN = 50;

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
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const query = new URLSearchParams({ limit: '20' });
  if (cursor) {
    query.set('cursor', cursor);
  }

  const held = await apiOrForbidden<Page<CreatorHeldComment>>(
    `/api/v1/creators/me/comments/held?${query.toString()}`,
  );
  const controls = await apiOrForbidden<CommentControls>('/api/v1/comments/controls');
  const restricted = await apiOrForbidden<ListedAccount[]>(
    `/api/v1/graph/restrictions?limit=${RESTRICTED_SHOWN}`,
  );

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
        {held === null ? (
          <AccessNotice what="held comments" />
        ) : held.items.length === 0 ? (
          <EmptyState
            title={cursor ? 'No more held comments' : 'Nothing waiting'}
            body={
              cursor
                ? 'You have reached the end of the queue.'
                : 'Comments caught by your settings, or from accounts you restricted, appear here for you to approve or delete.'
            }
            action={
              cursor ? (
                <Link href="/comments" className="nx-btn-secondary">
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
                <Link href="/comments" className="nx-btn-secondary">
                  Back to the start
                </Link>
              ) : null}
              {held.nextCursor ? (
                <Link
                  href={`/comments?cursor=${encodeURIComponent(held.nextCursor)}`}
                  className="nx-btn-secondary"
                >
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
        {controls ? (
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
        {restricted === null ? (
          <AccessNotice what="your restricted accounts" />
        ) : restricted.length === 0 ? (
          <p className="text-sm text-text-muted">
            You haven’t restricted anyone. Restricting an account holds its comments on your posts
            for you to review, without telling them.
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
        {restricted && restricted.length >= RESTRICTED_SHOWN ? (
          <p className="mt-8 text-xs text-text-subtle">
            Showing your {RESTRICTED_SHOWN} most recent restrictions.
          </p>
        ) : null}
      </section>
    </>
  );
}
