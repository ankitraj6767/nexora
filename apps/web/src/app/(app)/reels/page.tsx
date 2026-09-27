import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { Page, ShortVideoView } from '@/lib/types';
import { ReelCard } from './ReelCard';
import { videoUploadAvailable } from '@/lib/capabilities';

export const metadata: Metadata = { title: 'Reels' };

/**
 * The short-video surface: public videos, newest first.
 *
 * Honestly not personalised — the server names it that way too, because ranking it needs watch
 * telemetry the module has only just begun collecting. Recommendations take over when there is enough
 * data; until then this is a chronological wall, not a pretend "for you".
 */
export default async function ReelsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const canUpload = await videoUploadAvailable();

  let page: Page<ShortVideoView> | null = null;
  let error: string | null = null;

  try {
    const query = new URLSearchParams({ limit: '12' });
    if (cursor) query.set('cursor', cursor);
    page = await api<Page<ShortVideoView>>(`/api/v1/shortvideos/feed?${query.toString()}`);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : 'We could not load reels.';
  }

  return (
    <div className="space-y-16">
      <header className="flex flex-wrap items-end justify-between gap-12">
        <div>
          <h1 className="text-xl">Reels</h1>
          <p className="mt-4 text-sm text-text-muted">
            Short videos from across Nexora, newest first.
          </p>
        </div>
        {canUpload ? (
          <Link href="/reels/new" className="nx-btn-primary">
            New reel
          </Link>
        ) : null}
      </header>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/reels" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : null}

      {page && page.items.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">No reels yet</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            Short videos published to Nexora will appear here.
          </p>
        </div>
      ) : null}

      {page && page.items.length > 0 ? (
        <>
          <ul className="grid gap-16 sm:grid-cols-2">
            {page.items.map((video) => (
              <li key={video.id}>
                <ReelCard video={video} />
              </li>
            ))}
          </ul>

          {page.nextCursor ? (
            <div className="flex justify-center pb-32">
              <Link
                href={`/reels?cursor=${encodeURIComponent(page.nextCursor)}`}
                className="nx-btn-secondary"
              >
                Show more
              </Link>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
