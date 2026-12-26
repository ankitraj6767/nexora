'use client';
import { useState } from 'react';
import { liveGifExpiry, type CommentGifPreview as Gif } from '@/lib/comment-gif-preview';

/** Animated media is deliberately revealed by the reviewer. A successful load is not approval. */
export function CommentGifPreview({
  gif,
  onReady,
}: {
  gif: Gif;
  onReady?: (url: string | null) => void;
}) {
  const [opened, setOpened] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  if (gif.status !== 'available')
    return (
      <p className="mt-8 text-sm text-text-muted" role="alert">
        The GIF preview is unavailable. This is not a complete view of the comment.
      </p>
    );
  const show = opened === gif.url && failed !== gif.url;
  return (
    <div className="mt-8 space-y-4">
      {show ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- native signed GIF; load/error are passive media lifecycle events, not interaction */}
          <img
            src={gif.url}
            alt={gif.altText?.trim() ? gif.altText : 'Comment GIF animation'}
            referrerPolicy="no-referrer"
            className="max-h-80 max-w-full object-contain rounded bg-surface-sunken"
            onLoad={() => {
              if (liveGifExpiry(gif.expiresAt)) onReady?.(gif.url);
              else {
                setFailed(gif.url);
                onReady?.(null);
              }
            }}
            onError={() => {
              setFailed(gif.url);
              onReady?.(null);
            }}
          />
          <button
            type="button"
            className="nx-btn-secondary text-xs"
            onClick={() => {
              setOpened(null);
              onReady?.(null);
            }}
          >
            Hide GIF animation
          </button>
        </>
      ) : failed === gif.url ? (
        <p role="alert" className="text-sm text-text-muted">
          The GIF could not be loaded. Refresh this comment before reviewing it.
        </p>
      ) : (
        <button
          type="button"
          className="nx-btn-secondary text-xs"
          onClick={() => {
            if (!liveGifExpiry(gif.expiresAt)) {
              setFailed(gif.url);
              onReady?.(null);
              return;
            }
            onReady?.(null);
            setOpened(gif.url);
          }}
        >
          Show GIF animation
        </button>
      )}
      {gif.altText ? (
        <p className="text-xs text-text-muted break-words">Description: {gif.altText}</p>
      ) : null}
    </div>
  );
}
