'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { postAnnouncement } from '@/app/(app)/communities/community-announcement-actions';
import type { ModerationScope } from '@/lib/community-moderation-receipt';
import { useAnnouncementScope } from './AnnouncementScope';

const BODY_MAX = 2000;
export function AnnouncementComposer({ scope }: { scope: ModerationScope }) {
  const t = useT(),
    actor = useReactionViewer(),
    context = useAnnouncementScope();
  const [body, setBody] = useState(''),
    [error, setError] = useState<string | null>(null),
    [pending, setPending] = useState(false),
    [uncertain, setUncertain] = useState(false);
  const lock = useRef(false),
    retired = useRef(false),
    mounted = useRef(false),
    first = useRef(JSON.stringify(scope));
  if (actor !== scope.viewerId || first.current !== JSON.stringify(scope)) retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (retired.current || !context) return null;
  function submit() {
    if (
      !context ||
      retired.current ||
      lock.current ||
      !body.trim() ||
      body.length > BODY_MAX ||
      !context.begin()
    )
      return;
    lock.current = true;
    setPending(true);
    setError(null);
    const draft = body;
    void (async () => {
      try {
        const result = await postAnnouncement(scope, draft);
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          setBody('');
          context.settle(true);
          try {
            window.location.reload();
          } catch {
            /* Native exact receipt stays confirmed. */
          }
        } else if (result.unconfirmed) {
          setUncertain(true);
          context.settle(false);
        } else {
          lock.current = false;
          context.release();
          setError(result.error ?? t('communities.announcements.postError'));
        }
      } catch {
        if (mounted.current && !retired.current) {
          setUncertain(true);
          context.settle(false);
        }
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="nx-card space-y-8 p-12"
    >
      <label htmlFor="announcement-body" className="nx-label">
        {t('communities.announcements.label')}
      </label>
      <textarea
        id="announcement-body"
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={3}
        maxLength={BODY_MAX}
        disabled={pending || uncertain}
        placeholder={t('communities.announcements.placeholder')}
        aria-describedby={error ? 'announcement-error' : 'announcement-hint'}
        className="nx-input resize-none"
      />
      <div className="flex flex-wrap items-center gap-8">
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
          disabled={pending || uncertain || !body.trim() || body.length > BODY_MAX}
          className="nx-btn-primary ms-auto px-16"
        >
          {pending ? t('composer.posting') : t('composer.post')}
        </button>
      </div>
      {error ? (
        <p id="announcement-error" role="alert" className="text-xs text-danger">
          {error} {t('communities.textKept')}
        </p>
      ) : null}
      {uncertain ? <p className="text-xs text-text-muted">{t('communities.textKept')}</p> : null}
    </form>
  );
}
