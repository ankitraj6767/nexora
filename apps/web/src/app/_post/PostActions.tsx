'use client';

import Link from 'next/link';
import { useEffect, useOptimistic, useRef, useState, useTransition } from 'react';
import type { PostView } from '@/lib/types';
import { compactCount } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { setReaction } from './post-actions';
import { reactionGlyph, reactionLabel, useReactionTypes } from './reactions';
import { ReactionsDialog } from './ReactionsDialog';
import { ShareDialog } from './ShareDialog';
import { useAnalytics } from '../_analytics/AnalyticsProvider';

/**
 * The action row under a post: react (with every configured type), see who reacted, comment, share.
 *
 * <h2>Optimistic, with a real rollback</h2>
 * Brief §81 permits optimistic updates for safe operations and a reaction qualifies — it is trivially
 * reversible and `PUT` is idempotent. The shown state is `useOptimistic` layered over a `confirmed` state that
 * only the server's reply moves. When the call fails the transition ends, the optimistic layer is discarded,
 * and what remains is the last *confirmed* state — a genuine rollback. (Layering over the `post` prop alone
 * was not one: on any page other than the feed nothing revalidates the prop, so a successful reaction would
 * visibly "roll back" to the stale count.)
 *
 * <h2>Choosing a type: hover, long-press, or the keyboard</h2>
 * The main button toggles the viewer's reaction (Like by default, or removes whatever they chose). The picker
 * opens on hover after a short delay with a mouse, on a long press with touch, and from the adjacent "Choose a
 * reaction" button for keyboards and screen readers — hover and long-press are shortcuts, never the only
 * way. Inside the picker the arrow keys move between reactions (mirrored for right-to-left), Enter/Space picks,
 * Escape closes and returns focus. Each option is a toggle button with `aria-pressed`.
 */
const HOVER_DELAY_MS = 450;
const LONG_PRESS_MS = 450;

interface Confirmed {
  count: number;
  own: string | undefined;
}

export function PostActions({
  post,
  interactive,
  showCommentLink = true,
}: {
  post: PostView;
  /** False for an anonymous reader: counts as text, and one sign-in link instead of the controls. */
  interactive: boolean;
  showCommentLink?: boolean;
}) {
  const { t, formatLocale } = useLocale();
  const types = useReactionTypes();
  const [confirmed, setConfirmed] = useState<Confirmed>({
    count: post.reactionCount,
    own: post.viewerReaction,
  });
  // A fresh server render (revalidation, navigation) is newer than anything confirmed locally.
  useEffect(() => {
    setConfirmed({ count: post.reactionCount, own: post.viewerReaction });
  }, [post.reactionCount, post.viewerReaction]);

  const { track } = useAnalytics();
  const [optimistic, applyOptimistic] = useOptimistic(
    confirmed,
    (state: Confirmed, next: string | undefined): Confirmed => ({
      // Switching type leaves the total alone; only adding or removing moves it — as the server does.
      count: state.count + (next ? 1 : 0) - (state.own ? 1 : 0),
      own: next,
    }),
  );
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [reactorsOpen, setReactorsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [origin, setOrigin] = useState('');
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const chooserRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      if (pressTimer.current) clearTimeout(pressTimer.current);
    },
    [],
  );

  // Focus the viewer's current reaction (or the first) when the picker opens from the keyboard.
  useEffect(() => {
    if (!pickerOpen) {
      return;
    }
    const buttons = pickerRef.current?.querySelectorAll<HTMLButtonElement>('button');
    const current = Array.from(buttons ?? []).find(
      (button) => button.getAttribute('aria-pressed') === 'true',
    );
    if (pickerRef.current?.contains(document.activeElement) === false) {
      (current ?? buttons?.[0])?.focus({ preventScroll: true });
    }
  }, [pickerOpen]);

  // Outside click closes the picker.
  useEffect(() => {
    if (!pickerOpen) {
      return;
    }
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !pickerRef.current?.contains(target) &&
        !toggleRef.current?.contains(target) &&
        !chooserRef.current?.contains(target)
      ) {
        setPickerOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [pickerOpen]);

  const choose = (next: string | undefined) => {
    setError(null);
    setPickerOpen(false);
    const previous = optimistic.own;
    startTransition(async () => {
      applyOptimistic(next);
      try {
        const result = await setReaction(post.id, next ?? null);
        if (result.ok && next && next !== previous) {
          track('reaction_added', {
            targetType: 'POST',
            targetId: post.id,
            reactionType: next,
            ...(previous ? { previousType: previous } : {}),
          });
        }
        if (result.ok && result.state) {
          setConfirmed({ count: result.state.total, own: result.state.ownReaction });
        } else if (!result.ok) {
          setError(result.error ?? t('post.reactionFailed'));
        }
      } catch {
        // The action never reached the server (offline, a dropped connection). A rejected promise inside a
        // transition would otherwise escalate to the error boundary and take the page down for a reaction.
        setError(navigator.onLine ? t('post.reactionFailed') : t('common.offline'));
      }
    });
  };

  const url = `${origin}/p/${post.id}`;
  const countText = optimistic.count > 0 ? compactCount(optimistic.count, formatLocale) : undefined;

  if (!interactive) {
    return (
      <div className="flex flex-wrap items-center gap-12 text-sm text-text-muted">
        <span>{t('public.reactions', { count: post.reactionCount })}</span>
        <span>{t('public.comments', { count: post.commentCount })}</span>
        <Link href="/login" className="nx-focusable rounded-sm text-accent-text hover:underline">
          {t('public.signInToReact')}
        </Link>
      </div>
    );
  }

  const own = optimistic.own;
  const closePicker = (returnFocus: boolean) => {
    setPickerOpen(false);
    if (returnFocus) {
      chooserRef.current?.focus();
    }
  };

  const onPickerKey = (event: React.KeyboardEvent) => {
    const buttons = Array.from(
      pickerRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const rtl = document.documentElement.dir === 'rtl';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (event.key === 'Escape') {
      event.preventDefault();
      closePicker(true);
    } else if (event.key === forward || event.key === backward) {
      event.preventDefault();
      const step = event.key === forward ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      buttons[event.key === 'Home' ? 0 : buttons.length - 1]?.focus();
    } else if (event.key === 'Tab') {
      closePicker(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-4">
      <div
        className="relative flex items-center"
        onPointerEnter={(event) => {
          if (event.pointerType !== 'mouse') return;
          hoverTimer.current = setTimeout(() => setPickerOpen(true), HOVER_DELAY_MS);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'mouse') return;
          if (hoverTimer.current) clearTimeout(hoverTimer.current);
        }}
      >
        <button
          ref={toggleRef}
          type="button"
          disabled={pending}
          aria-pressed={Boolean(own)}
          aria-label={own ? t('post.removeReaction') : t('post.like')}
          onPointerDown={(event) => {
            if (event.pointerType === 'mouse') return;
            longPressed.current = false;
            pressTimer.current = setTimeout(() => {
              longPressed.current = true;
              setPickerOpen(true);
            }, LONG_PRESS_MS);
          }}
          onPointerUp={() => {
            if (pressTimer.current) clearTimeout(pressTimer.current);
          }}
          onPointerCancel={() => {
            if (pressTimer.current) clearTimeout(pressTimer.current);
          }}
          // A long press opened the picker; the click that follows must not also toggle.
          onClick={() => {
            // A click is a decision; the hover that preceded it should not then pop the picker open.
            if (hoverTimer.current) clearTimeout(hoverTimer.current);
            if (longPressed.current) {
              longPressed.current = false;
              return;
            }
            choose(own ? undefined : 'LIKE');
          }}
          onContextMenu={(event) => {
            // Long-press on touch raises a context menu on some platforms; the picker is what was asked for.
            if (pickerOpen) event.preventDefault();
          }}
          className={`nx-btn-ghost select-none px-12 ${own ? 'text-accent' : ''}`}
        >
          <span aria-hidden="true">{own ? reactionGlyph(t, own) : '♡'}</span>
          {own ? <span className="text-xs">{reactionLabel(t, own)}</span> : null}
        </button>
        <button
          ref={chooserRef}
          type="button"
          disabled={pending}
          aria-expanded={pickerOpen}
          aria-haspopup="true"
          aria-label={t('post.chooseReaction')}
          onClick={() => setPickerOpen((value) => !value)}
          className="nx-btn-ghost min-w-0 px-4 text-xs"
        >
          <span aria-hidden="true">▾</span>
        </button>

        {pickerOpen ? (
          <div
            ref={pickerRef}
            // A toolbar: a row of buttons navigated with the arrow keys, which is exactly the ARIA toolbar
            // pattern (and why the key handler lives on this element).
            role="toolbar"
            aria-label={t('post.chooseReaction')}
            onKeyDown={onPickerKey}
            className="absolute bottom-full start-0 z-popover mb-4 flex animate-pop-in gap-2 rounded-full border border-border bg-surface-raised p-4 shadow-lg"
          >
            {types.map((key) => {
              const pressed = own === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={pressed}
                  aria-label={t('post.reactWith', { reaction: reactionLabel(t, key) })}
                  title={reactionLabel(t, key)}
                  onClick={() => choose(pressed ? undefined : key)}
                  className={`nx-focusable flex size-40 items-center justify-center rounded-full text-xl transition-transform duration-fast hover:scale-125 ${
                    pressed ? 'bg-accent-subtle' : ''
                  }`}
                >
                  <span aria-hidden="true">{reactionGlyph(t, key)}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {countText ? (
        <button
          type="button"
          onClick={() => setReactorsOpen(true)}
          className="nx-btn-ghost px-8 text-xs"
          aria-label={`${t('post.reactionCount', { count: optimistic.count })}. ${t('post.whoReacted')}`}
        >
          {countText}
        </button>
      ) : null}

      {showCommentLink ? (
        <Link href={`/p/${post.id}`} className="nx-btn-ghost px-12">
          <span aria-hidden="true">💬</span>
          <span>
            {post.commentCount > 0 ? compactCount(post.commentCount, formatLocale) : ''}
            <span className="sr-only"> {t('post.comments')}</span>
          </span>
        </Link>
      ) : null}

      <button type="button" onClick={() => setShareOpen(true)} className="nx-btn-ghost px-12">
        <span aria-hidden="true">↗</span>
        <span className="text-xs">{t('post.share')}</span>
        {post.shareCount > 0 ? (
          <span className="text-xs text-text-muted">
            {compactCount(post.shareCount, formatLocale)}
          </span>
        ) : null}
      </button>

      {error ? (
        <p role="alert" className="basis-full text-xs text-danger">
          {error}
        </p>
      ) : null}

      <ReactionsDialog
        postId={post.id}
        open={reactorsOpen}
        onClose={() => setReactorsOpen(false)}
      />
      <ShareDialog post={post} open={shareOpen} onClose={() => setShareOpen(false)} url={url} />
    </div>
  );
}
