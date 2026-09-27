'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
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
              result.pendingApproval
                ? 'Sent for review. A moderator will decide before it appears.'
                : 'Posted.',
            );
            router.refresh();
          } else {
            setError(result.error ?? 'We could not post that.');
          }
          inputRef.current?.focus();
        });
      }}
      className="nx-card space-y-8 p-12"
    >
      <label htmlFor="community-post-body" className="nx-label">
        Post to this community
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
        placeholder="Share something with this community"
        aria-describedby={error ? 'community-post-error' : 'community-post-hint'}
        className="nx-input resize-none"
      />

      <div className="flex flex-wrap items-center gap-8">
        <p id="community-post-hint" className="text-2xs text-text-subtle">
          {reviewsPosts
            ? 'This community reviews posts before they appear.'
            : 'Visible to people who can see this community.'}{' '}
          Your account’s visibility limit still applies.
        </p>

        {body.length > bodyMaxChars - 200 ? (
          <p aria-live="polite" className="text-2xs text-text-muted">
            {bodyMaxChars - body.length} left
          </p>
        ) : null}

        <button
          type="submit"
          disabled={isPending || body.trim() === ''}
          className="nx-btn-primary ms-auto px-16"
        >
          {isPending ? 'Posting…' : reviewsPosts ? 'Send for review' : 'Post'}
        </button>
      </div>

      {outcome ? (
        <p aria-live="polite" className="text-xs text-text-muted">
          {outcome}
        </p>
      ) : null}

      {error ? (
        <p id="community-post-error" role="alert" className="text-xs text-danger">
          {error} Your text is still here.
        </p>
      ) : null}
    </form>
  );
}
