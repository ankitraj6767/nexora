import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { exactCount } from '@/lib/format';
import { PollCard } from '../../../content/PollCard';
import { POST_LIMIT, readCommunityPosts, validCursor } from './posts-read';
export const metadata: Metadata = {
  title: 'Published community posts',
  robots: { index: false, follow: false },
};
const UTC = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export default async function PublishedCommunityPosts({
  params,
  searchParams,
}: {
  params: Promise<{ communityId: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { communityId } = await params;
  const { cursor } = await searchParams;
  const result = await readCommunityPosts(communityId, cursor);
  if (result.status === 'missing') notFound();
  const base = '/communities/' + encodeURIComponent(communityId),
    path = base + '/posts';
  const continuation = (value: string) =>
    path + '?' + new URLSearchParams({ cursor: value }).toString();
  return (
    <>
      <PageHeader
        title="Published community posts"
        description={result.status === 'ready' ? result.name : undefined}
        action={
          <Link href={base} prefetch={false} className="nx-btn-secondary">
            Back to moderation
          </Link>
        }
      />
      {result.status === 'ready' ? (
        <>
          <p className="mb-16 text-sm text-text-muted">
            Up to {POST_LIMIT} currently visible published posts, newest first. This is the current
            reader-visible timeline, not the complete moderation inventory. Media and polls are
            metadata only; no actions are available here. Dates shown in UTC.
          </p>
          {result.timeline.items.length === 0 ? (
            <p className="nx-card p-16 text-text-muted">No visible published posts on this page.</p>
          ) : (
            <div className="nx-card divide-y divide-border">
              {result.timeline.items.map((post) => (
                <article key={post.id} className="space-y-8 p-16">
                  {post.body || !post.poll ? (
                    <p className="whitespace-pre-wrap break-words">
                      {post.body || 'Post without text'}
                    </p>
                  ) : null}
                  {post.poll ? <PollCard poll={post.poll} /> : null}
                  <p className="text-sm text-text-muted">{post.mediaLabel}</p>
                  <p className="text-sm text-text-muted">
                    <time dateTime={post.createdAt}>
                      {UTC.format(new Date(post.createdAt))} UTC
                    </time>
                    {post.edited ? ' · Edited' : ''}
                  </p>
                  <p className="text-sm text-text-muted">
                    {exactCount(post.reactionCount)} reactions · {exactCount(post.commentCount)}{' '}
                    comments · {exactCount(post.shareCount)} shares
                  </p>
                </article>
              ))}
            </div>
          )}
          <nav
            aria-label="Published community posts pagination"
            className="mt-16 flex flex-wrap gap-8"
          >
            {cursor ? (
              <Link href={path} prefetch={false} className="nx-btn-secondary">
                Back to first page
              </Link>
            ) : null}
            {result.timeline.nextCursor ? (
              <Link
                href={continuation(result.timeline.nextCursor)}
                prefetch={false}
                className="nx-btn-secondary"
              >
                Next page
              </Link>
            ) : (
              <p className="text-sm text-text-muted">End of the current visible timeline.</p>
            )}
          </nav>
        </>
      ) : result.status === 'denied' ? (
        <AccessNotice what="this community’s published posts" />
      ) : (
        <>
          <ErrorNote
            message={
              result.status === 'cursor-error'
                ? 'This cursor is no longer valid. Return to the first page.'
                : 'Published community posts could not be confirmed. Try again.'
            }
          />
          <div className="flex flex-wrap gap-8">
            {result.status === 'unavailable' ? (
              <Link
                href={validCursor(cursor) ? continuation(cursor) : path}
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
