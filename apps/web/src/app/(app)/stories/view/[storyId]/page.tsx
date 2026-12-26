import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { StoryView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { reportReasons } from '@/app/(app)/report-actions';
import { StoryViewer } from '../../[userId]/StoryViewer';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('stories.story') };
}

/**
 * One story by id — where "Replied to your story" in a conversation, and a mention notification, lead.
 *
 * `GET /stories/{id}` answers 410 for a story that ran out and 404 for one that was never visible to this
 * viewer. Both render the same honest "no longer available" state here rather than a crash, because a link in a
 * week-old conversation pointing at an expired story is the ordinary case. The author can always read their own.
 */
export default async function StoryByIdPage({ params }: { params: Promise<{ storyId: string }> }) {
  const { storyId } = await params;
  const t = await getT();

  let story: StoryView | null = null;
  let unavailable = false;
  try {
    story = await api<StoryView>(`/api/v1/stories/${encodeURIComponent(storyId)}`);
  } catch (caught) {
    if (
      caught instanceof ApiError &&
      (caught.status === 404 || caught.status === 410 || caught.status === 400)
    ) {
      unavailable = true;
    } else {
      throw caught;
    }
  }

  if (unavailable || !story) {
    return (
      <div className="nx-card space-y-12 p-32 text-center">
        <h1 className="text-lg">{t('stories.unavailableTitle')}</h1>
        <p className="mx-auto max-w-prose text-sm text-text-muted">
          {t('stories.unavailableBody')}
        </p>
        <Link href="/stories" className="nx-btn-secondary">
          {t('stories.backToStories')}
        </Link>
      </div>
    );
  }

  const [viewer, reportOptions] = await Promise.all([
    getViewer().catch(() => null),
    reportReasons(),
  ]);
  const viewerId = viewer?.kind === 'signed-in' ? viewer.me.userId : undefined;
  return (
    <div className="space-y-16">
      <StoryViewer frames={[story]} viewerId={viewerId} reportOptions={reportOptions} />
      <div className="text-center">
        <Link href="/stories" className="nx-btn-ghost px-12 text-sm">
          {t('stories.backToStories')}
        </Link>
      </div>
    </div>
  );
}
