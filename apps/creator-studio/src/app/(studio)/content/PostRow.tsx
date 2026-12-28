'use client';

import { useState } from 'react';
import Link from 'next/link';
import { compactCount } from '@/lib/format';

import { PollCard } from './PollCard';
import type { PollRead } from './poll-read';
import { PostActions } from './PostActions';
import { ArchiveControls } from './archive/ArchiveControls';
import type { ArchiveSnapshot } from './archive/archive-receipt';

const AUDIENCE_LABEL: Record<string, string> = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
  CUSTOM: 'Custom',
};

/** Hide stale content and actions only after an exact deletion receipt. */
export type PostRowData = {
  id: string;
  authorPage?: { pageId: string; name: string };
  pageUnavailable?: boolean;
  canDelete?: boolean;
  archiveTarget?: ArchiveSnapshot;
  createdLabel: string;
  audience: string;
  edited: boolean;
  body: string;
  poll?: PollRead;
  placeLabel?: string;
  privacyLabel?: string;
  mediaLabel?: string;
  reactionCount: number;
  commentCount: number;
  shareCount: number;
};
export function CreatorPostRow({
  post,
  pending = false,
}: {
  post: PostRowData;
  pending?: boolean;
}) {
  const [deleted, setDeleted] = useState(false);
  const [archived, setArchived] = useState(false);
  if (archived)
    return (
      <article className="nx-card p-16 space-y-8">
        <p role="status" className="text-sm text-success">
          Post is archived.
        </p>
        <Link href="/content/archive" prefetch={false} className="nx-btn-secondary">
          View archived posts
        </Link>
      </article>
    );
  if (deleted)
    return (
      <article className="nx-card p-16 space-y-8">
        <p role="status" className="text-sm text-success">
          Deleted
        </p>
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          Refresh posts
        </button>
      </article>
    );
  return (
    <article className="nx-card p-16">
      <div className="mb-8 flex items-center gap-8 text-xs text-text-subtle">
        {/*
          Which identity published it. Shown on page posts only — on a post by the account itself it would
          be the creator's own name on every row of their own library, which is noise.

          It matters here more than anywhere else in the product: `/posts/mine` is keyed on the account, so
          a creator's library mixes their personal posts and their pages' posts in one list, and without
          this the two are indistinguishable.
        */}
        {post.authorPage ? (
          <>
            <Link
              href={`/pages/${post.authorPage.pageId}`}
              className="nx-focusable rounded-sm font-medium text-text hover:underline"
            >
              {post.authorPage.name}
            </Link>
            <span aria-hidden>·</span>
          </>
        ) : post.pageUnavailable ? (
          <>
            <span>Publishing page unavailable</span>
            <span aria-hidden>·</span>
          </>
        ) : null}
        <span>{post.createdLabel}</span>
        <span aria-hidden>·</span>
        <span>{AUDIENCE_LABEL[post.audience] ?? post.audience}</span>
        {post.edited ? (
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
        {post.body || (!post.poll ? <span className="text-text-subtle">(no caption)</span> : null)}
      </p>
      {post.poll ? <PollCard poll={post.poll} /> : null}
      {post.placeLabel ? (
        <p className="mt-8 break-words text-sm text-text-muted">{post.placeLabel}</p>
      ) : null}

      <p className="mt-8 text-sm text-text-muted">
        {post.privacyLabel ?? 'Reply and reshare settings unavailable.'}
      </p>
      <p className="mt-8 text-sm text-text-muted">
        {post.mediaLabel ?? 'Media summary unavailable.'}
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
            {post.archiveTarget ? (
              <ArchiveControls
                target={post.archiveTarget}
                verb="archive"
                onChanged={() => setArchived(true)}
              />
            ) : null}
            {post.canDelete ? (
              <PostActions
                postId={post.id}
                pageId={post.authorPage?.pageId}
                onDeleted={() => setDeleted(true)}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
