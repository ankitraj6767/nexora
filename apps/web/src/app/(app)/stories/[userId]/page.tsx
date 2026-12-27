import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { reportReasons } from '@/app/(app)/report-actions';
import { StoryViewer } from './StoryViewer';
import { readStoryAuthor } from '../story-route-reads';
import { StoryRouteScope } from '../StoryRouteScope';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('stories.story') };
}

/**
 * One author's live stories, in the order they are watched (oldest first).
 *
 * A 404 covers both "no live stories" and "not visible to you", which the API keeps indistinguishable
 * on purpose. Stories are session-only — there is no anonymous view — so this always renders behind
 * the app shell's gate.
 */
export default async function StoryAuthorPage({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;

  const receipt = await readStoryAuthor(userId);
  if (receipt.kind === 'hidden') notFound();
  if (receipt.kind !== 'ready') throw new Error('Current story set unavailable');
  const frames = receipt.value;
  if (frames.length === 0) notFound();
  const t = await getT();
  const reportOptions = await reportReasons();
  const viewerId = receipt.viewerId;
  return (
    <StoryRouteScope owner={viewerId}>
      <div className="space-y-16">
        <StoryViewer frames={frames} viewerId={viewerId} reportOptions={reportOptions} />
        <div className="text-center">
          <Link href="/stories" className="nx-btn-ghost px-12 text-sm">
            {t('stories.backToStories')}
          </Link>
        </div>
      </div>
    </StoryRouteScope>
  );
}
