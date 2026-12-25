'use client';

import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState, useTransition } from 'react';
import type { PostView } from '@/lib/types';
import { compactCount } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { setReaction } from './post-actions';
import {
  resolveReactionProjection,
  type ReactionSnapshot,
} from '../(app)/messages/[conversationId]/message-reaction-projection';
import { reactionGlyph, reactionLabel, useReactionTypes, useReactionViewer } from './reactions';
import { ReactionsDialog } from './ReactionsDialog';
import { ShareDialog } from './ShareDialog';
import { useAnalytics } from '../_analytics/AnalyticsProvider';

/**
 * The action row under a post: react (with every configured type), see who reacted, comment, share.
 *
 * <h2>Only confirmed counts and own reactions</h2>
 * The action returns an exact target-bound aggregate and the viewer's intended reaction. Until then
 * the last confirmed projection stays visible. Equivalent stale props cannot overwrite the receipt;
 * a genuinely new authorized projection retires it. Unknown writes require review, not replay.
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

interface PostActionProps {
  post: PostView;
  interactive: boolean;
  showCommentLink?: boolean;
}
export function PostActions(props: PostActionProps) {
  const viewerId = useReactionViewer();
  return (
    <ScopedPostActions
      key={(viewerId ?? 'anonymous') + ':' + props.post.id}
      {...props}
      viewerId={viewerId}
    />
  );
}
function ScopedPostActions({
  post,
  interactive,
  showCommentLink = true,
  viewerId,
}: PostActionProps & { viewerId?: string }) {
  const { t, formatLocale } = useLocale();
  const types = useReactionTypes();
  const [snapshot, setSnapshot] = useState<ReactionSnapshot | null>(null);
  const source = { count: post.reactionCount, own: post.viewerReaction ?? null };
  const sourceRef = useRef(source);
  useLayoutEffect(() => {
    sourceRef.current = { count: post.reactionCount, own: post.viewerReaction ?? null };
  }, [post.reactionCount, post.viewerReaction]);
  const resolved = resolveReactionProjection(source, snapshot);
  if (resolved.retire) setSnapshot(null);
  const shown = resolved.shown;
  const { track } = useAnalytics();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const locked = useRef(false);
  const visit = useRef(0);
  useLayoutEffect(
    () => () => {
      visit.current += 1;
    },
    [viewerId, post.id],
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
    if (!viewerId || locked.current || unconfirmed || (next !== undefined && !types.includes(next)))
      return;
    locked.current = true;
    const currentVisit = visit.current;
    const previous = shown.own;
    const before = source;
    setError(null);
    setPickerOpen(false);
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (pressTimer.current) clearTimeout(pressTimer.current);
    startTransition(async () => {
      try {
        const result = await setReaction(post.id, next ?? null, viewerId);
        if (visit.current !== currentVisit) return;
        if (
          result.ok &&
          result.state &&
          Number.isSafeInteger(result.state.total) &&
          result.state.total >= 0 &&
          (result.state.ownReaction ?? null) === (next ?? null)
        ) {
          setSnapshot({
            previous: [sourceRef.current, before, shown],
            receipt: { count: result.state.total, own: next ?? null },
          });
          if (next && next !== previous)
            track('reaction_added', {
              targetType: 'POST',
              targetId: post.id,
              reactionType: next,
              ...(previous ? { previousType: previous } : {}),
            });
          locked.current = false;
        } else if (
          result.ok ||
          result.code === 'POST_REACTION_UNCONFIRMED' ||
          result.code === 'POST_REACTION_SCOPE_CHANGED'
        ) {
          setUnconfirmed(true);
          setError(t('post.reactionUnconfirmed'));
        } else {
          setError(result.error ?? t('post.reactionFailed'));
          locked.current = false;
        }
      } catch {
        if (visit.current !== currentVisit) return;
        setUnconfirmed(true);
        setError(t('post.reactionUnconfirmed'));
      }
    });
  };

  const url = `${origin}/p/${post.id}`;
  const countText = shown.count > 0 ? compactCount(shown.count, formatLocale) : undefined;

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

  const own = shown.own;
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
          if (event.pointerType !== 'mouse' || locked.current || unconfirmed || !viewerId) return;
          hoverTimer.current = setTimeout(() => {
            if (!locked.current) setPickerOpen(true);
          }, HOVER_DELAY_MS);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'mouse') return;
          if (hoverTimer.current) clearTimeout(hoverTimer.current);
        }}
      >
        <button
          ref={toggleRef}
          type="button"
          disabled={pending || unconfirmed || !viewerId || (!own && !types.includes('LIKE'))}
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
          disabled={pending || unconfirmed || !viewerId}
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
                  disabled={pending || unconfirmed || !viewerId}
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
          aria-label={`${t('post.reactionCount', { count: shown.count })}. ${t('post.whoReacted')}`}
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
        <div role="alert" className="basis-full text-xs text-danger">
          {error}
          {unconfirmed ? (
            <a href={`/p/${encodeURIComponent(post.id)}`} className="nx-focusable ms-4 underline">
              {t('post.reviewPost')}
            </a>
          ) : null}
        </div>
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
