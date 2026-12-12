import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { StoryHighlightView, StoryView } from '@/lib/types';
import { getViewer } from '@/lib/viewer';
import { getT } from '@/i18n/server';
import { ArchiveManager } from './ArchiveManager';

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

  let initial: { items: StoryView[]; nextCursor?: string } | null = null;
  let error: string | null = null;
  try {
    const page = await api<{ items: StoryView[]; nextCursor?: string | null }>(
      '/api/v1/stories/archive?limit=30',
    );
    initial = { items: page.items, nextCursor: page.nextCursor ?? undefined };
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('stories.archive.loadError');
  }

  const highlights =
    me?.userId != null
      ? await api<StoryHighlightView[]>(`/api/v1/stories/users/${me.userId}/highlights`).catch(
          () => null,
        )
      : null;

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

      {error || !initial ? (
        <div role="alert" className="nx-card space-y-12 p-24 text-center">
          <p className="text-base text-text">{error ?? t('stories.archive.loadError')}</p>
          <Link href="/stories/archive" className="nx-btn-secondary">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <ArchiveManager
          key={me?.userId ?? 'archive-no-confirmed-viewer'}
          initialStories={initial.items}
          initialCursor={initial.nextCursor}
          initialHighlights={highlights}
          profileHref={me?.handle ? `/u/${me.handle}` : undefined}
        />
      )}
    </div>
  );
}
