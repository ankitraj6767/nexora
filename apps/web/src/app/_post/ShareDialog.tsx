'use client';

import { useEffect, useLayoutEffect, useRef, useState, useTransition } from 'react';
import type { PostView } from '@/lib/types';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { Dialog } from '../_ui/Dialog';
import {
  sendPostToConversation,
  checkPostToConversation,
  retryPostToConversation,
  sharePost,
  shareTargets,
  type ShareTarget,
} from './post-actions';
import { useAnalytics } from '../_analytics/AnalyticsProvider';
import type { ShareChannel } from '@/lib/analytics/catalogue';
import { readKeyedMessageReplay } from '../(app)/messages/messaging-actions';

/**
 * Every way to pass a post on, in one dialog: repost, quote, copy the link, the device's own share sheet, or
 * send it to a conversation.
 *
 * <h2>Each option is a real call or a real platform API</h2>
 * Repost and quote are `POST /posts/{id}/share` (with and without a body). Copy uses the Clipboard API; the
 * share-sheet button uses the Web Share API and is rendered only where `navigator.share` exists — it is
 * detected after mount, never assumed, so a desktop browser without it does not show a button that throws.
 * Sending to a conversation uses the ordinary message send, with the post's link rather than its text (see
 * `sendPostToConversation` for why that matters for privacy).
 *
 * Repost and quote are absent when the author turned resharing off, and the reason is said instead.
 */
type Mode = 'menu' | 'quote' | 'send';
type ShareAttempt = {
  postId: string;
  viewerId: string;
  targetId: string;
  clientId: string;
  link: string;
  replayAvailable: boolean;
  replayRetired?: boolean;
};

const REPOST_AUDIENCES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'] as const;

export function ShareDialog({
  post,
  open,
  onClose,
  url,
}: {
  post: PostView;
  open: boolean;
  onClose: () => void;
  /** The absolute URL of the post. */
  url: string;
}) {
  const t = useT();
  const [mode, setMode] = useState<Mode>('menu');
  const [audience, setAudience] = useState<string>('FOLLOWERS');
  const [quote, setQuote] = useState('');
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const { track } = useAnalytics();
  const [canNativeShare, setCanNativeShare] = useState(false);
  const [targets, setTargets] = useState<ShareTarget[] | null | 'error'>(null);
  const [pending, startTransition] = useTransition();
  const [targetViewer, setTargetViewer] = useState<string | null>(null);
  const [targetLink, setTargetLink] = useState<string | null>(null);
  const [unconfirmedTargets, setUnconfirmedTargets] = useState<Record<string, ShareAttempt>>({});
  const sending = useRef(false);
  const scopeRef = useRef({ postId: post.id, viewerId: targetViewer, link: targetLink });
  useLayoutEffect(() => {
    scopeRef.current = { postId: post.id, viewerId: targetViewer, link: targetLink };
    return () => {
      scopeRef.current = { postId: '', viewerId: null, link: null };
    };
  }, [post.id, targetViewer, targetLink]);

  useEffect(() => {
    setCanNativeShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
  }, []);

  useEffect(() => {
    if (!open) {
      setMode('menu');
      setStatus(null);
      setQuote('');
      setTargets(null);
      setTargetViewer(null);
      setTargetLink(null);
    }
  }, [open]);

  useEffect(() => {
    if (mode !== 'send' || targets !== null) {
      return;
    }
    let cancelled = false;
    void shareTargets(post.id).then(
      (result) => {
        if (cancelled) return;
        setTargets(
          result.ok && result.targets && result.viewerId && result.postLink
            ? result.targets
            : 'error',
        );
        setTargetLink(result.ok && result.postLink ? result.postLink : null);
        setTargetViewer(result.ok && result.viewerId ? result.viewerId : null);
      },
      () => {
        if (!cancelled) setTargets('error');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [mode, targets, post.id]);

  // The server's own flag. A PRIVATE original cannot be reshared either, but the server decides that too and
  // its refusal is shown verbatim.
  const reshareAllowed = post.allowReshare;

  const run = (
    action: () => Promise<{ ok: boolean; error?: string }>,
    success: string,
    channel: ShareChannel,
  ) => {
    setStatus(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        track('share_created', { postId: post.id, channel });
        setStatus({ tone: 'ok', text: success });
        setMode('menu');
        setQuote('');
      } else {
        setStatus({ tone: 'error', text: result.error ?? t('common.genericError') });
      }
    });
  };

  function sameScope(attempt: ShareAttempt | undefined) {
    return (
      !!attempt &&
      attempt.postId === post.id &&
      attempt.viewerId === targetViewer &&
      attempt.link === targetLink
    );
  }
  function activeScope(attempt: ShareAttempt) {
    const current = scopeRef.current;
    return (
      attempt.postId === current.postId &&
      attempt.viewerId === current.viewerId &&
      attempt.link === current.link
    );
  }
  function confirmed(target: ShareTarget, attempt: ShareAttempt) {
    setUnconfirmedTargets((current) => {
      const next = { ...current };
      delete next[target.id];
      return next;
    });
    if (!activeScope(attempt)) return;
    track('share_created', { postId: attempt.postId, channel: 'dm' });
    setStatus({ tone: 'ok', text: t('post.sent', { name: target.title }) });
    setMode('menu');
  }
  function remember(attempt: ShareAttempt) {
    setUnconfirmedTargets((current) => ({ ...current, [attempt.targetId]: attempt }));
    if (activeScope(attempt))
      setStatus({ tone: 'error', text: t('messages.messageWriteUnconfirmed') });
  }
  async function observeUnknown(attempt: ShareAttempt) {
    remember(attempt);
    const enabled = await readKeyedMessageReplay(attempt.viewerId).catch(() => false);
    remember({ ...attempt, replayAvailable: enabled });
  }
  function sendTarget(target: ShareTarget) {
    if (!targetViewer || !targetLink || sending.current || unconfirmedTargets[target.id]) return;
    sending.current = true;
    setStatus(null);
    const attempt: ShareAttempt = {
      postId: post.id,
      targetId: target.id,
      viewerId: targetViewer,
      clientId: crypto.randomUUID(),
      link: targetLink,
      replayAvailable: false,
    };
    startTransition(async () => {
      try {
        const result = await sendPostToConversation(
          attempt.postId,
          attempt.targetId,
          attempt.viewerId,
          attempt.clientId,
          attempt.link,
        );
        if (result.ok) confirmed(target, attempt);
        else if (
          result.code === 'MESSAGE_WRITE_UNCONFIRMED' ||
          result.code === 'DRAFT_SCOPE_CHANGED'
        )
          await observeUnknown(attempt);
        else setStatus({ tone: 'error', text: result.error ?? t('common.genericError') });
      } catch {
        await observeUnknown(attempt);
      } finally {
        sending.current = false;
      }
    });
  }
  function checkTarget(target: ShareTarget) {
    const attempt = unconfirmedTargets[target.id];
    if (!attempt || !sameScope(attempt) || sending.current) return;
    sending.current = true;
    startTransition(async () => {
      try {
        const result = await checkPostToConversation(
          attempt.postId,
          attempt.targetId,
          attempt.viewerId,
          attempt.clientId,
          attempt.link,
        );
        if (result.ok) confirmed(target, attempt);
        else
          remember({
            ...attempt,
            replayAvailable: !attempt.replayRetired && result.replayAvailable === true,
          });
      } catch {
        remember({ ...attempt, replayAvailable: false });
      } finally {
        sending.current = false;
      }
    });
  }
  function retryTarget(target: ShareTarget) {
    const attempt = unconfirmedTargets[target.id];
    if (
      !attempt ||
      !sameScope(attempt) ||
      !attempt.replayAvailable ||
      attempt.replayRetired ||
      sending.current
    )
      return;
    sending.current = true;
    startTransition(async () => {
      try {
        const result = await retryPostToConversation(
          attempt.postId,
          attempt.targetId,
          attempt.viewerId,
          attempt.clientId,
          attempt.link,
        );
        if (result.ok) confirmed(target, attempt);
        else {
          const retired =
            result.code === 'MESSAGE_REPLAY_CONFLICT' ||
            result.code?.startsWith('DRAFT_SCOPE_') === true;
          remember({
            ...attempt,
            replayRetired: retired || attempt.replayRetired,
            replayAvailable: !retired && result.code !== 'MESSAGE_REPLAY_UNAVAILABLE',
          });
        }
      } catch {
        remember(attempt);
      } finally {
        sending.current = false;
      }
    });
  }

  const copy = async () => {
    setStatus(null);
    try {
      await navigator.clipboard.writeText(url);
      track('share_created', { postId: post.id, channel: 'copy_link' });
      setStatus({ tone: 'ok', text: t('post.linkCopied') });
    } catch {
      setStatus({ tone: 'error', text: t('post.copyFailed') });
    }
  };

  const nativeShare = async () => {
    setStatus(null);
    try {
      await navigator.share({ url });
      track('share_created', { postId: post.id, channel: 'external' });
    } catch (error) {
      // AbortError is the reader closing the sheet, which is not a failure worth reporting.
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        setStatus({ tone: 'error', text: t('common.genericError') });
      }
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={t('post.shareDialog')}>
      <div className="space-y-16">
        {mode === 'menu' ? (
          <>
            {reshareAllowed ? (
              <div className="space-y-8">
                <label htmlFor={`share-audience-${post.id}`} className="nx-label">
                  {t('post.shareAudience')}
                </label>
                <select
                  id={`share-audience-${post.id}`}
                  value={audience}
                  onChange={(event) => setAudience(event.target.value)}
                  className="nx-input"
                >
                  {REPOST_AUDIENCES.map((value) => (
                    <option key={value} value={value}>
                      {t(`composer.audiences.${value}` as MessageKey)}
                    </option>
                  ))}
                </select>
                <div className="flex flex-wrap gap-8">
                  <button
                    type="button"
                    className="nx-btn-primary"
                    disabled={pending}
                    onClick={() =>
                      run(() => sharePost(post.id, { audience }), t('post.reposted'), 'repost')
                    }
                  >
                    {t('post.repost')}
                  </button>
                  <button
                    type="button"
                    className="nx-btn-secondary"
                    disabled={pending}
                    onClick={() => setMode('quote')}
                  >
                    {t('post.quote')}
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-sm text-text-muted">{t('post.reshareOff')}</p>
            )}

            <div className="flex flex-wrap gap-8 border-t border-border pt-16">
              <button type="button" className="nx-btn-secondary" onClick={() => void copy()}>
                {t('post.copyLink')}
              </button>
              {canNativeShare ? (
                <button
                  type="button"
                  className="nx-btn-secondary"
                  onClick={() => void nativeShare()}
                >
                  {t('post.nativeShare')}
                </button>
              ) : null}
              <button type="button" className="nx-btn-secondary" onClick={() => setMode('send')}>
                {t('post.sendInMessage')}
              </button>
            </div>
            <p className="truncate text-xs text-text-subtle" dir="ltr">
              {url}
            </p>
          </>
        ) : null}

        {mode === 'quote' ? (
          <form
            className="space-y-8"
            onSubmit={(event) => {
              event.preventDefault();
              run(() => sharePost(post.id, { body: quote, audience }), t('post.quoted'), 'quote');
            }}
          >
            <label htmlFor={`quote-${post.id}`} className="nx-label">
              {t('post.quoteLabel')}
            </label>
            <textarea
              id={`quote-${post.id}`}
              value={quote}
              onChange={(event) => setQuote(event.target.value)}
              placeholder={t('post.quotePlaceholder')}
              rows={3}
              className="nx-input resize-y"
            />
            <div className="flex justify-end gap-8">
              <button type="button" className="nx-btn-ghost" onClick={() => setMode('menu')}>
                {t('common.back')}
              </button>
              <button
                type="submit"
                className="nx-btn-primary"
                disabled={pending || quote.trim() === '' || Array.from(quote).length > 5000}
              >
                <span aria-live="polite">
                  {pending ? t('composer.posting') : t('post.quoteSubmit')}
                </span>
              </button>
            </div>
          </form>
        ) : null}

        {mode === 'send' ? (
          <div className="space-y-8">
            <h3 className="text-sm font-semibold text-text">{t('post.sendTo')}</h3>
            {targets === null ? (
              <div className="space-y-8" aria-busy="true">
                <span className="sr-only">{t('common.loading')}</span>
                <div className="nx-skeleton h-40 w-full" />
                <div className="nx-skeleton h-40 w-full" />
              </div>
            ) : targets === 'error' ? (
              <div role="alert" className="space-y-8">
                <p className="text-sm text-text">{t('post.conversationsLoadError')}</p>
                <button type="button" className="nx-btn-secondary" onClick={() => setTargets(null)}>
                  {t('common.retry')}
                </button>
              </div>
            ) : targets.length === 0 ? (
              <p className="text-sm text-text-muted">{t('post.noConversations')}</p>
            ) : (
              <ul className="max-h-[40vh] divide-y divide-border overflow-y-auto">
                {targets.map((target) => (
                  <li
                    key={target.id}
                    className="flex flex-wrap items-center justify-between gap-8 py-8"
                  >
                    <span className="min-w-0 truncate text-sm text-text">{target.title}</span>
                    {unconfirmedTargets[target.id] ? (
                      <div className="flex flex-wrap gap-4">
                        <a href={`/messages/${target.id}`} className="nx-btn-ghost text-xs">
                          {t('messages.reviewConversation')}
                        </a>
                        {sameScope(unconfirmedTargets[target.id]) ? (
                          <>
                            <button
                              type="button"
                              disabled={pending}
                              className="nx-btn-secondary text-xs"
                              onClick={() => checkTarget(target)}
                            >
                              {t('messages.checkSentMessage')}
                            </button>
                            {unconfirmedTargets[target.id]?.replayAvailable ? (
                              <button
                                type="button"
                                disabled={pending}
                                className="nx-btn-secondary text-xs"
                                onClick={() => retryTarget(target)}
                              >
                                {t('messages.retrySameMessage')}
                              </button>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="nx-btn-secondary min-h-0 shrink-0 px-12 py-4 text-xs"
                      disabled={
                        pending ||
                        !targetViewer ||
                        !targetLink ||
                        Boolean(unconfirmedTargets[target.id])
                      }
                      onClick={() => sendTarget(target)}
                    >
                      {t('common.send')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="nx-btn-ghost" onClick={() => setMode('menu')}>
              {t('common.back')}
            </button>
          </div>
        ) : null}

        <div aria-live="polite">
          {status ? (
            <p
              role={status.tone === 'error' ? 'alert' : undefined}
              className={`text-sm ${status.tone === 'error' ? 'text-danger' : 'text-success'}`}
            >
              {status.text}
            </p>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
