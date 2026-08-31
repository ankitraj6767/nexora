'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { StoryView } from '@/lib/types';
import { relativeTime } from '@/lib/format';
import { markStoryViewed } from '../../stories-actions';

/**
 * Steps through one author's live stories.
 *
 * Each frame is marked viewed as it is shown — the real `POST /stories/{id}/views`, which is what
 * populates the author's viewer list. Advancing past the last frame returns to the tray. Only text
 * stories render their content in the web client today; image and video frames show a placeholder,
 * because there is no media rendition endpoint wired here yet.
 */
export function StoryViewer({ frames }: { frames: StoryView[] }) {
  const router = useRouter();
  const [index, setIndex] = useState(0);

  const frame = frames[index];

  // Mark the visible frame viewed. Keyed on the frame id so each is marked once as it appears.
  useEffect(() => {
    if (frame) {
      void markStoryViewed(frame.id, true);
    }
  }, [frame]);

  if (!frame) {
    return null;
  }

  function next() {
    if (index + 1 < frames.length) {
      setIndex(index + 1);
    } else {
      router.push('/stories');
    }
  }

  function prev() {
    if (index > 0) setIndex(index - 1);
  }

  const background = frame.background?.startsWith('#') ? frame.background : undefined;

  return (
    <div className="mx-auto flex max-w-message flex-col gap-12">
      {/* Progress segments, one per frame. */}
      <div className="flex gap-4" aria-hidden="true">
        {frames.map((f, i) => (
          <span
            key={f.id}
            className={`h-2 flex-1 rounded-full ${i <= index ? 'bg-accent' : 'bg-border'}`}
          />
        ))}
      </div>

      <div className="flex items-center justify-between text-sm">
        <span className="font-semibold text-text">{frame.authorDisplayName}</span>
        <span className="text-xs text-text-muted">
          {relativeTime(frame.createdAt)} · {index + 1}/{frames.length}
        </span>
      </div>

      <div
        className="relative flex aspect-[9/16] max-h-[70vh] items-center justify-center overflow-hidden rounded-xl p-24 text-center"
        style={background ? { backgroundColor: background } : undefined}
      >
        {!background ? (
          <div className="absolute inset-0 bg-accent-subtle" aria-hidden="true" />
        ) : null}

        <div className="relative">
          {frame.kind === 'TEXT' ? (
            <p className="whitespace-pre-wrap text-xl font-semibold text-text">{frame.textBody}</p>
          ) : (
            <p className="text-sm text-text-muted">
              {frame.kind === 'IMAGE' ? 'Photo story' : 'Video story'} — open the Nexora app to view
              media.
            </p>
          )}
        </div>

        {/* Tap zones: left third goes back, the rest advances. Buttons, so they are keyboard-reachable. */}
        <button
          type="button"
          onClick={prev}
          aria-label="Previous story"
          className="absolute inset-y-0 left-0 w-1/3 focus-visible:shadow-focus"
        />
        <button
          type="button"
          onClick={next}
          aria-label="Next story"
          className="absolute inset-y-0 right-0 w-2/3 focus-visible:shadow-focus"
        />
      </div>

      <div className="flex items-center justify-between">
        <button type="button" onClick={prev} disabled={index === 0} className="nx-btn-ghost px-12">
          Previous
        </button>
        {frame.viewCount != null ? (
          <span className="text-xs text-text-muted">{frame.viewCount} viewers</span>
        ) : null}
        <button type="button" onClick={next} className="nx-btn-ghost px-12">
          {index + 1 < frames.length ? 'Next' : 'Done'}
        </button>
      </div>
    </div>
  );
}
