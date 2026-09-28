'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { postAnnouncement } from '@/app/(app)/communities/community-actions';

/** The server's own ceiling. Enforced here so the limit is felt while typing rather than reported after. */
const BODY_MAX = 2000;

/**
 * Posting an announcement. Moderators and owners only.
 *
 * The text is kept on failure, for the same reason the message composer keeps it: an announcement is something
 * somebody composed, there is no draft store to recover it from, and a rate limit or a lost connection must not
 * destroy it (brief §45).
 *
 * No pin-date control, deliberately. The API accepts `pinnedUntil`, but the server does **not** filter expired
 * pins out of the announcement list — so a date picker here would set a value whose only effect is a line of
 * text elsewhere. Offering it as though it scheduled an unpin would be a control that misrepresents itself;
 * omitting it means an announcement stays until a moderator removes it, which is what the null default does.
 */
export function AnnouncementComposer({ communityId, slug }: { communityId: string; slug: string }) {
  const t = useT();
  const [body, setBody] = useState('');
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
        startTransition(async () => {
          const result = await postAnnouncement(communityId, slug, body);
          if (result.ok) {
            setBody('');
            router.refresh();
          } else {
            // Includes the 20-per-community cap, which arrives as a field error on `announcements`. Surfaced
            // verbatim: the server's message names the limit, and a moderator needs to know to remove one first.
            setError(result.error ?? t('communities.announcements.postError'));
          }
          inputRef.current?.focus();
        });
      }}
      className="nx-card space-y-8 p-12"
    >
      <label htmlFor="announcement-body" className="nx-label">
        {t('communities.announcements.label')}
      </label>
      <textarea
        id="announcement-body"
        ref={inputRef}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={3}
        maxLength={BODY_MAX}
        placeholder={t('communities.announcements.placeholder')}
        aria-describedby={error ? 'announcement-error' : 'announcement-hint'}
        className="nx-input resize-none"
      />

      <div className="flex items-center gap-8">
        <p id="announcement-hint" className="text-2xs text-text-subtle">
          {t('communities.announcements.hint')}
        </p>
        {body.length > BODY_MAX - 200 ? (
          <p aria-live="polite" className="text-2xs text-text-muted">
            {t('messages.charsLeft', { count: BODY_MAX - body.length })}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={isPending || body.trim() === ''}
          className="nx-btn-primary ms-auto px-16"
        >
          {isPending ? t('composer.posting') : t('composer.post')}
        </button>
      </div>

      {error ? (
        <p id="announcement-error" role="alert" className="text-xs text-danger">
          {error} {t('communities.textKept')}
        </p>
      ) : null}
    </form>
  );
}
