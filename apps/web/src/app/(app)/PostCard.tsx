'use client';

import { useOptimistic, useTransition, useState } from 'react';
import Link from 'next/link';
import type { PostView } from '@/lib/types';
import { relativeTime, absoluteTime, compactCount, audienceLabel } from '@/lib/format';
import { postByline, bylineInitial } from '@/lib/byline';
import { PostBody } from './PostBody';
import { PostMedia } from './PostMedia';
import { react, unreact, feedSignal } from './actions';

/**
 * One post in the feed.
 *
 * <h2>Optimistic reactions, and where the line is</h2>
 * Brief §81 permits optimistic updates for safe operations and forbids them for anything
 * security-critical. A reaction qualifies: it is trivially reversible, the server's `PUT` is
 * idempotent, and the cost of being briefly wrong is a number that corrects itself. So the count
 * moves immediately and `useOptimistic` rolls it back automatically if the action rejects.
 *
 * Hiding a post is *not* optimistic. It removes content from view, and showing it as gone before
 * the server agrees would mean a failed request leaves the user believing they have hidden
 * something they have not.
 */
export function PostCard({ post }: { post: PostView }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const [optimistic, applyOptimistic] = useOptimistic(
    { count: post.reactionCount, own: post.viewerReaction },
    (state, next: string | undefined) => {
      const had = Boolean(state.own);
      const has = Boolean(next);
      return {
        // Switching type leaves the total alone; only adding or removing moves it. Mirrors what
        // the server does, so the optimistic number matches the one that replaces it.
        count: state.count + (has ? 1 : 0) - (had ? 1 : 0),
        own: next,
      };
    },
  );

  const liked = Boolean(optimistic.own);
  const byline = postByline(post);

  function toggleReaction() {
    setError(null);
    startTransition(async () => {
      const next = liked ? undefined : 'LIKE';
      applyOptimistic(next);
      const result = liked ? await unreact(post.id) : await react(post.id, 'LIKE');
      if (!result.ok) {
        // No manual rollback: useOptimistic discards the optimistic value when the transition
        // ends. Surfacing the reason is the part that needs doing.
        setError(result.error ?? 'That did not register.');
      }
    });
  }

  function hide() {
    setError(null);
    startTransition(async () => {
      const result = await feedSignal('HIDE_POST', post.id);
      if (result.ok) {
        setDismissed(true);
      } else {
        setError(result.error ?? 'We could not hide that.');
      }
    });
  }

  if (dismissed) {
    // Confirmed, not assumed — this only renders after the server accepted. The undo is honest
    // about not existing rather than offering a button that does nothing.
    return (
      <article className="nx-card p-16 text-sm text-text-muted" aria-live="polite">
        Hidden. You will not see this post in your feed again.
      </article>
    );
  }

  return (
    <article className="nx-card p-16">
      <header className="mb-12 flex items-start justify-between gap-8">
        <div className="flex min-w-0 items-center gap-8">
          {/*
            Initial-only avatar. There is no media pipeline yet, so there are no avatar images —
            a placeholder image element pointing at nothing would be a broken icon on every row.
            aria-hidden because the author's name is already the accessible label beside it.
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
                  <span className="ml-4 text-accent" title="Verified page">
                    <span aria-hidden="true">✓</span>
                    <span className="sr-only">Verified page</span>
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
              {byline.isPage ? <span className="truncate">· Page</span> : null}
              <span aria-hidden="true">·</span>
              {/*
                <time> with a machine-readable datetime and the full timestamp as the title, so the
                exact moment is available on hover and to assistive technology while the visible
                text stays compact.
              */}
              <time dateTime={post.createdAt} title={absoluteTime(post.createdAt)}>
                {relativeTime(post.createdAt)}
              </time>
              {post.editedAt ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span title={`Edited ${absoluteTime(post.editedAt)}`}>edited</span>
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
          {audienceLabel(post.audience)}
        </span>
      </header>

      <PostBody body={post.body} entities={post.entities} />
      <PostMedia media={post.media} />

      {post.locationName || post.feeling ? (
        <p className="mt-8 text-xs text-text-muted">
          {[post.feeling, post.locationName].filter(Boolean).join(' · ')}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="mt-12 text-xs text-danger">
          {error}
        </p>
      ) : null}

      <footer className="mt-12 flex items-center gap-4 border-t border-border pt-8">
        <button
          type="button"
          onClick={toggleReaction}
          disabled={isPending}
          // aria-pressed rather than a label change, so a screen reader announces the state of a
          // toggle rather than reading it as two different buttons.
          aria-pressed={liked}
          aria-label={liked ? 'Remove your reaction' : 'Like this post'}
          className={`nx-btn-ghost px-12 ${liked ? 'text-accent' : ''}`}
        >
          <span aria-hidden="true">{liked ? '♥' : '♡'}</span>
          {optimistic.count > 0 ? <span>{compactCount(optimistic.count)}</span> : null}
        </button>

        <Link href={`/p/${post.id}`} className="nx-btn-ghost px-12">
          <span aria-hidden="true">💬</span>
          <span>
            {post.commentCount > 0 ? compactCount(post.commentCount) : ''}
            <span className="sr-only"> comments</span>
          </span>
        </Link>

        <div className="ml-auto flex items-center gap-4">
          {!post.isOwn ? (
            <button
              type="button"
              onClick={hide}
              disabled={isPending}
              className="nx-btn-ghost px-12 text-xs"
            >
              Hide
            </button>
          ) : null}
        </div>
      </footer>
    </article>
  );
}
