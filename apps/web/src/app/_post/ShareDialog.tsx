'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import type { PostView } from '@/lib/types';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { Dialog } from '../_ui/Dialog';
import { sendPostToConversation, sharePost, shareTargets, type ShareTarget } from './post-actions';
import { useAnalytics } from '../_analytics/AnalyticsProvider';
import type { ShareChannel } from '@/lib/analytics/catalogue';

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
  const [unconfirmedTargets, setUnconfirmedTargets] = useState<string[]>([]);
  const sending = useRef(false);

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
    }
  }, [open]);

  useEffect(() => {
    if (mode !== 'send' || targets !== null) {
      return;
    }
    let cancelled = false;
    void shareTargets().then(
      (result) => {
        if (cancelled) return;
        setTargets(result.ok && result.targets && result.viewerId ? result.targets : 'error');
        setTargetViewer(result.ok && result.viewerId ? result.viewerId : null);
      },
      () => {
        if (!cancelled) setTargets('error');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [mode, targets]);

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

  function sendTarget(target: ShareTarget) {
    if (!targetViewer || sending.current || unconfirmedTargets.includes(target.id)) return;
    sending.current = true;
    setStatus(null);
    startTransition(async () => {
      try {
        const result = await sendPostToConversation(
          post.id,
          target.id,
          targetViewer,
          crypto.randomUUID(),
        );
        if (result.ok) {
          track('share_created', { postId: post.id, channel: 'dm' });
          setStatus({ tone: 'ok', text: t('post.sent', { name: target.title }) });
          setMode('menu');
        } else if (
          result.code === 'MESSAGE_WRITE_UNCONFIRMED' ||
          result.code === 'DRAFT_SCOPE_CHANGED'
        ) {
          setUnconfirmedTargets((current) => [...current, target.id]);
          setStatus({ tone: 'error', text: t('messages.messageWriteUnconfirmed') });
        } else setStatus({ tone: 'error', text: result.error ?? t('common.genericError') });
      } catch {
        setUnconfirmedTargets((current) => [...current, target.id]);
        setStatus({ tone: 'error', text: t('messages.messageWriteUnconfirmed') });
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
                  <li key={target.id} className="flex items-center justify-between gap-8 py-8">
                    <span className="min-w-0 truncate text-sm text-text">{target.title}</span>
                    {unconfirmedTargets.includes(target.id) ? (
                      <a href={`/messages/${target.id}`} className="nx-btn-ghost text-xs">
                        {t('messages.reviewConversation')}
                      </a>
                    ) : null}
                    <button
                      type="button"
                      className="nx-btn-secondary min-h-0 shrink-0 px-12 py-4 text-xs"
                      disabled={pending || !targetViewer || unconfirmedTargets.includes(target.id)}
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
