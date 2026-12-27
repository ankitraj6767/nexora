import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { reportReasons } from '@/app/(app)/report-actions';
import { StoryViewer } from '../../[userId]/StoryViewer';
import { readStoryHighlight } from '../../story-route-reads';
import { StoryRouteScope } from '../../StoryRouteScope';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('stories.highlights.title') };
}

/**
 * One highlight, played through the same viewer as a day's stories.
 *
 * Every frame was re-gated by the server on this read — the highlight's audience, the story's own audience,
 * blocks and labels — so what arrives is exactly what this viewer may see. A 404 covers "no such highlight" and
 * "nothing in it for you", which the API keeps indistinguishable on purpose.
 */
export default async function HighlightPage({
  params,
}: {
  params: Promise<{ highlightId: string }>;
}) {
  const { highlightId } = await params;
  const t = await getT();

  const receipt = await readStoryHighlight(highlightId);
  if (receipt.kind === 'hidden') notFound();
  if (receipt.kind !== 'ready') throw new Error('Current highlight unavailable');
  const { value: detail, viewerId } = receipt;
  const handle = detail.stories[0]?.authorHandle;
  const exitHref = handle ? `/u/${encodeURIComponent(handle)}` : '/stories';

  if (detail.stories.length === 0) {
    // Only the owner can reach an empty highlight; everybody else got a 404 above.
    return (
      <StoryRouteScope owner={viewerId}>
        <div className="nx-card space-y-12 p-32 text-center">
          <h1 className="text-lg">{detail.highlight.title}</h1>
          <p className="mx-auto max-w-prose text-sm text-text-muted">
            {t('stories.highlights.emptyOwn')}
          </p>
          <Link href="/stories/archive" className="nx-btn-secondary">
            {t('stories.archive.title')}
          </Link>
        </div>
      </StoryRouteScope>
    );
  }

  const reportOptions = await reportReasons();
  return (
    <StoryRouteScope owner={viewerId}>
      <div className="space-y-16">
        <StoryViewer
          frames={detail.stories}
          viewerId={viewerId}
          reportOptions={reportOptions}
          exitHref={exitHref}
          heading={detail.highlight.title}
        />
        <div className="text-center">
          <Link href={exitHref} className="nx-btn-ghost px-12 text-sm">
            {t('stories.highlights.back')}
          </Link>
        </div>
      </div>
    </StoryRouteScope>
  );
}
