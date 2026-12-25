import Link from 'next/link';
import type { Metadata } from 'next';
import { videoUploadAvailable } from '@/lib/capabilities';
import { CreateStoryForm } from './CreateStoryForm';
import { MediaStoryForm } from './MediaStoryForm';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { redirect } from 'next/navigation';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('stories.addTitle') };
}

export default async function NewStoryPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string }>;
}) {
  const { type } = await searchParams;
  const media = type === 'media';
  const allowVideo = await videoUploadAvailable();
  const t = await getT();
  const viewer = await getViewer();
  if (viewer.kind !== 'signed-in' || !viewer.me.userId) redirect('/stories');

  return (
    <div className="space-y-16">
      <header className="flex items-center justify-between gap-12">
        <div>
          <h1 className="text-xl">{t('stories.addTitle')}</h1>
          <p className="mt-4 text-sm text-text-muted">{t('stories.visible24h')}</p>
        </div>
        <Link href="/stories" className="nx-btn-ghost px-12">
          {t('common.cancel')}
        </Link>
      </header>
      <nav aria-label={t('stories.storyType')} className="flex gap-8">
        <Link
          href="/stories/new"
          aria-current={media ? undefined : 'page'}
          className={media ? 'nx-btn-ghost' : 'nx-btn-secondary'}
        >
          {t('stories.text')}
        </Link>
        <Link
          href="/stories/new?type=media"
          aria-current={media ? 'page' : undefined}
          className={media ? 'nx-btn-secondary' : 'nx-btn-ghost'}
        >
          {allowVideo ? t('stories.photoOrVideo') : t('stories.photo')}
        </Link>
      </nav>
      {media ? (
        <MediaStoryForm
          key={viewer.me.userId}
          viewerId={viewer.me.userId}
          allowVideo={allowVideo}
        />
      ) : (
        <CreateStoryForm key={viewer.me.userId} viewerId={viewer.me.userId} />
      )}
    </div>
  );
}
