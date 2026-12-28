import type { Metadata } from 'next';
import Link from 'next/link';
import { ErrorNote, PageHeader } from '@/components/ui';
import { compactCount, relativeTime } from '@/lib/format';
import { PollCard } from '../../../content/PollCard';
import { readPagePosts } from './page-posts-read';

export const metadata: Metadata = { title: 'Published page posts' };
export default async function PublishedPagePosts({
  params,
  searchParams,
}: {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { pageId } = await params;
  const { cursor } = await searchParams;
  const result = await readPagePosts(pageId, cursor);
  const path = '/pages/' + encodeURIComponent(pageId) + '/posts';
  return (
    <>
      <PageHeader
        title="Published page posts"
        description={result.status === 'ready' ? result.name : undefined}
        action={
          <Link href={'/pages/' + encodeURIComponent(pageId)} className="nx-btn-secondary">
            Manage page
          </Link>
        }
      />
      {result.status === 'ready' ? (
        <>
          <p className="mb-16 text-sm text-text-muted">
            Posts currently visible on this page’s public timeline. Archived, removed or otherwise
            unavailable posts are not shown.
          </p>
          {result.timeline.items.length === 0 ? (
            <p className="nx-card p-16 text-text-muted">
              No visible published posts on this page of results.
            </p>
          ) : (
            <div className="divide-y divide-border nx-card">
              {result.timeline.items.map((post) => (
                <article key={post.id} className="p-16">
                  {post.body || !post.poll ? (
                    <p className="mb-8 whitespace-pre-wrap break-words">
                      {post.body || 'Post without text'}
                    </p>
                  ) : null}
                  {post.poll ? <PollCard poll={post.poll} /> : null}
                  {post.placeLabel ? (
                    <p className="mt-8 break-words text-sm text-text-muted">{post.placeLabel}</p>
                  ) : null}
                  <p className="mt-8 text-sm text-text-muted">{post.privacyLabel}</p>
                  <p className="mt-8 text-sm text-text-muted">{post.mediaLabel}</p>
                  <p className="mb-8 text-sm text-text-muted">
                    {relativeTime(post.createdAt)}
                    {post.edited ? ' · Edited' : ''}
                  </p>
                  <p className="text-sm text-text-muted">
                    {compactCount(post.reactionCount)} reactions · {compactCount(post.commentCount)}{' '}
                    comments · {compactCount(post.shareCount)} shares
                  </p>
                  <Link
                    href={'/content/' + post.id}
                    className="mt-8 inline-block text-sm font-medium underline"
                  >
                    Post insights
                  </Link>
                </article>
              ))}
            </div>
          )}
          <nav aria-label="Published posts pagination" className="mt-16 flex gap-8">
            {cursor ? (
              <Link href={path} className="nx-btn-secondary">
                Back to first page
              </Link>
            ) : null}
            {result.timeline.nextCursor ? (
              <Link
                href={
                  path +
                  '?' +
                  new URLSearchParams({ cursor: result.timeline.nextCursor }).toString()
                }
                className="nx-btn-secondary"
              >
                Next page
              </Link>
            ) : null}
          </nav>
        </>
      ) : result.status === 'denied' ? (
        <section className="nx-card p-24">
          <h2 className="text-lg">Not available to this account</h2>
          <p className="mt-4 text-sm text-text-muted">
            This account cannot access this page’s management timeline.
          </p>
        </section>
      ) : result.status === 'unpublished' ? (
        <p className="text-text-muted">
          The page is not published, so its public timeline is not available.
        </p>
      ) : (
        <>
          <ErrorNote
            message={
              result.status === 'cursor-error'
                ? 'This page of results could not be confirmed. Return to the first page.'
                : result.status === 'missing'
                  ? 'This page is unavailable.'
                  : 'Published posts could not be confirmed. Try again.'
            }
          />
          {cursor ? (
            <Link href={path} className="nx-btn-secondary">
              Back to first page
            </Link>
          ) : null}
        </>
      )}
    </>
  );
}
