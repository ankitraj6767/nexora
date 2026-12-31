import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, EmptyState, ErrorNote, PageHeader } from '@/components/ui';
import type { MediaLibraryItem } from '@/lib/types';
import { MediaLibraryCard } from './MediaLibraryCard';
import { LibraryUploader } from './LibraryUploader';
import { readLibrary } from './library-read';
import { readVideoCaptions } from './caption-inventory';

export const metadata: Metadata = { title: 'Media library' };

const KIND_OPTIONS = [
  ['IMAGE', 'Images'],
  ['VIDEO', 'Videos'],
  ['GIF', 'GIFs'],
  ['AUDIO', 'Audio'],
  ['DOCUMENT', 'Documents'],
] as const;
const STATUS_OPTIONS = [
  ['PENDING', 'Pending upload'],
  ['UPLOADED', 'Uploaded'],
  ['PROCESSING', 'Processing'],
  ['READY', 'Ready'],
  ['FAILED', 'Failed'],
  ['REJECTED', 'Rejected'],
] as const;

type LibraryQuery = {
  cursor?: string;
  kind?: string | string[];
  status?: string | string[];
  captions?: string | string[];
};

function validFilter(
  value: string | string[] | undefined,
  options: readonly (readonly [string, string])[],
): value is string | undefined {
  return (
    value === undefined ||
    value === '' ||
    (typeof value === 'string' && options.some(([key]) => key === value))
  );
}

function libraryHref(cursor?: string | null, kind?: string, status?: string, captions?: string) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  if (kind) query.set('kind', kind);
  if (status) query.set('status', status);
  if (captions) query.set('captions', captions);
  const suffix = query.toString();
  return suffix ? `/library?${suffix}` : '/library';
}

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
  searchParams: Promise<LibraryQuery>;
}) {
  const { cursor, kind, status, captions } = await searchParams;
  const result = await readLibrary(cursor);
  const page = result.status === 'ready' ? result.page : null;
  const valid = validFilter(kind, KIND_OPTIONS) && validFilter(status, STATUS_OPTIONS);
  const selectedKind = valid && typeof kind === 'string' ? kind : '';
  const selectedStatus = valid && typeof status === 'string' ? status : '';
  const filtered = Boolean(selectedKind || selectedStatus);
  const matches = valid
    ? (page?.items ?? []).filter(
        (item) =>
          (!selectedKind || item.media.kind === selectedKind) &&
          (!selectedStatus || item.media.status === selectedStatus),
      )
    : [];

  // A caption read is available only for a VIDEO on this exact current page. Changing filters,
  // advancing a page, or switching accounts cannot reuse a stale video's selection.
  const selectedVideo =
    typeof captions === 'string'
      ? matches.find((item) => item.media.kind === 'VIDEO' && item.media.id === captions)
      : undefined;
  const captionInventory =
    result.status === 'ready' && selectedVideo
      ? await readVideoCaptions(result.ownerId, selectedVideo.media.id)
      : null;
  const closeCaptions = libraryHref(cursor, selectedKind, selectedStatus);

  return (
    <>
      <PageHeader
        title="Media library"
        description="Everything you’ve uploaded, where it’s used, and its description."
      />

      {result.status === 'ready' && !cursor ? (
        <LibraryUploader key={result.ownerId} ownerId={result.ownerId} />
      ) : null}
      {page && valid ? (
        <form action="/library" method="get" className="mb-16 space-y-8">
          {cursor ? <input type="hidden" name="cursor" value={cursor} /> : null}
          <p className="text-sm text-text-muted">
            Filter the files on this page only. Older pages may contain other matches.
          </p>
          <div className="flex flex-wrap items-end gap-8">
            <label className="flex flex-col gap-4 text-sm">
              File type
              <select name="kind" defaultValue={selectedKind} className="nx-input">
                <option value="">All types</option>
                {KIND_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-4 text-sm">
              Processing status
              <select name="status" defaultValue={selectedStatus} className="nx-input">
                <option value="">All statuses</option>
                {STATUS_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="nx-btn-secondary">
              Apply filters
            </button>
            {filtered ? (
              <Link href={libraryHref(cursor)} className="nx-btn-ghost">
                Clear filters
              </Link>
            ) : null}
          </div>
          {filtered ? (
            <p className="text-sm text-text-muted">
              {matches.length} of {page.items.length} files on this page match.
            </p>
          ) : null}
        </form>
      ) : null}

      {result.status === 'ready' && captions !== undefined ? (
        <section
          aria-labelledby="caption-inventory-heading"
          className="nx-card mb-16 space-y-8 p-12"
        >
          <h2 id="caption-inventory-heading" className="font-semibold">
            Caption tracks for the selected video
          </h2>
          {!selectedVideo || !captionInventory ? (
            <ErrorNote message="That video is not on this page of your library. Choose a video again." />
          ) : captionInventory.status === 'denied' ? (
            <AccessNotice what="this video's caption tracks" />
          ) : captionInventory.status === 'unavailable' ? (
            <>
              <ErrorNote message="The caption tracks could not be confirmed. Check again." />
              <a
                href={libraryHref(cursor, selectedKind, selectedStatus, selectedVideo.media.id)}
                className="nx-btn-secondary"
              >
                Retry caption list
              </a>
            </>
          ) : captionInventory.tracks.length === 0 ? (
            <p>No caption tracks have been added to this video.</p>
          ) : (
            <ul className="divide-y divide-border">
              {captionInventory.tracks.map((track) => (
                <li key={track.language} className="flex flex-wrap items-center gap-8 py-8">
                  <span className="font-medium">{track.label}</span>
                  <span className="text-sm text-text-muted">({track.language})</span>
                  <span className="text-sm text-text-muted">
                    {track.available
                      ? 'Playback link available at last check'
                      : 'No current playback link'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-text-subtle">
            This list shows tracks only; it does not play or change captions.
          </p>
          <Link href={closeCaptions} className="nx-btn-secondary">
            Close caption list
          </Link>
        </section>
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
      ) : !valid ? (
        <>
          <ErrorNote message="These library filters are not available." />
          <Link href={libraryHref(cursor)} className="nx-btn-secondary">
            Clear filters
          </Link>
        </>
      ) : matches.length === 0 ? (
        <EmptyState
          title={
            filtered && page.items.length > 0
              ? 'No matching files on this page'
              : page.nextCursor
                ? 'No files on this page'
                : cursor
                  ? 'No more files'
                  : 'No uploads yet'
          }
          body={
            filtered && page.items.length > 0
              ? 'Change or clear your filters, or check the other pages.'
              : page.nextCursor
                ? 'More files are available on the next page.'
                : cursor
                  ? 'You have reached the end of your library.'
                  : 'Upload media here, or find files from your posts, stories and profile.'
          }
          action={
            page.nextCursor ? (
              <Link
                href={libraryHref(page.nextCursor, selectedKind, selectedStatus)}
                className="nx-btn-secondary"
              >
                Older files
              </Link>
            ) : cursor ? (
              <Link
                href={libraryHref(null, selectedKind, selectedStatus)}
                className="nx-btn-secondary"
              >
                Back to the newest
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="grid gap-12 sm:grid-cols-2 lg:grid-cols-3">
            {matches.map((item) => (
              <MediaLibraryCard
                key={result.ownerId + ':' + item.media.id}
                ownerId={result.ownerId}
                item={item}
                where={usage(item)}
                captionsHref={
                  item.media.kind === 'VIDEO'
                    ? libraryHref(cursor, selectedKind, selectedStatus, item.media.id)
                    : undefined
                }
              />
            ))}
          </ul>
          <nav aria-label="Library pages" className="mt-12 flex gap-12">
            {cursor ? (
              <Link
                href={libraryHref(null, selectedKind, selectedStatus)}
                className="nx-btn-secondary"
              >
                Back to the newest
              </Link>
            ) : null}
            {page.nextCursor ? (
              <Link
                href={libraryHref(page.nextCursor, selectedKind, selectedStatus)}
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
