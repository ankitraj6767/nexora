'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useT } from '@/i18n/client';
import type { Page, PostView } from '@/lib/types';
import { PostCard } from '@/app/(app)/PostCard';
import { useReactionViewer } from '@/app/_post/reactions';
import {
  deleteOwnDiscussionEntry,
  loadDiscussionPage,
  postToDiscussion,
  removeDiscussionEntry,
} from './discussion-actions';
import type { DiscussionStanding } from './discussion-config';
import {
  confirmedDiscussionPost,
  discussionText,
  exactDiscussionPage,
  type DiscussionViewer,
} from '@/lib/event-discussion-receipt';
type Entry = { post: PostView; origin?: string };
type Thread = {
  source: string;
  rows: Entry[];
  cursor?: string;
  initialUnavailable: boolean;
  loadedOlder: boolean;
};
function initialThread(source: string, initial: Page<PostView> | null): Thread {
  return {
    source,
    rows: initial?.items.map((post) => ({ post })) ?? [],
    cursor: initial?.nextCursor ?? undefined,
    initialUnavailable: initial === null,
    loadedOlder: false,
  };
}
function ReviewDiscussion({ eventId }: { eventId: string }) {
  const t = useT();
  return (
    <a
      href={`/e/${eventId}#discussion-heading`}
      target="_blank"
      rel="noreferrer"
      className="nx-focusable text-xs underline"
    >
      {t('events.discussion.reviewThread')}
    </a>
  );
}
function useDiscussionScope(eventId: string, viewer: DiscussionViewer) {
  const active = useReactionViewer();
  const initial = useRef({ eventId, viewer });
  const retired = useRef(false);
  const mounted = useRef(false);
  if (
    active !== (viewer ?? undefined) ||
    initial.current.eventId !== eventId ||
    initial.current.viewer !== viewer
  )
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return { mounted, retired, ownerMatches: !retired.current };
}
export function EventDiscussion({
  eventId,
  initial,
  standing,
  viewer,
  bodyMaxChars,
}: {
  eventId: string;
  initial: Page<PostView> | null;
  standing: DiscussionStanding;
  viewer: DiscussionViewer;
  bodyMaxChars: number;
}) {
  const t = useT();
  const scope = useDiscussionScope(eventId, viewer);
  const source = JSON.stringify([eventId, viewer, standing, initial]);
  const currentSource = useRef(source);
  currentSource.current = source;
  const [thread, setThread] = useState<Thread>(() => initialThread(source, initial));
  const activeThread = thread.source === source ? thread : initialThread(source, initial);
  if (thread.source !== source) setThread(activeThread);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scopeChanged, setScopeChanged] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadLock = useRef(false);
  const anonymous = viewer === null;
  const canPost = !anonymous && (standing === 'manage' || standing === 'post');
  const canRemove = !anonymous && standing === 'manage';
  function retireThread() {
    setScopeChanged(true);
  }
  function loadMore() {
    const cursor = activeThread.cursor,
      capturedSource = source;
    if (!cursor || loadLock.current || scopeChanged || !scope.ownerMatches) return;
    loadLock.current = true;
    setLoadingMore(true);
    setLoadError(null);
    void (async () => {
      try {
        const result = await loadDiscussionPage(eventId, cursor, viewer);
        if (
          !scope.mounted.current ||
          scope.retired.current ||
          currentSource.current !== capturedSource
        )
          return;
        if (result.code === 'DISCUSSION_SCOPE_CHANGED') {
          retireThread();
          return;
        }
        const page = result.ok ? exactDiscussionPage(result.page, viewer, cursor) : null;
        if (!page) {
          setLoadError(result.error ?? t('events.discussion.loadMoreError'));
          return;
        }
        setThread((current) => {
          if (current.source !== capturedSource || current.cursor !== cursor) return current;
          const seen = new Set(current.rows.map((row) => row.post.id));
          return {
            ...current,
            rows: [
              ...current.rows,
              ...page.items
                .filter((post) => !seen.has(post.id))
                .map((post) => ({ post, origin: cursor })),
            ],
            cursor: page.nextCursor ?? undefined,
            loadedOlder: true,
          };
        });
      } catch {
        if (
          scope.mounted.current &&
          !scope.retired.current &&
          currentSource.current === capturedSource
        )
          setLoadError(t('events.discussion.loadMoreError'));
      } finally {
        loadLock.current = false;
        if (scope.mounted.current && !scope.retired.current) setLoadingMore(false);
      }
    })();
  }
  if (!scope.ownerMatches) return null;
  return (
    <section aria-labelledby="discussion-heading" className="space-y-12">
      <div>
        <h2 id="discussion-heading" className="text-base font-semibold text-text">
          {t('events.discussion.title')}
        </h2>
        <p className="mt-2 text-xs text-text-subtle">{t('events.discussion.intro')}</p>
      </div>
      {scopeChanged ? (
        <div role="alert" className="nx-card space-y-4 p-16">
          <p className="text-sm text-text">{t('events.discussion.scopeChanged')}</p>
          <ReviewDiscussion eventId={eventId} />
        </div>
      ) : (
        <>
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
              viewerId={viewer}
              bodyMaxChars={bodyMaxChars}
              onScopeChanged={retireThread}
              onPosted={(post) =>
                setThread((current) => ({
                  ...current,
                  rows: [{ post }, ...current.rows.filter((item) => item.post.id !== post.id)],
                }))
              }
            />
          ) : (
            <p className="nx-card p-12 text-xs text-text-muted">
              {standing === 'cancelled'
                ? t('events.discussion.cancelledOnlyHosts')
                : t('events.discussion.whoCanPost')}
            </p>
          )}
          {activeThread.initialUnavailable ? (
            <div role="alert" className="nx-card space-y-8 p-24 text-center">
              <p className="text-sm text-text">{t('events.discussion.loadError')}</p>
              <ReviewDiscussion eventId={eventId} />
            </div>
          ) : activeThread.rows.length === 0 && !activeThread.cursor ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {t('events.discussion.empty')}
              {canPost ? ` ${t('events.discussion.startIt')}` : ''}
            </p>
          ) : null}
          {activeThread.rows.length > 0 ? (
            <ul className="space-y-16" aria-busy={loadingMore}>
              {activeThread.rows.map(({ post, origin }) => (
                <li key={post.id} className="space-y-4">
                  <PostCard post={post} interactive={!anonymous} />
                  {viewer !== null && (post.isOwn || canRemove) ? (
                    <EntryRemoval
                      key={JSON.stringify([eventId, viewer, post.id, origin, post.isOwn])}
                      eventId={eventId}
                      postId={post.id}
                      viewerId={viewer}
                      origin={origin}
                      own={post.isOwn}
                      onScopeChanged={retireThread}
                      onRemoved={() =>
                        setThread((current) => ({
                          ...current,
                          rows: current.rows.filter((item) => item.post.id !== post.id),
                        }))
                      }
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {loadError ? (
            <p role="alert" className="text-center text-xs text-danger">
              {loadError}
            </p>
          ) : null}
          {activeThread.cursor ? (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="nx-btn-secondary"
              >
                <span aria-live="polite">
                  {loadingMore
                    ? t('events.discussion.loadingMore')
                    : t('events.discussion.loadMore')}
                </span>
              </button>
            </div>
          ) : !activeThread.initialUnavailable && activeThread.loadedOlder ? (
            <p className="text-center text-xs text-text-subtle">{t('events.discussion.end')}</p>
          ) : null}
        </>
      )}
    </section>
  );
}
function DiscussionComposer({
  eventId,
  viewerId,
  bodyMaxChars,
  onPosted,
  onScopeChanged,
}: {
  eventId: string;
  viewerId: string;
  bodyMaxChars: number;
  onPosted: (post: PostView) => void;
  onScopeChanged: () => void;
}) {
  const t = useT(),
    scope = useDiscussionScope(eventId, viewerId);
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState(false);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const locked = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const text = discussionText(body),
    length = Array.from(body).length,
    frozen = pending || unconfirmed || !scope.ownerMatches;
  if (!scope.ownerMatches) return null;
  function submit() {
    if (!text || length > bodyMaxChars || locked.current || frozen) return;
    locked.current = true;
    setPending(true);
    setError(null);
    setPosted(false);
    void (async () => {
      try {
        const result = await postToDiscussion(eventId, body, viewerId);
        if (!scope.mounted.current || scope.retired.current) return;
        if (result.ok && confirmedDiscussionPost(result.post, viewerId, body)) {
          setBody('');
          setPosted(true);
          locked.current = false;
          try {
            onPosted(result.post);
          } catch {
            /* Exact receipt remains confirmed. */
          }
        } else if (result.code === 'DISCUSSION_SCOPE_CHANGED') {
          onScopeChanged();
        } else if (result.ok || result.code === 'DISCUSSION_WRITE_UNCONFIRMED') {
          setUnconfirmed(true);
        } else {
          setError(result.error ?? t('events.discussion.postError'));
          locked.current = false;
        }
      } catch {
        if (scope.mounted.current && !scope.retired.current) setUnconfirmed(true);
      } finally {
        if (scope.mounted.current && !scope.retired.current) {
          setPending(false);
          inputRef.current?.focus();
        }
      }
    })();
  }
  return (
    <form
      className="nx-card space-y-8 p-12"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor="discussion-body" className="nx-label">
        {t('events.discussion.label')}
      </label>
      <textarea
        id="discussion-body"
        ref={inputRef}
        value={body}
        readOnly={frozen}
        onChange={(event) => {
          if (!locked.current && !frozen) {
            setBody(event.target.value);
            setPosted(false);
          }
        }}
        rows={3}
        placeholder={t('events.discussion.placeholder')}
        aria-describedby={error ? 'discussion-error' : undefined}
        className="nx-input resize-none"
      />
      <div className="flex flex-wrap items-center gap-8">
        {length > bodyMaxChars - 200 ? (
          <p
            aria-live="polite"
            className={`text-xs ${length > bodyMaxChars ? 'text-danger' : 'text-text-muted'}`}
          >
            {t('messages.charsLeft', { count: bodyMaxChars - length })}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={frozen || !text || length > bodyMaxChars}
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
      {unconfirmed ? (
        <div className="space-y-4">
          <p role="alert" className="text-xs text-danger">
            {t('events.discussion.writeUnconfirmed')} {t('events.discussion.textKept')}
          </p>
          <ReviewDiscussion eventId={eventId} />
        </div>
      ) : null}
    </form>
  );
}
function EntryRemoval({
  eventId,
  postId,
  viewerId,
  origin,
  own,
  onRemoved,
  onScopeChanged,
}: {
  eventId: string;
  postId: string;
  viewerId: string;
  origin?: string;
  own: boolean;
  onRemoved: () => void;
  onScopeChanged: () => void;
}) {
  const t = useT(),
    scope = useDiscussionScope(eventId, viewerId);
  const selected = useRef({ postId, origin, own }),
    selectedMatches =
      selected.current.postId === postId &&
      selected.current.origin === origin &&
      selected.current.own === own;
  const [confirming, setConfirming] = useState(false),
    [error, setError] = useState<string | null>(null),
    [pending, setPending] = useState(false),
    [unconfirmed, setUnconfirmed] = useState(false);
  const locked = useRef(false);
  const frozen = pending || unconfirmed || !scope.ownerMatches || !selectedMatches;
  if (!scope.ownerMatches || !selectedMatches) return null;
  if (!confirming)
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
  function submit() {
    if (frozen || locked.current) return;
    locked.current = true;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        const result = own
          ? await deleteOwnDiscussionEntry(eventId, postId, viewerId, origin)
          : await removeDiscussionEntry(eventId, postId, viewerId, origin);
        if (!scope.mounted.current || scope.retired.current) return;
        if (result.ok) {
          try {
            onRemoved();
          } catch {
            /* Exact receipt confirmed. */
          }
        } else if (result.code === 'DISCUSSION_SCOPE_CHANGED') onScopeChanged();
        else if (result.code === 'DISCUSSION_WRITE_UNCONFIRMED') setUnconfirmed(true);
        else {
          setError(result.error ?? t('events.discussion.removeError'));
          locked.current = false;
        }
      } catch {
        if (scope.mounted.current && !scope.retired.current) setUnconfirmed(true);
      } finally {
        if (scope.mounted.current && !scope.retired.current) setPending(false);
      }
    })();
  }
  return (
    <div className="space-y-4 rounded-md border border-danger p-8">
      <p className="text-2xs text-text">
        {own ? t('events.discussion.deleteConfirm') : t('events.discussion.removeConfirm')}
      </p>
      <div className="flex items-center gap-4">
        <button
          type="button"
          disabled={frozen}
          className="nx-btn-danger px-8 text-2xs"
          onClick={submit}
        >
          {pending
            ? t('events.discussion.removing')
            : own
              ? t('events.discussion.deleteOwn')
              : t('events.discussion.remove')}
        </button>
        <button
          type="button"
          disabled={frozen}
          className="nx-btn-ghost px-8 text-2xs"
          onClick={() => setConfirming(false)}
        >
          {t('events.discussion.keep')}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-2xs text-danger">
          {error}
        </p>
      ) : null}
      {unconfirmed ? (
        <div className="space-y-4">
          <p role="alert" className="text-xs text-danger">
            {t('events.discussion.writeUnconfirmed')}
          </p>
          <ReviewDiscussion eventId={eventId} />
        </div>
      ) : null}
    </div>
  );
}
