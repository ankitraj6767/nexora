import Link from 'next/link';
import type { Metadata } from 'next';
import { relativeTime } from '@/lib/format';
import { getT } from '@/i18n/server';
import { Avatar } from '../Avatar';
import { readStoryTray } from './story-route-reads';
import { StoryRouteScope } from './StoryRouteScope';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav.stories') };
}

/**
 * The story tray, grouped by author.
 *
 * The server groups and orders (unwatched first, then most recent), so this renders rows rather than
 * frames — tapping a face opens that author's frames. An unwatched ring is drawn from
 * `unwatchedCount`, which is the viewer's own fact.
 */
export default async function StoriesPage() {
  const t = await getT();
  const receipt = await readStoryTray();
  if (receipt.kind !== 'ready')
    return (
      <section role="alert" className="nx-card space-y-12 p-24 text-center">
        <p>{t('stories.loadError')}</p>
        {/* A fresh document read deliberately retires the previous route payload. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/stories" className="nx-btn-secondary">
          {t('common.retry')}
        </a>
      </section>
    );
  const tray = receipt.value;

  return (
    <StoryRouteScope owner={receipt.viewerId}>
      <div className="space-y-16">
        <header className="flex items-center justify-between gap-12">
          <div>
            <h1 className="text-xl">{t('nav.stories')}</h1>
            <p className="mt-4 text-sm text-text-muted">{t('stories.lead')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-8">
            <Link href="/stories/archive" className="nx-btn-secondary">
              {t('stories.archive.title')}
            </Link>
            <Link href="/stories/new" className="nx-btn-primary">
              {t('stories.addStory')}
            </Link>
          </div>
        </header>

        {tray.length === 0 ? (
          <div className="nx-card p-32 text-center">
            <h2 className="text-lg">{t('stories.emptyTitle')}</h2>
            <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
              {t('stories.emptyBody')}
            </p>
          </div>
        ) : null}

        {tray.length > 0 ? (
          <ul className="grid grid-cols-3 gap-12 sm:grid-cols-4">
            {tray.map((entry) => (
              <li key={entry.authorId}>
                <Link
                  href={`/stories/${entry.authorId}`}
                  className="nx-focusable flex flex-col items-center gap-6 rounded-lg p-8 text-center hover:bg-surface-hover"
                >
                  <span
                    className={`rounded-full p-2 ${
                      entry.unwatchedCount === 0 ? 'ring-2 ring-border' : 'ring-2 ring-accent'
                    }`}
                  >
                    <Avatar displayName={entry.authorDisplayName} size="lg" />
                  </span>
                  <span className="w-full truncate text-xs font-medium text-text">
                    {entry.isSelf ? t('stories.yourStory') : entry.authorDisplayName}
                  </span>
                  <span className="text-2xs text-text-subtle">{relativeTime(entry.newestAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </StoryRouteScope>
  );
}
