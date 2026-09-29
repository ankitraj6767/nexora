'use client';

import { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useT } from '@/i18n/client';
import type { Page, PostView } from '@/lib/types';
import { PostCard } from '@/app/(app)/PostCard';
import {
  deleteOwnDiscussionEntry,
  loadDiscussionPage,
  postToDiscussion,
  removeDiscussionEntry,
} from './discussion-actions';
import type { DiscussionStanding } from './discussion-config';

/**
 * The event's discussion thread: composer, entries newest first, and "load more" by the server's cursor.
 *
 * <h2>Entries are ordinary posts</h2>
 * Each one renders through the same `PostCard` the feed and communities use, so reactions, comments and reports
 * work exactly as they do everywhere else. The only additions here are the two ways an entry leaves the thread:
 * its author deleting it (the ordinary post delete), and a host or co-host removing it.
 *
 * <h2>The list is local state after the first render</h2>
 * The first page is server-rendered and handed in; later pages are appended, and a new entry is prepended from
 * the server's 201 response rather than by re-fetching. A removal is applied only after the server confirms it —
 * showing a post as gone before the delete lands would leave somebody believing it was removed when it was not.
 */
export function EventDiscussion({
  eventId,
  initial,
  standing,
  anonymous,
  bodyMaxChars,
}: {
  eventId: string;
  /** Null when the first page failed to load; the section then shows an error with a retry link. */
  initial: Page<PostView> | null;
  standing: DiscussionStanding;
  anonymous: boolean;
  bodyMaxChars: number;
}) {
  const t = useT();
  const [items, setItems] = useState<PostView[]>(initial?.items ?? []);
  const [cursor, setCursor] = useState<string | undefined>(initial?.nextCursor ?? undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingMore, startLoading] = useTransition();
  const canPost = !anonymous && (standing === 'manage' || standing === 'post');
  const canRemove = standing === 'manage';

  function loadMore() {
    if (!cursor) {
      return;
    }
    setLoadError(null);
    startLoading(async () => {
      const result = await loadDiscussionPage(eventId, cursor);
      if (!result.ok || !result.page) {
        setLoadError(result.error ?? t('events.discussion.loadMoreError'));
        return;
      }
      const page = result.page;
      // An entry posted meanwhile can shift the window; never render one twice.
      setItems((current) => {
        const seen = new Set(current.map((post) => post.id));
        return [...current, ...page.items.filter((post) => !seen.has(post.id))];
      });
      setCursor(page.nextCursor ?? undefined);
    });
  }

  return (
    <section aria-labelledby="discussion-heading" className="space-y-12">
      <div>
        <h2 id="discussion-heading" className="text-base font-semibold text-text">
          {t('events.discussion.title')}
        </h2>
        <p className="mt-2 text-xs text-text-subtle">{t('events.discussion.intro')}</p>
      </div>
      {anonymous ? (
        <div className="nx-card flex flex-wrap items-center justify-between gap-8 p-12">
          <p className="text-sm text-text-muted">{t('events.discussion.signInPrompt')}</p>
          <Link href="/login" className="nx-btn-primary">
            {t('events.discussion.signIn')}
          </Link>
        </div>
      ) : canPost ? (
        <DiscussionComposer
          eventId={eventId}
          bodyMaxChars={bodyMaxChars}
          onPosted={(post) =>
            setItems((current) => [post, ...current.filter((item) => item.id !== post.id)])
          }
        />
      ) : (
        /*
          An explanation instead of a composer that would fail on submit. Said in full, because "why can't I
          post?" is exactly the question somebody who can read the thread will have.
        */
        <p className="nx-card p-12 text-xs text-text-muted">
          {standing === 'cancelled'
            ? t('events.discussion.cancelledOnlyHosts')
            : t('events.discussion.whoCanPost')}
        </p>
      )}
      {initial === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('events.discussion.loadError')}</p>
          <a href={`/e/${eventId}#discussion-heading`} className="nx-btn-secondary mt-12">
            {t('common.retry')}
          </a>
        </div>
      ) : items.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t('events.discussion.empty')}
          {canPost ? ` ${t('events.discussion.startIt')}` : ''}
        </p>
      ) : (
        <ul className="space-y-16" aria-busy={loadingMore}>
          {items.map((post) => (
            <li key={post.id} className="space-y-4">
              <PostCard post={post} interactive={!anonymous} />
              {!anonymous && (post.isOwn || canRemove) ? (
                <EntryRemoval
                  eventId={eventId}
                  postId={post.id}
                  own={post.isOwn}
                  onRemoved={() =>
                    setItems((current) => current.filter((item) => item.id !== post.id))
                  }
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {loadError ? (
        <p role="alert" className="text-center text-xs text-danger">
          {loadError}
        </p>
      ) : null}
      {initial !== null && cursor ? (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            className="nx-btn-secondary"
          >
            <span aria-live="polite">
              {loadingMore ? t('events.discussion.loadingMore') : t('events.discussion.loadMore')}
            </span>
          </button>
        </div>
      ) : initial !== null && items.length > 0 && initial.nextCursor ? (
        <p className="text-center text-xs text-text-subtle">{t('events.discussion.end')}</p>
      ) : null}
    </section>
  );
}

/** Text only: the thread takes attachments on the API, but this surface does not offer an upload. */
function DiscussionComposer({
  eventId,
  bodyMaxChars,
  onPosted,
}: {
  eventId: string;
  bodyMaxChars: number;
  onPosted: (post: PostView) => void;
}) {
  const t = useT();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState(false);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLTextAreaElement>(null);

  return (
    <form
      className="nx-card space-y-8 p-12"
      onSubmit={(event) => {
        event.preventDefault();
        if (body.trim() === '' || pending) {
          return;
        }
        setError(null);
        setPosted(false);
        startTransition(async () => {
          const result = await postToDiscussion(eventId, body);
          if (result.ok && result.post) {
            // Cleared only once the server has the post: a failure must not destroy what somebody wrote.
            setBody('');
            setPosted(true);
            onPosted(result.post);
          } else {
            setError(result.error ?? t('events.discussion.postError'));
          }
          inputRef.current?.focus();
        });
      }}
    >
      <label htmlFor="discussion-body" className="nx-label">
        {t('events.discussion.label')}
      </label>
      <textarea
        id="discussion-body"
        ref={inputRef}
        value={body}
        onChange={(event) => {
          setBody(event.target.value);
          setPosted(false);
        }}
        rows={3}
        maxLength={bodyMaxChars}
        placeholder={t('events.discussion.placeholder')}
        aria-describedby={error ? 'discussion-error' : undefined}
        className="nx-input resize-none"
      />
      <div className="flex flex-wrap items-center gap-8">
        {body.length > bodyMaxChars - 200 ? (
          <p aria-live="polite" className="text-2xs text-text-muted">
            {t('messages.charsLeft', { count: bodyMaxChars - body.length })}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={pending || body.trim() === ''}
          className="nx-btn-primary ms-auto px-16"
        >
          {pending ? t('composer.posting') : t('composer.post')}
        </button>
      </div>
      {posted ? (
        <p aria-live="polite" className="text-xs text-text-muted">
          {t('events.discussion.posted')}
        </p>
      ) : null}
      {error ? (
        <p id="discussion-error" role="alert" className="text-xs text-danger">
          {error} {t('events.discussion.textKept')}
        </p>
      ) : null}
    </form>
  );
}

/**
 * Delete (the author) or remove (a host or co-host). Confirmed first: both are irreversible, and an entry in a
 * shared thread is visible to everyone going.
 */
function EntryRemoval({
  eventId,
  postId,
  own,
  onRemoved,
}: {
  eventId: string;
  postId: string;
  own: boolean;
  onRemoved: () => void;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!confirming) {
    return (
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="nx-focusable rounded-sm px-4 text-2xs text-danger hover:underline"
        >
          {own ? t('events.discussion.deleteOwn') : t('events.discussion.remove')}
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-4 rounded-md border border-danger p-8">
      <p className="text-2xs text-text">
        {own ? t('events.discussion.deleteConfirm') : t('events.discussion.removeConfirm')}
      </p>
      <div className="flex items-center gap-4">
        <button
          type="button"
          disabled={pending}
          className="nx-btn-danger px-8 text-2xs"
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const result = own
                ? await deleteOwnDiscussionEntry(eventId, postId)
                : await removeDiscussionEntry(eventId, postId);
              if (result.ok) {
                onRemoved();
              } else {
                setError(result.error ?? t('events.discussion.removeError'));
              }
            });
          }}
        >
          {pending
            ? t('events.discussion.removing')
            : own
              ? t('events.discussion.deleteOwn')
              : t('events.discussion.remove')}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
          className="nx-btn-ghost px-8 text-2xs"
        >
          {t('events.discussion.keep')}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
