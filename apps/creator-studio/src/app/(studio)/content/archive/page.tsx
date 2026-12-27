import type { Metadata } from 'next';
import Link from 'next/link';
import { EmptyState, ErrorNote, PageHeader } from '@/components/ui';
import { readOwnArchive } from './archive-list-read';
import { ArchivedPostRow } from './ArchivedPostRow';

export const metadata: Metadata = { title: 'Archived posts' };

const archiveHref = '/content/archive';
const archivedAt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

function pageHref(cursor?: string) {
  return cursor ? archiveHref + '?' + new URLSearchParams({ cursor }).toString() : archiveHref;
}

/** Exact private archive captions/dates; only confirmed personal owner rows may offer restore. */
export default async function ArchivedPostsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const requested = (await searchParams).cursor;
  const cursor = typeof requested === 'string' ? requested : undefined;
  const result = await readOwnArchive(requested);
  const verified = result.status === 'ready' ? result : null;
  const older = verified?.nextCursor ?? undefined;
  return (
    <>
      <PageHeader
        title="Archived posts"
        description="Read your private archive and restore eligible personal posts to their existing audience."
        action={
          <Link href="/content" prefetch={false} className="nx-btn-secondary">
            Back to content
          </Link>
        }
      />

      {result.status === 'invalid' ? (
        <div className="space-y-8">
          <ErrorNote message="This archive page is no longer available." />
          <Link href={archiveHref} prefetch={false} className="nx-btn-secondary">
            Back to the first page
          </Link>
        </div>
      ) : result.status === 'denied' ? (
        <ErrorNote message="Your account does not currently have access to this archive." />
      ) : !verified ? (
        <div className="space-y-8">
          <ErrorNote message="We could not load your archived posts." />
          <form action={archiveHref} method="get">
            {cursor ? <input type="hidden" name="cursor" value={cursor} /> : null}
            <button type="submit" className="nx-btn-secondary">
              Try again
            </button>
          </form>
        </div>
      ) : (
        <>
          {verified.items.length === 0 ? (
            <EmptyState
              title={cursor || older ? 'No archived posts on this page' : 'Nothing archived yet'}
              body={
                cursor || older
                  ? 'Use the navigation below to browse your archive.'
                  : 'Your archived posts will appear here.'
              }
            />
          ) : (
            <ul className="space-y-12" aria-label="Archived posts">
              {verified.items.map((post) => (
                <ArchivedPostRow
                  key={post.id}
                  post={{
                    body: post.body,
                    archivedAt: post.archivedAt,
                    restoreTarget: post.restoreTarget,
                  }}
                  dateLabel={archivedAt.format(new Date(post.archivedAt))}
                />
              ))}
            </ul>
          )}

          {cursor || older ? (
            <nav aria-label="Archive pages" className="mt-16 flex flex-wrap gap-8">
              {cursor ? (
                <Link href={archiveHref} prefetch={false} className="nx-btn-ghost">
                  Back to the first page
                </Link>
              ) : null}
              {older ? (
                <Link href={pageHref(older)} prefetch={false} className="nx-btn-secondary">
                  Older archived posts
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </>
  );
}
