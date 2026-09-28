'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { createCommunityPost } from '@/app/(app)/communities/community-actions';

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
  slug,
  reviewsPosts,
  bodyMaxChars,
}: {
  communityId: string;
  slug: string;
  /** Only used to set expectations before the click. The response decides what actually happened. */
  reviewsPosts: boolean;
  bodyMaxChars: number;
}) {
  const t = useT();
  const [body, setBody] = useState('');
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (body.trim() === '' || isPending) {
          return;
        }
        setError(null);
        setOutcome(null);
        startTransition(async () => {
          const result = await createCommunityPost(communityId, slug, body);
          if (result.ok) {
            setBody('');
            setOutcome(
              result.pendingApproval ? t('communities.post.pending') : t('communities.post.posted'),
            );
            router.refresh();
          } else {
            setError(result.error ?? t('communities.post.error'));
          }
          inputRef.current?.focus();
        });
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
          disabled={isPending || body.trim() === ''}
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
          {outcome}
        </p>
      ) : null}

      {error ? (
        <p id="community-post-error" role="alert" className="text-xs text-danger">
          {error} {t('communities.textKept')}
        </p>
      ) : null}
    </form>
  );
}
