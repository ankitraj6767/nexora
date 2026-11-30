'use client';

import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useT } from '@/i18n/client';
import {
  nudge,
  positionFromPointer,
  positionPercent,
  type PlacedSticker,
  type StickerPosition,
} from '@/lib/story-stickers';

/**
 * A preview of the story frame where each sticker can be dragged into place, or focused and nudged with the
 * arrow keys (Shift for larger steps, Home/End and PageUp/PageDown for the safe area's edges).
 *
 * Positions are the sticker's centre as fractions of the frame, clamped to the kind's safe area by the pure
 * helpers in `lib/story-stickers.ts` — the same geometry the viewer uses, so what the author sees here is where
 * the sticker lands. Each sticker is a button whose accessible name says where it is, and a polite live region
 * announces the new position after every move.
 */
export function StickerPositioner({
  stickers,
  onMove,
  backdrop,
}: {
  stickers: PlacedSticker[];
  onMove: (key: string, position: StickerPosition) => void;
  /** What the frame shows behind the stickers: the text story's colour and words, or nothing for a photo. */
  backdrop?: { color?: string; text?: string };
}) {
  const t = useT();
  const hintId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const dragging = useRef<{ key: string; pointerId: number } | null>(null);
  const [announcement, setAnnouncement] = useState('');

  /** What a screen reader calls the sticker: the handle, or the poll with its question. */
  const nameOf = (sticker: PlacedSticker) =>
    sticker.kind === 'POLL'
      ? sticker.label
        ? t('stories.stickers.position.pollNamed', { question: sticker.label })
        : t('stories.stickers.position.poll')
      : sticker.label;

  const announce = (sticker: PlacedSticker, position: StickerPosition) => {
    const percent = positionPercent(position);
    setAnnouncement(
      t('stories.stickers.position.moved', { label: nameOf(sticker), x: percent.x, y: percent.y }),
    );
  };

  const moveTo = (sticker: PlacedSticker, clientX: number, clientY: number) => {
    const rect = frame.current?.getBoundingClientRect();
    if (!rect) return null;
    const next = positionFromPointer(sticker.kind, clientX, clientY, rect);
    onMove(sticker.key, next);
    return next;
  };

  const onPointerDown = (sticker: PlacedSticker) => (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = { key: sticker.key, pointerId: event.pointerId };
  };

  const onPointerMove = (sticker: PlacedSticker) => (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragging.current;
    if (!drag) return;
    if (drag.key !== sticker.key || drag.pointerId !== event.pointerId) return;
    moveTo(sticker, event.clientX, event.clientY);
  };

  const onPointerEnd = (sticker: PlacedSticker) => (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragging.current;
    if (!drag) return;
    if (drag.key !== sticker.key || drag.pointerId !== event.pointerId) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const next = event.type === 'pointerup' ? moveTo(sticker, event.clientX, event.clientY) : null;
    announce(sticker, next ?? sticker.position);
  };

  const onKeyDown = (sticker: PlacedSticker) => (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = nudge(sticker.kind, sticker.position, event.key, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    onMove(sticker.key, next);
    announce(sticker, next);
  };

  if (stickers.length === 0) return null;

  return (
    <div className="space-y-8">
      <p id={hintId} className="text-xs text-text-muted">
        {t('stories.stickers.position.hint')}
      </p>
      <div
        ref={frame}
        role="group"
        aria-label={t('stories.stickers.position.preview')}
        aria-describedby={hintId}
        className="relative mx-auto aspect-[9/16] w-[256px] max-w-full select-none overflow-hidden rounded-xl bg-surface-sunken"
        style={backdrop?.color ? { backgroundColor: backdrop.color } : undefined}
      >
        {backdrop?.text ? (
          <p className="absolute inset-0 flex items-center justify-center whitespace-pre-wrap p-24 text-center text-base font-semibold text-text-on-accent">
            {backdrop.text}
          </p>
        ) : null}
        {stickers.map((sticker) => {
          const percent = positionPercent(sticker.position);
          return (
            <button
              key={sticker.key}
              type="button"
              data-testid={`sticker-handle-${sticker.key}`}
              className="nx-focusable absolute min-h-tap min-w-tap -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-md bg-surface/95 px-8 py-4 text-sm font-semibold text-text shadow-sm active:cursor-grabbing"
              // Physical left/top, as the viewer places them: a point on the picture does not mirror.
              style={{ left: `${sticker.position.x * 100}%`, top: `${sticker.position.y * 100}%` }}
              aria-label={t('stories.stickers.position.moveLabel', {
                label: nameOf(sticker),
                x: percent.x,
                y: percent.y,
              })}
              onPointerDown={onPointerDown(sticker)}
              onPointerMove={onPointerMove(sticker)}
              onPointerUp={onPointerEnd(sticker)}
              onPointerCancel={onPointerEnd(sticker)}
              onKeyDown={onKeyDown(sticker)}
            >
              <span dir="auto" className="block max-w-[160px] truncate">
                {sticker.kind === 'POLL' ? t('stories.stickers.position.poll') : sticker.label}
              </span>
            </button>
          );
        })}
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
