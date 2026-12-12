import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { absoluteTime } from '@/lib/format';
import type { PostView } from '@/lib/types';
import { getViewer } from '@/lib/viewer';
import { getFormatLocale, getT } from '@/i18n/server';

const PATH = '/communities/pending';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PendingPost = Pick<PostView, 'id' | 'body' | 'createdAt' | 'pendingReviewUnavailable'>;

function isOwnPendingPost(value: unknown, ownerId: string): value is PendingPost {
  if (typeof value !== 'object' || value === null) return false;
  const post = value as Partial<PostView>;
  return (
    post.isOwn === true &&
    post.authorId === ownerId &&
    post.state === 'PENDING_APPROVAL' &&
    post.pendingApproval === true &&
    typeof post.id === 'string' &&
    UUID.test(post.id) &&
    typeof post.communityId === 'string' &&
    UUID.test(post.communityId) &&
    typeof post.createdAt === 'string' &&
    Number.isFinite(Date.parse(post.createdAt)) &&
    (post.body === undefined || typeof post.body === 'string') &&
    (post.pendingReviewUnavailable === undefined ||
      typeof post.pendingReviewUnavailable === 'boolean')
  );
}

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('communities.pendingPosts.title') };
}

export default async function PendingCommunityPostsPage() {
  const [viewer, t, locale] = await Promise.all([getViewer(), getT(), getFormatLocale()]);
  if (viewer.kind === 'anonymous') redirect('/login');
  if (viewer.kind === 'expired') redirect('/session/expired');

  // The existing first-party read is bound by the API to the caller, not to a supplied community
  // or author. It returns a bounded bare list (not a cursor). Do not interpret a disappeared row
  // or an empty list as a decision about an individual post.
  const ownerId = viewer.me.userId;
  let posts: PendingPost[] | null = null;
  let retry = false;
  if (typeof ownerId === 'string' && UUID.test(ownerId)) {
    try {
      const response = await api<unknown>('/api/v1/posts/mine/pending?limit=25', { noRetry: true });
      if (Array.isArray(response)) {
        const rows: unknown[] = response;
        if (rows.every((row): row is PendingPost => isOwnPendingPost(row, ownerId))) posts = rows;
      }
    } catch (error) {
      retry =
        error instanceof TypeError ||
        (error instanceof ApiError && (error.status === 503 || error.status === 504));
    }
  }

  return (
    <div className="space-y-16">
      <header>
        <Link href="/communities" prefetch={false} className="nx-btn-secondary">
          {t('nav.communities')}
        </Link>
        <h1 className="mt-12 text-xl">{t('communities.pendingPosts.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('communities.pendingPosts.lead')}</p>
      </header>
      {posts === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p>{t('communities.pendingPosts.unavailable')}</p>
          {retry ? (
            <a href={PATH} className="nx-btn-secondary mt-12">
              {t('common.retry')}
            </a>
          ) : null}
        </div>
      ) : posts.length === 0 ? (
        <p className="nx-card p-24 text-center">{t('communities.pendingPosts.empty')}</p>
      ) : (
        <ul className="space-y-12">
          {posts.map((post) => (
            <li key={post.id} className="nx-card space-y-6 p-16">
              <time dateTime={post.createdAt} className="text-xs text-text-muted">
                {absoluteTime(post.createdAt, locale)}
              </time>
              <p className="whitespace-pre-wrap break-words">
                {post.body?.trim() ? post.body : t('communities.pendingPosts.noText')}
              </p>
              <p className="text-xs text-warning">
                {post.pendingReviewUnavailable
                  ? t('post.pendingReviewUnavailable')
                  : t('post.pendingApproval')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
