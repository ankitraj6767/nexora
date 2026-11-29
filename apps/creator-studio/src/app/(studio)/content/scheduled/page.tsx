import type { Metadata } from 'next';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { PageHeader, EmptyState, ErrorNote } from '@/components/ui';
import type { Page, PostView } from '@/lib/types';
import { ScheduledPostControls } from './ScheduledPostControls';

export const metadata: Metadata = { title: 'Scheduled posts' };

const AUDIENCE_LABEL: Record<string, string> = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
  CUSTOM: 'Custom',
};

const PAGE_SIZE = 20;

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
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (cursor) {
    query.set('cursor', cursor);
  }

  let page: Page<PostView> | null = null;
  let failure: string | null = null;
  try {
    page = await api<Page<PostView>>(`/api/v1/posts/scheduled?${query.toString()}`);
  } catch (error) {
    failure =
      error instanceof ApiError
        ? `${error.readable}${error.requestId ? ` (request ${error.requestId})` : ''}`
        : 'We could not reach the API. Try again.';
  }

  const formatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  });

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

      {failure ? (
        <div className="space-y-8">
          <ErrorNote message={failure} />
          <form action="/content/scheduled" method="get">
            <button type="submit" className="nx-btn-secondary">
              {cursor ? 'Back to the first page' : 'Try again'}
            </button>
          </form>
        </div>
      ) : !page || page.items.length === 0 ? (
        <EmptyState
          title={cursor ? 'No more scheduled posts' : 'Nothing scheduled'}
          body="Choose “Schedule for later” in the composer to queue a post. Scheduled posts appear here until they publish."
          action={
            cursor ? (
              <Link href="/content/scheduled" className="nx-btn-secondary">
                Back to the first page
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="space-y-12" aria-label="Scheduled posts">
            {page.items.map((post) => (
              <li key={post.id} className="nx-card p-16">
                <div className="mb-8 flex flex-wrap items-center gap-8 text-xs text-text-subtle">
                  <span className="nx-pill-warning">Scheduled</span>
                  {post.scheduledFor ? (
                    <time dateTime={post.scheduledFor}>
                      {formatter.format(new Date(post.scheduledFor))} UTC
                    </time>
                  ) : null}
                  <span aria-hidden>·</span>
                  <span>{AUDIENCE_LABEL[post.audience] ?? post.audience}</span>
                </div>
                <p className="mb-12 whitespace-pre-wrap break-words text-base text-text">
                  {post.body || <span className="text-text-subtle">(media post, no caption)</span>}
                </p>
                {post.scheduledFor ? (
                  <ScheduledPostControls postId={post.id} scheduledFor={post.scheduledFor} />
                ) : null}
              </li>
            ))}
          </ul>
          <nav aria-label="Pagination" className="mt-16 flex items-center gap-8">
            {cursor ? (
              <Link href="/content/scheduled" className="nx-btn-ghost">
                Back to the first page
              </Link>
            ) : null}
            {page.nextCursor ? (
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
