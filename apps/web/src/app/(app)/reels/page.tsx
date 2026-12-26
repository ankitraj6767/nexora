import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { Page, ProfileView, ShortVideoView } from '@/lib/types';
import { ReelCard } from './ReelCard';
import { videoUploadAvailable } from '@/lib/capabilities';
import { brand } from '@nexora/design-tokens';
import { getT } from '@/i18n/server';
import { getCommentEditWindow, getCommentGifConfig } from '@/lib/meta';
import { reportReasons } from '../report-actions';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav.reels') };
}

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
  const [canUpload, editWindowSeconds, reportOptions, gifConfig] = await Promise.all([
    videoUploadAvailable(),
    getCommentEditWindow(),
    reportReasons(),
    getCommentGifConfig(),
  ]);
  const t = await getT();

  let page: Page<ShortVideoView> | null = null;
  let error: string | null = null;
  let viewerId: string | undefined;

  try {
    const query = new URLSearchParams({ limit: '12' });
    if (cursor) query.set('cursor', cursor);
    [page, viewerId] = await Promise.all([
      api<Page<ShortVideoView>>(`/api/v1/shortvideos/feed?${query.toString()}`),
      // Only to show "Edit" on the viewer's own reels; a failure here costs the link, not the page.
      api<ProfileView>('/api/v1/users/me').then(
        (me) => me.userId,
        () => undefined,
      ),
    ]);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('reels.loadError');
  }

  return (
    <div className="space-y-16">
      <header className="flex flex-wrap items-end justify-between gap-12">
        <div>
          <h1 className="text-xl">{t('nav.reels')}</h1>
          <p className="mt-4 text-sm text-text-muted">{t('reels.lead', { brand: brand.name })}</p>
        </div>
        {canUpload ? (
          <Link href="/reels/new" className="nx-btn-primary">
            {t('reels.newReel')}
          </Link>
        ) : null}
      </header>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/reels" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {page?.items.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('reels.noneYet')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('reels.noneYetBody', { brand: brand.name })}
          </p>
        </div>
      ) : null}

      {page && page.items.length > 0 ? (
        <>
          <ul className="grid gap-16 sm:grid-cols-2">
            {page.items.map((video) => (
              <li key={video.id}>
                <ReelCard
                  video={video}
                  viewerId={viewerId}
                  editWindowSeconds={editWindowSeconds}
                  gifConfig={gifConfig}
                  reportOptions={reportOptions}
                />
              </li>
            ))}
          </ul>

          {page.nextCursor ? (
            <div className="flex justify-center pb-32">
              <Link
                href={`/reels?cursor=${encodeURIComponent(page.nextCursor)}`}
                className="nx-btn-secondary"
              >
                {t('reels.showMore')}
              </Link>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
