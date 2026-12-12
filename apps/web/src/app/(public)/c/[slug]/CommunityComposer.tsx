'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { createCommunityPost } from '@/app/(app)/communities/community-actions';
import { PostCard } from '@/app/(app)/PostCard';
import { receiptPosts } from '@/lib/community-post-receipt';
import type { PostView } from '@/lib/types';

/**
 * Posting into a community. Members only.
 *
 * <h2>The outcome comes from the server, not from the settings</h2>
 * A community that reviews posts holds this one for a moderator, and the confirmation says so. That is read from
 * the response rather than inferred from `approvalRequired` on the page — the setting can change between this
 * render and the click, and telling somebody their post is live when it is queued (or the reverse) is worse than
 * saying nothing.
 *
 * <h2>Text survives a failure</h2>
 * Same rule as the message and announcement composers: the box clears only after the server confirms. There is
 * no draft store, so a rate limit or a lost connection must not destroy what somebody wrote (brief §45).
 */
export function CommunityComposer({
  communityId,
  authorId,
  slug,
  reviewsPosts,
  bodyMaxChars,
  newestPageAvailable,
  canonicalPostIds,
  emptyPosts,
}: {
  communityId: string;
  authorId: string;
  slug: string;
  /** Only used to set expectations before the click. The response decides what actually happened. */
  reviewsPosts: boolean;
  bodyMaxChars: number;
  newestPageAvailable: boolean;
  canonicalPostIds: string[];
  emptyPosts: ReactNode;
}) {
  const t = useT();
  const [body, setBody] = useState('');
  const [outcome, setOutcome] = useState<'pending' | 'posted' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [received, setReceived] = useState<PostView[]>([]);
  const lock = useRef(false);
  const needsReadback = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();

  const scope = { communityId, authorId, newestPageAvailable };
  const bridgedPosts = receiptPosts(received, scope, new Set(canonicalPostIds));
  useEffect(() => {
    // Once the admitted timeline/pins own a receipt, never resurrect it from local state.
    setReceived((current) => {
      const remaining = receiptPosts(
        current,
        { communityId, authorId, newestPageAvailable },
        new Set(canonicalPostIds),
      );
      return remaining.length === current.length ? current : remaining;
    });
  }, [communityId, authorId, newestPageAvailable, canonicalPostIds, received.length]);

  function uncertain() {
    needsReadback.current = true;
    setUnconfirmed(true);
    setError(t('communities.post.unconfirmed'));
  }

  return (
    <>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (body.trim() === '' || lock.current || needsReadback.current) return;
          lock.current = true;
          setPending(true);
          setError(null);
          setOutcome(null);
          try {
            const result = await createCommunityPost(communityId, slug, body);
            if (!result.ok) {
              if (result.unconfirmed) uncertain();
              else setError(result.error ?? t('communities.post.error'));
              return;
            }
            const post = result.publishedPost;
            if (!result.pendingApproval) {
              if (!post) {
                uncertain();
                return;
              }
              if (post.authorId !== authorId) {
                uncertain();
                return;
              }
            }
            if (post && newestPageAvailable) {
              setReceived((current) =>
                [post, ...current.filter((item) => item.id !== post.id)].slice(0, 20),
              );
            }
            setBody((current) => (current === body ? '' : current));
            setOutcome(result.pendingApproval ? 'pending' : 'posted');
            router.refresh();
          } catch {
            uncertain();
          } finally {
            lock.current = false;
            setPending(false);
            inputRef.current?.focus();
          }
        }}
        className="nx-card space-y-8 p-12"
      >
        <label htmlFor="community-post-body" className="nx-label">
          {t('communities.post.label')}
        </label>
        <textarea
          id="community-post-body"
          ref={inputRef}
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
            setOutcome(null);
          }}
          rows={3}
          maxLength={bodyMaxChars}
          placeholder={t('communities.post.placeholder')}
          aria-describedby={error ? 'community-post-error' : 'community-post-hint'}
          className="nx-input resize-none"
        />

        <div className="flex flex-wrap items-center gap-8">
          <p id="community-post-hint" className="text-2xs text-text-subtle">
            {reviewsPosts ? t('communities.post.reviewed') : t('communities.post.visible')}{' '}
            {t('communities.post.limitApplies')}
          </p>

          {body.length > bodyMaxChars - 200 ? (
            <p aria-live="polite" className="text-2xs text-text-muted">
              {t('messages.charsLeft', { count: bodyMaxChars - body.length })}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={isPending || unconfirmed || body.trim() === ''}
            className="nx-btn-primary ms-auto px-16"
          >
            {isPending
              ? t('composer.posting')
              : reviewsPosts
                ? t('communities.post.sendForReview')
                : t('composer.post')}
          </button>
        </div>

        {outcome ? (
          <p aria-live="polite" className="text-xs text-text-muted">
            {outcome === 'pending' ? t('communities.post.pending') : t('communities.post.posted')}
          </p>
        ) : null}

        {outcome === 'pending' ? (
          <Link
            href="/communities/pending"
            prefetch={false}
            className="nx-focusable rounded-sm text-xs underline"
          >
            {t('communities.pendingPosts.title')}
          </Link>
        ) : null}

        {error ? (
          <p id="community-post-error" role="alert" className="text-xs text-danger">
            {error} {t('communities.textKept')}
          </p>
        ) : null}
        {unconfirmed ? (
          <a
            href={`/c/${encodeURIComponent(slug)}#posts-heading`}
            target="_blank"
            rel="noopener noreferrer"
            className="nx-focusable rounded-sm text-xs underline"
          >
            {t('communities.post.checkNewTab')}
          </a>
        ) : null}
      </form>
      {bridgedPosts.length > 0 ? (
        <ul className="space-y-16">
          {bridgedPosts.map((post) => (
            <li key={post.id}>
              <PostCard post={post} />
            </li>
          ))}
        </ul>
      ) : (
        emptyPosts
      )}
    </>
  );
}
