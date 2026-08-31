import type { Metadata } from 'next';
import Link from 'next/link';
import { api, apiOrForbidden } from '@/lib/api';
import { compactCount, relativeTime } from '@/lib/format';
import { PageHeader, EmptyState } from '@/components/ui';
import { Composer } from './Composer';
import { PostActions } from './PostActions';
import type { MetaConfig, PostView } from '@/lib/types';

export const metadata: Metadata = { title: 'Content' };

const AUDIENCE_LABEL: Record<string, string> = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
  CUSTOM: 'Custom',
};

/**
 * The content library: compose a post, and see the ones already published with how each performed.
 *
 * The engagement numbers come straight off `PostView` — the same counts the API hands every reader —
 * so there is no separate analytics call and no risk of the two disagreeing. Posts held for a
 * community's approval are shown in their own section so an author can tell "under review" from "lost",
 * which is the honest distinction the API's `pendingApproval` flag exists to draw.
 */
export default async function ContentPage() {
  // The composer needs the server's real character limit to count against.
  const config = await api<MetaConfig>('/api/v1/meta/config', { anonymous: true });

  const posts = (await apiOrForbidden<PostView[]>('/api/v1/posts/mine?limit=30')) ?? [];
  const pending = (await apiOrForbidden<PostView[]>('/api/v1/posts/mine/pending?limit=25')) ?? [];

  return (
    <>
      <PageHeader title="Content" description="Publish a post and review how your recent posts did." />

      <Composer maxChars={config.postBodyMaxChars} />

      {pending.length > 0 ? (
        <section className="mb-24">
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Awaiting approval
          </h2>
          <div className="space-y-12">
            {pending.map((post) => (
              <PostRow key={post.id} post={post} pending />
            ))}
          </div>
        </section>
      ) : null}

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        Your posts
      </h2>

      {posts.length === 0 ? (
        <EmptyState
          title="No posts yet"
          body="Once you publish a post it appears here with its reactions, comments and shares."
        />
      ) : (
        <div className="space-y-12">
          {posts.map((post) => (
            <PostRow key={post.id} post={post} />
          ))}
        </div>
      )}
    </>
  );
}

/** One post in the library. Server component; the delete affordance is the only interactive piece. */
function PostRow({ post, pending = false }: { post: PostView; pending?: boolean }) {
  return (
    <article className="nx-card p-16">
      <div className="mb-8 flex items-center gap-8 text-xs text-text-subtle">
        <span>{relativeTime(post.createdAt)}</span>
        <span aria-hidden>·</span>
        <span>{AUDIENCE_LABEL[post.audience] ?? post.audience}</span>
        {post.editedAt ? (
          <>
            <span aria-hidden>·</span>
            <span>edited</span>
          </>
        ) : null}
        {pending ? <span className="nx-pill-warning ml-auto">Under review</span> : null}
      </div>

      {/* Plain text. The server stores the body without markup and returns offset spans for entities;
          the studio renders text and does not attempt to re-link them, which is correct — an
          unresolved mention must never be rendered as a link. */}
      <p className="whitespace-pre-wrap break-words text-base text-text">
        {post.body || <span className="text-text-subtle">(media post, no caption)</span>}
      </p>

      <div className="mt-12 flex items-center gap-16 text-sm text-text-muted">
        <span title="Reactions">
          <span className="nx-num font-medium text-text">{compactCount(post.reactionCount)}</span>{' '}
          reactions
        </span>
        <span title="Comments">
          <span className="nx-num font-medium text-text">{compactCount(post.commentCount)}</span>{' '}
          comments
        </span>
        <span title="Shares">
          <span className="nx-num font-medium text-text">{compactCount(post.shareCount)}</span>{' '}
          shares
        </span>

        {!pending ? (
          <div className="ml-auto flex items-center gap-8">
            <Link href={`/content/${post.id}`} className="nx-btn-ghost px-8 text-xs">
              Insights
            </Link>
            <PostActions postId={post.id} />
          </div>
        ) : null}
      </div>
    </article>
  );
}
