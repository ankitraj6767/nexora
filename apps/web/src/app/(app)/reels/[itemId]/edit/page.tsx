import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { ProfileView, ShortVideoView } from '@/lib/types';
import { NOINDEX } from '@/lib/seo';
import { getT } from '@/i18n/server';
import { EditReelForm } from './EditReelForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('reels.editTitle'), robots: NOINDEX };
}

/**
 * Editing one's own reel: caption, the video's alt text, and delete.
 *
 * The page only renders for the author. That is a convenience, not the control: `PATCH /posts/{id}`, the alt-text
 * route and `DELETE /shortvideos/{id}` each check ownership, so a stranger reaching this URL with a guessed id is
 * refused there too. A reel that does not exist, or that the viewer may not see, is a 404 either way.
 */
export default async function EditReelPage({ params }: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await params;
  const t = await getT();

  let video: ShortVideoView;
  let me: ProfileView;
  try {
    [video, me] = await Promise.all([
      api<ShortVideoView>(`/api/v1/shortvideos/${encodeURIComponent(itemId)}`),
      api<ProfileView>('/api/v1/users/me'),
    ]);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
      notFound();
    }
    throw error;
  }
  if (
    !me.userId ||
    video.id !== itemId ||
    video.authorId !== me.userId ||
    !video.media?.id ||
    video.media.kind !== 'VIDEO'
  ) {
    notFound();
  }

  return (
    <section aria-labelledby="edit-reel-heading" className="mx-auto max-w-feed space-y-16">
      <div className="flex items-center gap-12">
        <Link href="/reels" className="nx-btn-ghost px-8" aria-label={t('reels.backToReels')}>
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ←
          </span>
        </Link>
        <h1 id="edit-reel-heading" className="text-xl">
          {t('reels.editTitle')}
        </h1>
      </div>
      <p className="text-sm text-text-muted">{t('reels.editLead')}</p>
      <EditReelForm
        key={`${me.userId}:${video.id}`}
        itemId={video.id}
        expectedViewerId={me.userId}
        ownerHandle={me.handle ?? video.authorHandle}
        postId={video.postId}
        caption={video.caption ?? ''}
        mediaId={video.media.id}
        altText={video.media?.altText ?? ''}
      />
    </section>
  );
}
