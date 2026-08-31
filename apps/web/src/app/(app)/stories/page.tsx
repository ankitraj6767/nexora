import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import type { StoryTrayEntry } from '@/lib/types';
import { Avatar } from '../Avatar';

export const metadata: Metadata = { title: 'Stories' };

/**
 * The story tray, grouped by author.
 *
 * The server groups and orders (unwatched first, then most recent), so this renders rows rather than
 * frames — tapping a face opens that author's frames. An unwatched ring is drawn from
 * `unwatchedCount`, which is the viewer's own fact.
 */
export default async function StoriesPage() {
  let tray: StoryTrayEntry[] = [];
  let error: string | null = null;

  try {
    tray = await api<StoryTrayEntry[]>('/api/v1/stories/tray');
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : 'We could not load stories.';
  }

  return (
    <div className="space-y-16">
      <header className="flex items-center justify-between gap-12">
        <div>
          <h1 className="text-xl">Stories</h1>
          <p className="mt-4 text-sm text-text-muted">They disappear after 24 hours.</p>
        </div>
        <Link href="/stories/new" className="nx-btn-primary">
          Add story
        </Link>
      </header>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
        </div>
      ) : null}

      {!error && tray.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">No stories right now</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            When people you follow post a story, it appears here. Add one of your own to get
            started.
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
                  {entry.isSelf ? 'Your story' : entry.authorDisplayName}
                </span>
                <span className="text-2xs text-text-subtle">{relativeTime(entry.newestAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
