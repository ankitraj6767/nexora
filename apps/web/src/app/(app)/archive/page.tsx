import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { Page, PostView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { relativeTime } from '@/lib/format';
import { removalReasonText } from '@/lib/community-removal';
import { PostBody } from '../PostBody';
import { PostMedia } from '../PostMedia';
import { ArchivedPostActions } from './ArchivedPostActions';
import { ArchiveOwnerScope } from './ArchiveOwnerScope';
import { getViewer } from '@/lib/viewer';
import { confirmedArchiveReceipt } from '@/lib/post-lifecycle-receipt';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('archive.title') };
}

/**
 * The viewer's archived posts — `GET /api/v1/posts/archived`, most recently archived first, as a cursor `Page`.
 *
 * An archived post is hidden from everybody else and missing from the author's own timeline, so this is the one
 * place it is listed. Compact rows with the words and media, a link to the post itself, and "Restore".
 */
export default async function ArchivePage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const [t, viewer] = await Promise.all([getT(), getViewer()]);
  const viewerId = viewer.kind === 'signed-in' ? viewer.me.userId : undefined;
  let page: Page<PostView> | null = null;
  let error: string | null = viewerId ? null : t('archive.loadError');
  if (viewerId)
    try {
      const query = new URLSearchParams({ limit: '20' });
      if (cursor) {
        query.set('cursor', cursor);
      }
      const received = await api<Page<PostView>>(`/api/v1/posts/archived?${query.toString()}`);
      if (
        !Array.isArray(received?.items) ||
        received.items.some(
          (post) =>
            !post ||
            !confirmedArchiveReceipt(post, post.id, viewerId, true, post.authorPage?.pageId),
        )
      )
        error = t('archive.loadError');
      else page = received;
    } catch (caught) {
      error = caught instanceof ApiError ? caught.message : t('archive.loadError');
    }

  const content = (
    <div className="space-y-16">
      <header>
        <h1 className="text-xl">{t('archive.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('archive.lead')}</p>
      </header>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/archive" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {page?.items.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('archive.empty')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('archive.emptyBody')}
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
                <p className="mb-8 text-xs text-text-muted">
                  {post.archivedAt
                    ? t('archive.archivedOn', { time: relativeTime(post.archivedAt) })
                    : null}
                </p>
                {/*
                  V1078: removed by the community's moderators. It lives in the archive because it is hidden the same
                  way, but it is not the author's to restore, so it says why and offers no Restore.
                */}
                {post.communityRemoval ? (
                  <p className="mb-8 text-xs text-warning" role="status">
                    {t('post.removedByCommunity', {
                      reason: removalReasonText(t, post.communityRemoval.reason),
                    })}
                  </p>
                ) : null}
                {post.body ? (
                  <PostBody body={post.body} entities={post.entities} linkTags={false} />
                ) : null}
                {post.media && post.media.length > 0 ? <PostMedia media={post.media} /> : null}
                <div className="mt-12 flex flex-wrap items-center justify-between gap-8">
                  <Link
                    href={`/p/${post.id}`}
                    className="nx-focusable rounded-sm text-sm text-accent-text underline"
                  >
                    {t('archive.open')}
                  </Link>
                  {post.communityRemoval || !viewerId ? null : (
                    <ArchivedPostActions
                      key={`${viewerId}:${post.id}`}
                      postId={post.id}
                      viewerId={viewerId}
                      authorPageId={post.authorPage?.pageId}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
          {page.nextCursor ? (
            <div className="flex justify-center pb-32">
              <Link
                href={`/archive?cursor=${encodeURIComponent(page.nextCursor)}`}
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
  return viewerId ? (
    <ArchiveOwnerScope key={viewerId} viewerId={viewerId}>
      {content}
    </ArchiveOwnerScope>
  ) : (
    content
  );
}
