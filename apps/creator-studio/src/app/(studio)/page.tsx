import type { Metadata } from 'next';
import Link from 'next/link';
import { api, apiOrForbidden } from '@/lib/api';
import { compactCount, shortDate } from '@/lib/format';
import { PageHeader, StatTile, VerifiedBadge } from '@/components/ui';
import type { Page, PageView, PostView, ProfileView } from '@/lib/types';

export const metadata: Metadata = { title: 'Overview' };

/**
 * The studio landing page.
 *
 * Three reads, each degrading independently: the profile (which the shell already proved is
 * reachable), the creator's own recent posts, and the pages they administer. A recent-engagement
 * summary is computed from the posts the API already returns rather than a separate analytics call —
 * `GET /posts/mine` carries `reactionCount`, `commentCount` and `shareCount` on every row, so the
 * numbers here are the same ones a viewer would count, not an estimate.
 */
export default async function OverviewPage() {
  const me = await api<ProfileView>('/api/v1/users/me');

  // Recent posts. `/posts/mine` returns a bare array (newest first), not a Page envelope.
  const recent = (await apiOrForbidden<PostView[]>('/api/v1/posts/mine?limit=20')) ?? [];

  // Pages the creator holds a role on. This is a Page<PageView> envelope.
  const pages = (await apiOrForbidden<Page<PageView>>('/api/v1/pages/mine?limit=50'))?.items ?? [];

  const engagement = recent.reduce(
    (acc, post) => {
      acc.reactions += post.reactionCount;
      acc.comments += post.commentCount;
      acc.shares += post.shareCount;
      return acc;
    },
    { reactions: 0, comments: 0, shares: 0 },
  );

  const pageFollowers = pages.reduce((sum, page) => sum + page.followerCount, 0);

  return (
    <>
      <PageHeader
        title={me.displayName ? `Hello, ${me.displayName}` : 'Overview'}
        description="A snapshot of your presence, recent content and pages."
      />

      {/* Identity summary */}
      <section className="nx-card mb-24 flex flex-wrap items-center gap-16 p-16">
        <div className="min-w-0">
          <div className="flex items-center gap-8">
            <span className="truncate text-lg font-semibold text-text">
              {me.displayName ?? me.handle ?? 'Your account'}
            </span>
            {me.verified ? <VerifiedBadge /> : null}
          </div>
          {me.handle ? <div className="text-sm text-text-muted">@{me.handle}</div> : null}
          {me.joinedAt ? (
            <div className="mt-4 text-xs text-text-subtle">Joined {shortDate(me.joinedAt)}</div>
          ) : null}
        </div>
        <dl className="ml-auto flex gap-24 text-sm">
          <div>
            <dt className="text-text-subtle">Followers</dt>
            <dd className="nx-num text-lg font-semibold text-text">
              {me.followerCount != null ? compactCount(Number(me.followerCount)) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-text-subtle">Following</dt>
            <dd className="nx-num text-lg font-semibold text-text">
              {me.followingCount != null ? compactCount(Number(me.followingCount)) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-text-subtle">Friends</dt>
            <dd className="nx-num text-lg font-semibold text-text">
              {me.friendCount != null ? compactCount(Number(me.friendCount)) : '—'}
            </dd>
          </div>
        </dl>
      </section>

      {/* Recent engagement, computed from the returned posts */}
      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Recent engagement
        <span className="ml-8 font-normal normal-case tracking-normal text-text-subtle">
          across your last {recent.length} {recent.length === 1 ? 'post' : 'posts'}
        </span>
      </h2>
      <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={recent.length} label="Posts counted" />
        <StatTile value={engagement.reactions} label="Reactions" />
        <StatTile value={engagement.comments} label="Comments" />
        <StatTile value={engagement.shares} label="Shares" />
      </div>

      {/* Pages summary */}
      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">Pages</h2>
      <div className="mb-12 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={pages.length} label="Pages you manage" />
        <StatTile value={pageFollowers} label="Total page followers" />
      </div>
      <div className="flex gap-12">
        <Link href="/content" className="nx-btn-secondary">
          Manage content
        </Link>
        <Link href="/pages" className="nx-btn-secondary">
          Manage pages
        </Link>
      </div>
    </>
  );
}
