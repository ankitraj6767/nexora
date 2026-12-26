import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { StoryView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { reportReasons } from '@/app/(app)/report-actions';
import { StoryViewer } from './StoryViewer';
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

  let frames: StoryView[];
  try {
    frames = await api<StoryView[]>(`/api/v1/stories/users/${encodeURIComponent(userId)}`);
  } catch (caught) {
    if (caught instanceof ApiError && (caught.status === 404 || caught.status === 410)) {
      notFound();
    }
    throw caught;
  }

  if (frames.length === 0) {
    notFound();
  }
  const t = await getT();

  const [viewer, reportOptions] = await Promise.all([
    getViewer().catch(() => null),
    reportReasons(),
  ]);
  const viewerId = viewer?.kind === 'signed-in' ? viewer.me.userId : undefined;
  return (
    <div className="space-y-16">
      <StoryViewer frames={frames} viewerId={viewerId} reportOptions={reportOptions} />
      <div className="text-center">
        <Link href="/stories" className="nx-btn-ghost px-12 text-sm">
          {t('stories.backToStories')}
        </Link>
      </div>
    </div>
  );
}
