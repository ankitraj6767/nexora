import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { AccessNotice, EmptyState, PageHeader } from '@/components/ui';
import type { MediaLibraryItem, Page } from '@/lib/types';
import { MediaLibraryCard } from './MediaLibraryCard';
import { LibraryUploader } from './LibraryUploader';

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
  const query = new URLSearchParams({ limit: '24' });
  if (cursor) {
    query.set('cursor', cursor);
  }
  const page = await apiOrForbidden<Page<MediaLibraryItem>>(
    `/api/v1/media/mine?${query.toString()}`,
  );

  return (
    <>
      <PageHeader
        title="Media library"
        description="Everything you’ve uploaded, where it’s used, and its description."
      />

      {page !== null && !cursor ? <LibraryUploader /> : null}
      {page === null ? (
        <AccessNotice what="your media library" />
      ) : page.items.length === 0 ? (
        <EmptyState
          title={cursor ? 'No more files' : 'No uploads yet'}
          body={
            cursor
              ? 'You have reached the end of your library.'
              : 'Upload media here, or find files from your posts, stories and profile.'
          }
          action={
            cursor ? (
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
              <MediaLibraryCard key={item.media.id} item={item} where={usage(item)} />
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
