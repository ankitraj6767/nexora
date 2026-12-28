'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { PostView } from '@/lib/types';
import { relativeTime, absoluteTime, audienceText } from '@/lib/format';
import { postByline, bylineInitial } from '@/lib/byline';
import { postContextLine } from '@/lib/feelings';
import { removalReasonText } from '@/lib/community-removal';
import { useLocale } from '@/i18n/client';
import { PostBody } from './PostBody';
import { PostMedia } from './PostMedia';
import { hidePostFromFeed } from './actions';
import { useReactionViewer } from '../_post/reactions';
import { PostActions } from '../_post/PostActions';
import { PollCard } from '../_post/PollCard';
import { SharedPostCard } from '../_post/SharedPostCard';
import { LinkPreviewCard } from '../_post/LinkPreviewCard';
import { Translatable } from '../_post/Translatable';

/**
 * One post in a list — the feed, a profile, a community, a tag page, saved posts.
 *
 * <h2>Reactions and sharing live in `PostActions`</h2>
 * The reaction picker, the who-reacted dialog and the share dialog are one component shared with the post
 * page, which is where the optimistic state and its rollback live — see the note there. This card owns only
 * what is specific to a list: the byline, and Hide.
 *
 * Hiding a post is *not* optimistic. It removes content from view, and showing it as gone before the server
 * agrees would mean a failed request leaves the user believing they have hidden something they have not.
 *
 * <h2>`interactive`</h2>
 * False for an anonymous reader on a public profile or community: every control here needs an account, so
 * the card shows counts and one sign-in link instead of buttons that would 401.
 */
type PostCardProps = { post: PostView; interactive?: boolean };

export function PostCard({ post, interactive = true }: PostCardProps) {
  const viewerId = useReactionViewer();
  return (
    <ScopedPostCard
      key={`${viewerId ?? 'anonymous'}:${post.id}:${post.isOwn}:${interactive}`}
      post={post}
      interactive={interactive}
      viewerId={viewerId}
    />
  );
}

function ScopedPostCard({
  post,
  interactive = true,
  viewerId,
}: PostCardProps & { viewerId?: string }) {
  const { t, formatLocale } = useLocale();
  const [isPending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [mounted, setMounted] = useState(false);
  const visit = useRef(0);
  const locked = useRef(false);
  const article = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setMounted(true);
    return () => {
      visit.current += 1;
    };
  }, []);

  const byline = postByline(post);
  const contextLine = postContextLine(t, post);
  // The API omits the body on valid polls, reposts and media-only posts.
  const body = post.body ?? '';

  async function hide() {
    if (!mounted || !interactive || !viewerId || post.isOwn !== false || locked.current) return;
    locked.current = true;
    const epoch = visit.current;
    const current = () => visit.current === epoch && article.current?.isConnected;
    setPending(true);
    try {
      const result = await hidePostFromFeed(post.id, viewerId);
      if (!current()) return;
      if (result?.ok === true) setDismissed(true);
      else setUnconfirmed(true);
    } catch {
      if (current()) setUnconfirmed(true);
    } finally {
      if (current()) setPending(false);
      // The same attempt may not be repeated, even when its response was lost.
    }
  }

  if (dismissed) {
    // Confirmed, not assumed — this only renders after the server accepted. The undo is honest
    // about not existing rather than offering a button that does nothing.
    return (
      <article className="nx-card p-16 text-sm text-text-muted" role="status">
        {t('post.hidden')}
      </article>
    );
  }

  return (
    <article ref={article} className="nx-card p-16">
      <header className="mb-12 flex items-start justify-between gap-8">
        <div className="flex min-w-0 items-center gap-8">
          {/*
            Initial-only avatar. aria-hidden because the author's name is already the accessible label beside it.
          */}
          <span
            aria-hidden="true"
            className="flex size-40 shrink-0 items-center justify-center rounded-full bg-accent-subtle text-sm font-semibold text-accent-text"
          >
            {bylineInitial(byline)}
          </span>

          <div className="min-w-0">
            {/*
              A page byline links to the page and a person's links to their profile. When the server withheld
              the identity — a deleted account, or a page unpublished after it posted — there is no href and
              this renders as plain text rather than as a link to nowhere.
            */}
            {byline.href ? (
              <Link
                href={byline.href}
                className="nx-focusable block truncate rounded-sm text-sm font-semibold text-text hover:underline"
              >
                {byline.name}
                {byline.verified ? (
                  <span className="ms-4 text-accent" title={t('common.verifiedPage')}>
                    <span aria-hidden="true">✓</span>
                    <span className="sr-only">{t('common.verifiedPage')}</span>
                  </span>
                ) : null}
              </Link>
            ) : (
              <span className="block truncate text-sm font-semibold text-text">{byline.name}</span>
            )}
            <p className="flex items-center gap-6 text-xs text-text-muted">
              {byline.secondary ? <span className="truncate">{byline.secondary}</span> : null}
              {/*
                The word "Page" beside the handle, because a page name and a person's name are otherwise
                indistinguishable and readers judge a post partly by which it is.
              */}
              {byline.isPage ? <span className="truncate">· {t('post.page')}</span> : null}
              <span aria-hidden="true">·</span>
              {/*
                <time> with a machine-readable datetime and the full timestamp as the title, so the
                exact moment is available on hover and to assistive technology while the visible
                text stays compact.
              */}
              <Link
                href={`/p/${post.id}`}
                className="nx-focusable rounded-sm hover:underline"
                aria-label={absoluteTime(post.createdAt, formatLocale)}
              >
                <time dateTime={post.createdAt} title={absoluteTime(post.createdAt, formatLocale)}>
                  {relativeTime(post.createdAt, formatLocale)}
                </time>
              </Link>
              {post.editedAt ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    title={t('post.editedAt', { time: absoluteTime(post.editedAt, formatLocale) })}
                  >
                    {t('post.edited')}
                  </span>
                </>
              ) : null}
            </p>
          </div>
        </div>

        {/*
          The audience is shown on every post, not just non-public ones. Knowing who can see what
          you wrote is the single most reassuring detail in a privacy-first product, and hiding it
          for public posts would make its appearance elsewhere feel like a warning.
        */}
        <span className="shrink-0 rounded-full bg-surface-sunken px-8 py-2 text-2xs font-medium text-text-muted">
          {audienceText(t, post.audience)}
        </span>
      </header>

      {body.trim() &&
        (interactive ? (
          // Lists translate on sight when the reader turned automatic translation on; see Translatable.
          <Translatable
            targetType="POST"
            targetId={post.id}
            language={post.language}
            sourceRevision={post.editedAt}
            automatic
          >
            <PostBody body={body} entities={post.entities} linkTags={interactive} />
          </Translatable>
        ) : (
          <PostBody body={body} entities={post.entities} linkTags={interactive} />
        ))}
      {post.poll ? <PollCard poll={post.poll} postId={post.id} interactive={interactive} /> : null}
      <PostMedia media={post.media} />
      {post.linkPreview ? <LinkPreviewCard preview={post.linkPreview} /> : null}
      {post.originalPost ? <SharedPostCard shared={post.originalPost} /> : null}

      {contextLine ? <p className="mt-8 text-xs text-text-muted">{contextLine}</p> : null}

      {/*
        Only ever true for the author (or a moderator): without it, a held community post is
        indistinguishable from a lost one.
      */}
      {post.pendingApproval ? (
        <p className="mt-8 text-xs text-warning" role="status">
          {post.pendingReviewUnavailable
            ? t('post.pendingReviewUnavailable')
            : t('post.pendingApproval')}
        </p>
      ) : null}

      {/*
        Author only (V1078): nobody else can read a post its community's moderators removed. Says so, and why,
        rather than letting it look like an ordinary archived post the author could restore.
      */}
      {post.communityRemoval ? (
        <p className="mt-8 text-xs text-warning" role="status">
          {t('post.removedByCommunity', {
            reason: removalReasonText(t, post.communityRemoval.reason),
          })}
        </p>
      ) : null}

      {post.state === 'SCHEDULED' && post.scheduledFor ? (
        <p className="mt-8 text-xs text-text-muted">
          {t('scheduled.publishesAt', { time: absoluteTime(post.scheduledFor, formatLocale) })}
        </p>
      ) : null}

      {unconfirmed ? (
        <div role="alert" className="mt-12 space-y-4 text-xs text-danger">
          <p>{t('post.hideUnconfirmed')}</p>
          <a href="/feed" className="nx-btn-secondary px-12 text-xs">
            {t('post.reviewFeed')}
          </a>
        </div>
      ) : null}

      <footer className="mt-12 flex items-center gap-4 border-t border-border pt-8">
        <PostActions post={post} interactive={interactive} />

        {interactive && viewerId && post.isOwn === false ? (
          <div className="ms-auto flex items-center gap-4">
            <button
              type="button"
              onClick={() => {
                void hide();
              }}
              disabled={!mounted || isPending || unconfirmed}
              className="nx-btn-ghost px-12 text-xs"
            >
              {t('post.hideFromFeed')}
            </button>
          </div>
        ) : null}
      </footer>
    </article>
  );
}
