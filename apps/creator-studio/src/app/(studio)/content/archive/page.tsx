import type { Metadata } from 'next';
import Link from 'next/link';
import { EmptyState, ErrorNote, PageHeader } from '@/components/ui';
import { apiOrForbidden, ApiError } from '@/lib/api';
import type { Page } from '@/lib/types';

export const metadata: Metadata = { title: 'Archived posts' };

const archiveHref = '/content/archive';
const archivedAt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

interface ArchivedCaption {
  id: string;
  body?: string | null;
  archivedAt?: string | null;
}

function isArchivedCaption(value: unknown): value is ArchivedCaption {
  if (typeof value !== 'object' || value === null) return false;
  const { id, body, archivedAt } = value as Record<string, unknown>;
  return (
    typeof id === 'string' &&
    id !== '' &&
    (body == null || typeof body === 'string') &&
    (archivedAt == null || typeof archivedAt === 'string')
  );
}

function pageHref(cursor?: string) {
  return cursor ? archiveHref + '?' + new URLSearchParams({ cursor }).toString() : archiveHref;
}

/** Read-only captions and dates from the caller's existing private archive. No restore or media access. */
export default async function ArchivedPostsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const requested = (await searchParams).cursor;
  const cursor = typeof requested === 'string' ? requested : undefined;
  let page: Page<ArchivedCaption> | null | undefined;
  let invalid = Array.isArray(requested);

  if (!invalid) {
    const query = new URLSearchParams({ limit: '20' });
    if (cursor) query.set('cursor', cursor);
    try {
      // This endpoint binds its cursor and rows to the authenticated current principal.
      page = await apiOrForbidden<Page<ArchivedCaption>>(
        '/api/v1/posts/archived?' + query.toString(),
        { cache: 'no-store' },
      );
    } catch (error) {
      if (error instanceof ApiError && error.code === 'INVALID_CURSOR' && cursor) {
        invalid = true;
      } else if (
        !(error instanceof TypeError) &&
        !(error instanceof ApiError && error.status >= 500)
      ) {
        // Preserve the studio gateway's existing auth redirect and unexpected-error handling.
        throw error;
      }
    }
  }

  const next = page?.nextCursor;
  const validCursor =
    next == null || (typeof next === 'string' && next.trim() !== '' && next !== cursor);
  const verified =
    page && Array.isArray(page.items) && page.items.every(isArchivedCaption) && validCursor
      ? page
      : undefined;
  const older = typeof verified?.nextCursor === 'string' ? verified.nextCursor : undefined;

  return (
    <>
      <PageHeader
        title="Archived posts"
        description="Read the captions and archive dates of posts in your own archive."
        action={
          <Link href="/content" prefetch={false} className="nx-btn-secondary">
            Back to content
          </Link>
        }
      />

      {invalid ? (
        <div className="space-y-8">
          <ErrorNote message="This archive page is no longer available." />
          <Link href={archiveHref} prefetch={false} className="nx-btn-secondary">
            Back to the first page
          </Link>
        </div>
      ) : page === null ? (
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
              {verified.items.map((post) => {
                const date = post.archivedAt ? new Date(post.archivedAt) : null;
                return (
                  <li key={post.id} className="nx-card p-16">
                    {date && Number.isFinite(date.getTime()) ? (
                      <p className="mb-8 text-xs text-text-subtle">
                        Archived{' '}
                        <time dateTime={post.archivedAt ?? undefined}>
                          {archivedAt.format(date)}
                        </time>{' '}
                        UTC
                      </p>
                    ) : null}
                    <p className="whitespace-pre-wrap break-words text-base text-text">
                      {post.body?.length ? (
                        post.body
                      ) : (
                        <span className="text-text-subtle">No caption</span>
                      )}
                    </p>
                  </li>
                );
              })}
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
