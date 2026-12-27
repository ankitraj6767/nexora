import Link from 'next/link';
import type { Metadata } from 'next';
import { storyArchiveOwner } from '@/lib/story-archive-receipt';
import { readOwnStoryArchive, readOwnHighlights } from './story-archive-reads';
import { getViewer } from '@/lib/viewer';
import { getT } from '@/i18n/server';
import { ArchiveManager } from './ArchiveManager';

// Retry is a fresh current-owner document, not cached same-route Flight.
const CURRENT_ARCHIVE = '/stories/archive';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('stories.archive.title') };
}

/**
 * The caller's own story archive, newest first, and where highlights are made and arranged.
 *
 * `GET /stories/archive` has no parameter for whose archive to read, so this page can only ever show the
 * caller's own. The first page is rendered on the server; further pages load through the cursor.
 */
export default async function StoryArchivePage() {
  const [t, viewer] = await Promise.all([getT(), getViewer()]);
  const me = viewer.kind === 'signed-in' ? viewer.me : null;

  const owner = me?.userId;
  const [archive, highlights] = storyArchiveOwner(owner)
    ? await Promise.all([readOwnStoryArchive(owner), readOwnHighlights(owner)])
    : [null, null];
  const ready =
    archive?.kind === 'ready' && archive.owner === owner && highlights?.kind !== 'retired';

  return (
    <div className="space-y-16">
      <header className="flex flex-wrap items-center justify-between gap-12">
        <div>
          <h1 className="text-xl">{t('stories.archive.title')}</h1>
          <p className="mt-4 text-sm text-text-muted">{t('stories.archive.lead')}</p>
        </div>
        <Link href="/stories" className="nx-btn-ghost px-12 text-sm">
          {t('stories.backToStories')}
        </Link>
      </header>

      {!ready || !owner ? (
        <div role="alert" className="nx-card space-y-12 p-24 text-center">
          <p className="text-base text-text">{t('stories.archive.loadError')}</p>
          <a href={CURRENT_ARCHIVE} className="nx-btn-secondary">
            {t('common.retry')}
          </a>
        </div>
      ) : (
        <ArchiveManager
          key={owner}
          ownerId={owner}
          initialStories={archive.value.items}
          initialCursor={archive.value.nextCursor ?? undefined}
          initialHighlights={
            highlights?.kind === 'ready' && highlights.owner === owner ? highlights.value : null
          }
          profileHref={me?.handle ? `/u/${me.handle}` : undefined}
        />
      )}
    </div>
  );
}
