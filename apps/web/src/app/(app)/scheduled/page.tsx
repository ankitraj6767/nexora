import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { Page, PostView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { PostBody } from '../PostBody';
import { ScheduledPostActions } from './ScheduledPostActions';
import { readScheduledStatus } from './read-status';
import { scheduledListHref } from './status-path';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('scheduled.title') };
}

/**
 * The viewer's scheduled posts — `GET /api/v1/posts/scheduled`, soonest first, as a cursor `Page`.
 *
 * Readable with `posts:post:read` rather than the scheduling permission, deliberately: an account that has lost
 * the creator role must still be able to see, publish or delete what is queued under its name. So this page is
 * reachable by everybody and is simply empty for an account that never scheduled anything.
 *
 * Rendered as compact rows rather than `PostCard`s: a scheduled post has no reactions, comments or shares yet, and
 * a card full of zeroes and dead controls would describe a post that does not exist to anybody else.
 */
export default async function ScheduledPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string; status?: string | string[] }>;
}) {
  const { cursor, status } = await searchParams;
  const t = await getT();

  // Check mode is read-only and independent of the list. Never fetch a queue to infer an outcome.
  if (status !== undefined) {
    const checked = await readScheduledStatus(status);
    const message = {
      scheduled: 'scheduled.statusScheduled',
      published: 'scheduled.statusPublished',
      unavailable: 'scheduled.statusUnavailable',
      unconfirmed: 'scheduled.statusUnconfirmed',
    } as const;
    return (
      <div className="space-y-16">
        <header>
          <h1 className="text-xl">{t('scheduled.statusTitle')}</h1>
          <p className="mt-4 text-sm text-text-muted">{t('scheduled.statusLead')}</p>
        </header>
        <p role="status" className="nx-card p-16 text-text">
          {t(message[checked])}
        </p>
        <Link href={scheduledListHref(cursor)} prefetch={false} className="nx-btn-secondary">
          {t('scheduled.title')}
        </Link>
      </div>
    );
  }

  let page: Page<PostView> | null = null;
  let error: string | null = null;
  try {
    const query = new URLSearchParams({ limit: '20' });
    if (cursor) {
      query.set('cursor', cursor);
    }
    page = await api<Page<PostView>>(`/api/v1/posts/scheduled?${query.toString()}`);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('scheduled.loadError');
  }

  return (
    <div className="space-y-16">
      <header>
        <h1 className="text-xl">{t('scheduled.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('scheduled.lead')}</p>
      </header>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/scheduled" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {page?.items.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('scheduled.empty')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('scheduled.emptyBody')}
          </p>
          <Link href="/feed" className="nx-btn-secondary mt-16">
            {t('errors.goToFeed')}
          </Link>
        </div>
      ) : null}

      {page && page.items.length > 0 ? (
        <>
          <ul className="space-y-12">
            {page.items.map((post) => (
              <li key={post.id} className="nx-card p-16">
                {post.body ? (
                  <PostBody body={post.body} entities={post.entities} linkTags={false} />
                ) : (
                  <p className="text-sm italic text-text-muted">{t('scheduled.noText')}</p>
                )}
                {post.media && post.media.length > 0 ? (
                  <p className="mt-8 text-xs text-text-muted">
                    {t('scheduled.attachments', { count: post.media.length })}
                  </p>
                ) : null}
                <ScheduledPostActions
                  postId={post.id}
                  scheduledFor={post.scheduledFor}
                  cursor={cursor}
                />
              </li>
            ))}
          </ul>

          {page.nextCursor ? (
            <div className="flex justify-center pb-32">
              <Link
                href={`/scheduled?cursor=${encodeURIComponent(page.nextCursor)}`}
                className="nx-btn-secondary"
              >
                {t('common.more')}
              </Link>
            </div>
          ) : (
            <p className="pb-32 text-center text-sm text-text-muted">{t('common.endOfList')}</p>
          )}
        </>
      ) : null}
    </div>
  );
}
