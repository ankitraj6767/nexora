import type { Metadata } from 'next';
import Link from 'next/link';
import { readScheduledList } from './scheduled-list';
import { PageHeader, EmptyState, ErrorNote, AccessNotice } from '@/components/ui';
import { ScheduledPostCard } from './ScheduledPostCard';

export const metadata: Metadata = { title: 'Scheduled posts' };

/**
 * The creator's scheduled posts, soonest first.
 *
 * `GET /posts/scheduled` needs only `posts:post:read`, so every account can see — and delete — what is
 * queued under its name, even after losing the creator role; moving and publishing now need
 * `posts:schedule:write:own`, and a refusal on those says so.
 *
 * Forward-only cursor paging, because the server's cursor is. Scheduled posts have no readers yet, so
 * there are no engagement numbers to show.
 */
export default async function ScheduledPostsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const result = await readScheduledList(cursor);
  const page = result.status === 'ready' ? result.page : null;

  return (
    <>
      <PageHeader
        title="Scheduled posts"
        description="Posts waiting to publish, soonest first."
        action={
          <Link href="/content" className="nx-btn-secondary">
            Write a post
          </Link>
        }
      />

      {result.status !== 'ready' ? (
        <div className="space-y-8">
          {result.status === 'denied' ? (
            <AccessNotice what="your scheduled posts" />
          ) : (
            <ErrorNote message={result.error} />
          )}
          <form action="/content/scheduled" method="get">
            <button type="submit" className="nx-btn-secondary">
              {cursor ? 'Back to the first page' : 'Try again'}
            </button>
          </form>
        </div>
      ) : page?.items.length === 0 ? (
        <EmptyState
          title={
            page.nextCursor
              ? 'No scheduled posts on this page'
              : cursor
                ? 'No more scheduled posts'
                : 'Nothing scheduled'
          }
          body={
            page.nextCursor
              ? 'There may be later scheduled posts. Continue to the next page.'
              : 'Choose “Schedule for later” in the composer to queue a post. Scheduled posts appear here until they publish.'
          }
          action={
            page.nextCursor ? (
              <Link
                href={`/content/scheduled?cursor=${encodeURIComponent(page.nextCursor)}`}
                className="nx-btn-secondary"
              >
                Later posts
              </Link>
            ) : cursor ? (
              <Link href="/content/scheduled" className="nx-btn-secondary">
                Back to the first page
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="space-y-12" aria-label="Scheduled posts">
            {result.status === 'ready'
              ? result.page.items.map((post) => (
                  <ScheduledPostCard
                    key={result.ownerId + ':' + post.postId}
                    ownerId={result.ownerId}
                    postId={post.postId}
                    audience={post.audience}
                    body={post.body}
                    scheduledFor={post.scheduledFor}
                    privacyLabel={post.privacyLabel}
                    mediaLabel={post.mediaLabel}
                    placeLabel={post.placeLabel}
                  />
                ))
              : null}
          </ul>
          <nav aria-label="Pagination" className="mt-16 flex items-center gap-8">
            {cursor ? (
              <Link href="/content/scheduled" className="nx-btn-ghost">
                Back to the first page
              </Link>
            ) : null}
            {page?.nextCursor ? (
              <Link
                href={`/content/scheduled?cursor=${encodeURIComponent(page.nextCursor)}`}
                className="nx-btn-secondary ml-auto"
              >
                Later posts
              </Link>
            ) : null}
          </nav>
        </>
      )}
    </>
  );
}
