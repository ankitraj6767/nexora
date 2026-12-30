import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import type { Page, ShortVideoView } from '@/lib/types';
import { compactCount, relativeTime } from '@/lib/format';
import { getT } from '@/i18n/server';

const PAGE_SIZE = 18;

/** The still for a tile: the author's chosen cover, else the video's own poster frame. */
function posterOf(video: ShortVideoView): string | undefined {
  const cover = video.cover?.renditions ?? [];
  const fromCover =
    cover.find((rendition) => rendition.variant === 'SMALL')?.url ??
    cover.find((rendition) => rendition.variant === 'THUMB')?.url ??
    cover.find((rendition) => rendition.variant === 'MEDIUM')?.url;
  return (
    fromCover ?? video.media.renditions?.find((rendition) => rendition.variant === 'POSTER')?.url
  );
}

/**
 * A profile's Reels tab: the creator's short videos as a grid — `GET /shortvideos/users/{userId}`, newest first,
 * paged by the server's cursor in `?tab=reels&cursor=`.
 *
 * Each tile is the cover (or poster frame) with the view count, and opens the reel's companion post, where it plays
 * with its comments. What the grid contains is the server's decision: every reel passes the same gate as its
 * companion post, so an archived or audience-restricted reel never reaches a reader who may not see it. An empty
 * grid is therefore worded as "none you can see", not as a claim about the creator.
 *
 * The endpoint answers only for an account, so a signed-out reader gets a sign-in prompt, as on Communities.
 */
export async function ProfileReels({
  userId,
  handle,
  anonymous,
  cursor,
}: {
  userId: string;
  handle: string;
  anonymous: boolean;
  cursor?: string;
}) {
  const t = await getT();
  const selfHref = `/u/${handle}?tab=reels`;
  if (anonymous) {
    return (
      <div className="nx-card p-32 text-center">
        <p className="mx-auto max-w-prose text-sm text-text-muted">
          {t('reels.profileSignIn', { handle })}
        </p>
        <Link href="/login" className="nx-btn-primary mt-16">
          {t('profile.communities.signInAction')}
        </Link>
      </div>
    );
  }

  let page: Page<ShortVideoView> | null = null;
  let error: string | null = null;
  try {
    const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (cursor) {
      query.set('cursor', cursor);
    }
    page = await api<Page<ShortVideoView>>(
      `/api/v1/shortvideos/users/${userId}?${query.toString()}`,
    );
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('reels.profileLoadError');
  }

  if (error !== null || page === null) {
    return (
      <div role="alert" className="nx-card p-24 text-center">
        <p className="text-base text-text">{error ?? t('reels.profileLoadError')}</p>
        <Link href={selfHref} className="nx-btn-secondary mt-16">
          {t('common.retry')}
        </Link>
      </div>
    );
  }

  if (page.items.length === 0 && !page.nextCursor) {
    return (
      <div className="nx-card p-32 text-center">
        <p className="text-sm text-text-muted">{t('reels.profileEmpty')}</p>
      </div>
    );
  }

  return (
    <>
      {page.items.length > 0 ? (
        <ul className="grid grid-cols-3 gap-4">
          {page.items.map((video) => {
            const poster = posterOf(video);
            const label = video.caption?.trim()
              ? t('reels.gridItem', { caption: video.caption.trim().slice(0, 80) })
              : t('reels.gridItemUntitled', { time: relativeTime(video.createdAt) });
            return (
              <li key={video.id}>
                <Link
                  href={`/p/${video.postId}`}
                  aria-label={label}
                  className="nx-focusable relative block aspect-[9/16] overflow-hidden rounded-md bg-surface-sunken"
                >
                  {poster ? (
                    // A signed rendition URL from our own storage; next/image would re-sign nothing and cache badly.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={poster}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : null}
                  <span
                    aria-hidden="true"
                    className="absolute bottom-4 start-4 rounded-sm bg-surface/90 px-4 text-2xs font-semibold text-text"
                  >
                    ▶ {compactCount(video.viewCount)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {page.nextCursor ? (
        <div className="flex justify-center py-24">
          <Link
            href={`${selfHref}&cursor=${encodeURIComponent(page.nextCursor)}`}
            className="nx-btn-secondary"
          >
            {t('reels.showMore')}
          </Link>
        </div>
      ) : null}
    </>
  );
}
