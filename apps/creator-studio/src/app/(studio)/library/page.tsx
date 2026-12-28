import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, EmptyState, ErrorNote, PageHeader } from '@/components/ui';
import type { MediaLibraryItem } from '@/lib/types';
import { MediaLibraryCard } from './MediaLibraryCard';
import { LibraryUploader } from './LibraryUploader';
import { readLibrary } from './library-read';

export const metadata: Metadata = { title: 'Media library' };

/**
 * Where a file is used, in words, with a link when the studio has a page for it.
 *
 * Only what the server says: the asset's own attachment. A page's avatar or cover does not claim its file, so such
 * a file reads as unattached — the footnote says so rather than this guessing.
 */
function usage(item: MediaLibraryItem): { label: string; href?: string } {
  switch (item.attachedToType) {
    case 'POST':
      return {
        label: 'A post',
        href: item.attachedToId ? `/content/${encodeURIComponent(item.attachedToId)}` : undefined,
      };
    case 'COMMENT':
      return { label: 'A comment' };
    case 'MESSAGE':
      return { label: 'A message' };
    case 'STORY':
      return { label: 'A story' };
    case 'PROFILE_AVATAR':
      return { label: 'Your profile photo', href: '/profile' };
    case 'PROFILE_COVER':
      return { label: 'Your cover image', href: '/profile' };
    case 'PAGE_AVATAR':
      return { label: 'A page image' };
    case 'COMMUNITY_BANNER':
      return { label: 'A community banner' };
    case undefined:
    case null:
      return { label: 'Not used anywhere' };
    default:
      return { label: 'Attached to other content' };
  }
}

/**
 * The creator's own uploads, newest first, from `GET /media/mine`, with alt text and delete.
 *
 * Thumbnails are the server's signed renditions from this render — minutes long, never cached — so the page is
 * always rendered fresh. Paged with the server's cursor in `?cursor=`.
 */
export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const result = await readLibrary(cursor);
  const page = result.status === 'ready' ? result.page : null;

  return (
    <>
      <PageHeader
        title="Media library"
        description="Everything you’ve uploaded, where it’s used, and its description."
      />

      {result.status === 'ready' && !cursor ? (
        <LibraryUploader key={result.ownerId} ownerId={result.ownerId} />
      ) : null}
      {result.status === 'denied' ? (
        <AccessNotice what="your media library" />
      ) : result.status !== 'ready' || page === null ? (
        <div className="space-y-8">
          <ErrorNote
            message={
              result.status === 'unavailable'
                ? result.error
                : 'Your media library could not be confirmed.'
            }
          />
          <Link href="/library" className="nx-btn-secondary">
            {cursor ? 'Back to the newest' : 'Try again'}
          </Link>
        </div>
      ) : page.items.length === 0 ? (
        <EmptyState
          title={
            page.nextCursor ? 'No files on this page' : cursor ? 'No more files' : 'No uploads yet'
          }
          body={
            page.nextCursor
              ? 'More files are available on the next page.'
              : cursor
                ? 'You have reached the end of your library.'
                : 'Upload media here, or find files from your posts, stories and profile.'
          }
          action={
            page.nextCursor ? (
              <Link
                href={`/library?cursor=${encodeURIComponent(page.nextCursor)}`}
                className="nx-btn-secondary"
              >
                Older files
              </Link>
            ) : cursor ? (
              <Link href="/library" className="nx-btn-secondary">
                Back to the newest
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="grid gap-12 sm:grid-cols-2 lg:grid-cols-3">
            {page.items.map((item) => (
              <MediaLibraryCard
                key={result.ownerId + ':' + item.media.id}
                ownerId={result.ownerId}
                item={item}
                where={usage(item)}
              />
            ))}
          </ul>
          <nav aria-label="Library pages" className="mt-12 flex gap-12">
            {cursor ? (
              <Link href="/library" className="nx-btn-secondary">
                Back to the newest
              </Link>
            ) : null}
            {page.nextCursor ? (
              <Link
                href={`/library?cursor=${encodeURIComponent(page.nextCursor)}`}
                className="nx-btn-secondary"
              >
                Older files
              </Link>
            ) : null}
          </nav>
        </>
      )}

      <p className="mt-16 text-xs text-text-subtle">
        Files that aren’t used anywhere are removed automatically about a day after upload. A page’s
        own photo or cover is listed as not used, because pages don’t record which file they show.
      </p>
    </>
  );
}
