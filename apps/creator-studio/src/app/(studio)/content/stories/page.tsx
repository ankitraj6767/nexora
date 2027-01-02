import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, EmptyState, ErrorNote, PageHeader } from '@/components/ui';
import { exactCount } from '@/lib/format';
import { readOwnStoryHistory, storyLifeState, type StoryHistoryRow } from './story-history-read';

export const metadata: Metadata = { title: 'Story history' };
const historyHref = '/content/stories';
const utcTime = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});
const audiences: Record<StoryHistoryRow['audience'], string> = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
};
const kinds: Record<StoryHistoryRow['kind'], string> = {
  TEXT: 'Text',
  PHOTO: 'Photo',
  VIDEO: 'Video',
};

function pageHref(cursor?: string | null) {
  return cursor ? historyHref + '?' + new URLSearchParams({ cursor }).toString() : historyHref;
}

function StoryRow({ story, now }: { story: StoryHistoryRow; now: number }) {
  const state = storyLifeState(story, now);
  return (
    <li className="nx-card space-y-8 p-12">
      <h3 className="font-semibold">
        {kinds[story.kind]} story · {state}
      </h3>
      <p className="text-sm text-text-muted">Original audience: {audiences[story.audience]}</p>
      {story.body !== null ? <p className="whitespace-pre-wrap break-words">{story.body}</p> : null}
      {story.kind !== 'TEXT' ? (
        <p className="text-xs text-text-subtle">Media preview is not included in this history.</p>
      ) : null}
      <dl className="flex flex-wrap gap-x-16 gap-y-4 text-sm">
        <div>
          <dt className="text-text-muted">Created (UTC)</dt>
          <dd>
            <time dateTime={story.createdAt}>{utcTime.format(new Date(story.createdAt))}</time>
          </dd>
        </div>
        <div>
          <dt className="text-text-muted">Expires (UTC)</dt>
          <dd>
            <time dateTime={story.expiresAt}>{utcTime.format(new Date(story.expiresAt))}</time>
          </dd>
        </div>
        {story.archivedAt !== null ? (
          <div>
            <dt className="text-text-muted">Archived (UTC)</dt>
            <dd>
              <time dateTime={story.archivedAt}>{utcTime.format(new Date(story.archivedAt))}</time>
            </dd>
          </div>
        ) : null}
        <div>
          <dt className="text-text-muted">Views</dt>
          <dd className="nx-num">{exactCount(story.viewCount)}</dd>
        </div>
        <div>
          <dt className="text-text-muted">Reactions</dt>
          <dd className="nx-num">{exactCount(story.reactionCount)}</dd>
        </div>
      </dl>
    </li>
  );
}

/** Own native story archive is all nondeleted stories, including the live window; metadata only. */
export default async function StoryHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const requested = (await searchParams).cursor;
  const cursor = typeof requested === 'string' ? requested : undefined;
  const result = await readOwnStoryHistory(requested);
  const now = Date.now();
  return (
    <>
      <PageHeader
        title="Story history"
        description="Your own current, expired and archived stories, newest first. This read-only history does not play or change stories."
        action={
          <div className="flex flex-wrap gap-8">
            {result.status === 'ready' ? (
              <Link href="/content/stories/new" prefetch={false} className="nx-btn-primary">
                Create text story
              </Link>
            ) : null}
            {result.status === 'ready' ? (
              <Link
                href="/content/stories/highlights"
                prefetch={false}
                className="nx-btn-secondary"
              >
                Manage highlights
              </Link>
            ) : null}
            <form action="/content" method="get">
              <button type="submit" className="nx-btn-secondary">
                Back to content
              </button>
            </form>
          </div>
        }
      />
      {result.status === 'invalid' ? (
        <div className="space-y-8">
          <ErrorNote message="This story history page is no longer available." />
          <a href={historyHref} className="nx-btn-secondary">
            Back to the newest stories
          </a>
        </div>
      ) : result.status === 'denied' ? (
        <AccessNotice what="your story history" />
      ) : result.status === 'unavailable' ? (
        <div className="space-y-8">
          <ErrorNote message="Your story history could not be confirmed." />
          <form action={historyHref} method="get">
            {cursor ? <input type="hidden" name="cursor" value={cursor} /> : null}
            <button type="submit" className="nx-btn-secondary">
              Try again
            </button>
          </form>
        </div>
      ) : (
        <>
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Stories on this page
          </h2>
          {result.items.length === 0 ? (
            <EmptyState
              title={
                cursor || result.nextCursor
                  ? 'No stories on this page'
                  : 'No stories in your history'
              }
              body={
                cursor || result.nextCursor
                  ? 'Use the navigation below to browse the history.'
                  : 'Your current stories and past nondeleted stories will appear here.'
              }
            />
          ) : (
            <ul aria-label="Your stories" className="space-y-12">
              {result.items.map((story) => (
                <StoryRow key={story.id} story={story} now={now} />
              ))}
            </ul>
          )}
          {cursor || result.nextCursor ? (
            <nav aria-label="Story history pages" className="mt-16 flex flex-wrap gap-8">
              {cursor ? (
                <a href={historyHref} className="nx-btn-ghost">
                  Back to the newest stories
                </a>
              ) : null}
              {result.nextCursor ? (
                <a href={pageHref(result.nextCursor)} className="nx-btn-secondary">
                  Older stories
                </a>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </>
  );
}
