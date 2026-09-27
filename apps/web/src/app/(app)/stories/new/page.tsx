import Link from 'next/link';
import type { Metadata } from 'next';
import { videoUploadAvailable } from '@/lib/capabilities';
import { CreateStoryForm } from './CreateStoryForm';
import { MediaStoryForm } from './MediaStoryForm';

export const metadata: Metadata = { title: 'Add to your story' };

export default async function NewStoryPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string }>;
}) {
  const { type } = await searchParams;
  const media = type === 'media';
  const allowVideo = await videoUploadAvailable();

  return (
    <div className="space-y-16">
      <header className="flex items-center justify-between gap-12">
        <div>
          <h1 className="text-xl">Add to your story</h1>
          <p className="mt-4 text-sm text-text-muted">Visible for 24 hours.</p>
        </div>
        <Link href="/stories" className="nx-btn-ghost px-12">
          Cancel
        </Link>
      </header>
      <nav aria-label="Story type" className="flex gap-8">
        <Link
          href="/stories/new"
          aria-current={media ? undefined : 'page'}
          className={media ? 'nx-btn-ghost' : 'nx-btn-secondary'}
        >
          Text
        </Link>
        <Link
          href="/stories/new?type=media"
          aria-current={media ? 'page' : undefined}
          className={media ? 'nx-btn-secondary' : 'nx-btn-ghost'}
        >
          {allowVideo ? 'Photo or video' : 'Photo'}
        </Link>
      </nav>
      {media ? <MediaStoryForm allowVideo={allowVideo} /> : <CreateStoryForm />}
    </div>
  );
}
