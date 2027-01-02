import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { exactCount } from '@/lib/format';
import { PollCard } from '../PollCard';
import { PUBLISHED_LIMIT, readOwnPublished, validCursor } from './published-read';
export const metadata: Metadata = {
  title: 'Published posts',
  robots: { index: false, follow: false },
};
const path = '/content/published';
const UTC = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const AUDIENCE_LABEL = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
  CUSTOM: 'Custom',
};
function nextHref(cursor: string) {
  return path + '?' + new URLSearchParams({ cursor }).toString();
}
export default async function PublishedPostsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { cursor } = await searchParams;
  const result = await readOwnPublished(cursor);
  return (
    <>
      <PageHeader
        title="Published posts"
        description="Browse your current published history."
        action={
          <Link href="/content" prefetch={false} className="nx-btn-secondary">
            Back to content
          </Link>
        }
      />
      {result.status === 'ready' ? (
        <>
          <p className="mb-16 text-sm text-text-muted">
            Up to {PUBLISHED_LIMIT} published posts visible to your current account, newest first.
            This includes eligible Page posts; scheduled, held and archived posts are not in this
            list. Dates in UTC.
          </p>
          {result.timeline.items.length === 0 ? (
            <p className="nx-card p-16 text-sm text-text-muted">
              No published posts are visible on this page.
            </p>
          ) : (
            <div className="space-y-12">
              {result.timeline.items.map((post) => (
                <article key={`${result.owner}:${post.id}`} className="nx-card space-y-8 p-16">
                  <div className="flex flex-wrap items-center gap-8 text-xs text-text-muted">
                    {post.authorPage ? (
                      <Link
                        href={`/pages/${post.authorPage.pageId}`}
                        prefetch={false}
                        className="nx-focusable font-medium text-accent-text underline"
                      >
                        {post.authorPage.name.trim()
                          ? post.authorPage.name
                          : `@${post.authorPage.slug}`}
                      </Link>
                    ) : post.pageUnavailable ? (
                      <span>Publishing page unavailable</span>
                    ) : null}
                    <time dateTime={post.createdAt}>
                      {UTC.format(new Date(post.createdAt))} UTC
                    </time>
                    <span>{AUDIENCE_LABEL[post.audience]}</span>
                    {post.edited ? <span>Edited</span> : null}
                  </div>
                  {post.body || !post.poll ? (
                    <p className="whitespace-pre-wrap break-words">
                      {post.body || 'Post without text'}
                    </p>
                  ) : null}
                  {post.poll ? <PollCard poll={post.poll} /> : null}
                  {post.placeLabel ? (
                    <p className="break-words text-sm text-text-muted">{post.placeLabel}</p>
                  ) : null}
                  <p className="text-sm text-text-muted">{post.privacyLabel}</p>
                  <p className="text-sm text-text-muted">{post.mediaLabel}</p>
                  <p className="text-sm text-text-muted">
                    {exactCount(post.reactionCount)} reactions · {exactCount(post.commentCount)}{' '}
                    comments · {exactCount(post.shareCount)} shares
                  </p>
                  <Link
                    href={`/content/${post.id}`}
                    prefetch={false}
                    className="nx-focusable text-sm font-medium underline"
                  >
                    Post insights
                  </Link>
                  {post.canChangeAudience ? (
                    <Link
                      href={`/content/${post.id}/audience`}
                      prefetch={false}
                      className="nx-focusable text-sm font-medium underline"
                    >
                      Change audience
                    </Link>
                  ) : null}
                </article>
              ))}
            </div>
          )}
          <nav aria-label="Published posts pagination" className="mt-16 flex flex-wrap gap-8">
            {cursor ? (
              <Link href={path} prefetch={false} className="nx-btn-secondary">
                Back to first page
              </Link>
            ) : null}
            {result.timeline.nextCursor ? (
              <Link
                href={nextHref(result.timeline.nextCursor)}
                prefetch={false}
                className="nx-btn-secondary"
              >
                Older published posts
              </Link>
            ) : (
              <p className="text-sm text-text-muted">End of the current visible history.</p>
            )}
          </nav>
        </>
      ) : result.status === 'denied' ? (
        <AccessNotice what="your published posts" />
      ) : (
        <>
          <ErrorNote
            message={
              result.status === 'invalid'
                ? 'This cursor is no longer valid. Return to the first page.'
                : 'Your published posts could not be confirmed. Try again.'
            }
          />
          <div className="flex flex-wrap gap-8">
            {result.status === 'unavailable' ? (
              <Link
                href={validCursor(cursor) ? nextHref(cursor) : path}
                prefetch={false}
                className="nx-btn-secondary"
              >
                Retry this page
              </Link>
            ) : null}
            {cursor !== undefined ? (
              <Link href={path} prefetch={false} className="nx-btn-secondary">
                Back to first page
              </Link>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
