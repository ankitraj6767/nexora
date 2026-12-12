'use client';

import { useEffect, useRef } from 'react';
import { useLocale } from '@/i18n/client';
import { Dialog } from './Dialog';

/**
 * A full-screen image viewer for post and message photos.
 *
 * <h2>Keyboard and focus</h2>
 * Built on `Dialog`, so the page behind is inert (focus cannot leave, a screen reader cannot wander), Escape
 * closes, and focus returns to the thumbnail that opened it. Left/Right move between images — mirrored in a
 * right-to-left layout, where "next" is to the left — and Home/End jump to the ends. Focus starts on the close
 * button, the one control every visitor needs.
 *
 * <h2>What is shown</h2>
 * The largest rendition the server offered, with the author's description beneath it (or "No description",
 * so a sighted reader knows the author did not write one rather than that it failed to load). The image's own
 * `alt` is the same description, so a screen reader hears it once, from the image.
 */
export interface LightboxImage {
  src: string;
  srcSet?: string;
  alt: string;
  width?: number;
  height?: number;
}

export function Lightbox({
  images,
  index,
  onIndex,
  onClose,
}: {
  images: LightboxImage[];
  /** The open image, or null when closed. */
  index: number | null;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const { t, dir } = useLocale();
  const closeRef = useRef<HTMLButtonElement>(null);
  const open = index !== null && images[index] !== undefined;
  const image = open ? images[index] : undefined;
  const total = images.length;

  useEffect(() => {
    if (open) {
      closeRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    const close = closeRef.current;
    if (!open || total !== 1 || !close) return;

    // A refresh can remove a focused navigation button without closing the selected image.
    const dialog = close.closest('dialog');
    if (
      !dialog?.open ||
      close.getClientRects().length === 0 ||
      getComputedStyle(close).visibility !== 'visible'
    ) {
      return;
    }
    const active = dialog.ownerDocument.activeElement;
    if (active === dialog || !dialog.contains(active)) close.focus();
  }, [open, total]);

  const go = (step: number) => {
    if (index === null || total < 2) return;
    onIndex((index + step + total) % total);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const next = dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const previous = dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    if (event.key === next) {
      event.preventDefault();
      go(1);
    } else if (event.key === previous) {
      event.preventDefault();
      go(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      onIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onIndex(total - 1);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={t('lightbox.label')} size="full" bare>
      {image && index !== null ? (
        // Arrow/Home/End bubble up from the viewer's buttons (focus is always on one of them); the container
        // takes no focus of its own.
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions
        <div
          className="flex h-full flex-col bg-[rgba(0,0,0,0.92)] text-[#F1F3F7]"
          onKeyDown={onKeyDown}
        >
          <div className="flex items-center justify-between gap-12 p-12">
            <p className="text-sm" aria-live="polite">
              {total > 1 ? t('lightbox.counter', { n: index + 1, total }) : null}
            </p>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label={t('lightbox.close')}
              className="nx-focusable flex size-40 items-center justify-center rounded-full text-lg hover:bg-[rgba(255,255,255,0.12)]"
            >
              <span aria-hidden="true">✕</span>
            </button>
          </div>

          <div className="relative flex min-h-0 flex-1 items-center justify-center px-12">
            {total > 1 ? (
              <button
                type="button"
                onClick={() => go(-1)}
                aria-label={t('lightbox.previous')}
                className="nx-focusable absolute start-12 z-raised flex size-48 items-center justify-center rounded-full bg-[rgba(0,0,0,0.5)] text-xl hover:bg-[rgba(255,255,255,0.16)]"
              >
                <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                  ‹
                </span>
              </button>
            ) : null}
            {/* eslint-disable-next-line @next/next/no-img-element -- signed, short-lived URLs; see PostMedia. */}
            <img
              key={image.src}
              src={image.src}
              srcSet={image.srcSet}
              sizes="100vw"
              alt={image.alt}
              width={image.width}
              height={image.height}
              className="max-h-full max-w-full animate-fade-in object-contain"
            />
            {total > 1 ? (
              <button
                type="button"
                onClick={() => go(1)}
                aria-label={t('lightbox.next')}
                className="nx-focusable absolute end-12 z-raised flex size-48 items-center justify-center rounded-full bg-[rgba(0,0,0,0.5)] text-xl hover:bg-[rgba(255,255,255,0.16)]"
              >
                <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                  ›
                </span>
              </button>
            ) : null}
          </div>

          <p aria-hidden="true" className="mx-auto max-w-prose p-16 text-center text-sm">
            {image.alt || t('lightbox.noAlt')}
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}
