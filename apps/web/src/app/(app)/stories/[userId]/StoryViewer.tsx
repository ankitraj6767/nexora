'use client';

import type { ReasonOption } from '@/lib/types';
import { ReportDialog } from '@/app/(app)/ReportDialog';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { StoryView } from '@/lib/types';
import { relativeTime } from '@/lib/format';
import { markStoryViewed } from '../../stories-actions';
import { VideoPlayer } from '../../VideoPlayer';
import type { MediaView } from '@/lib/types';
import { useLocale } from '@/i18n/client';
import { StoryViewersDialog } from './StoryViewersDialog';
import { StoryStickers } from './StoryStickers';
import { StoryInteractions } from './StoryInteractions';
import { useAnalytics } from '../../../_analytics/AnalyticsProvider';
import { useDataSaver } from '../../../_data-saver/DataSaverProvider';
import { useReactionViewer } from '@/app/_post/reactions';
import { storyArchiveOwner } from '@/lib/story-archive-receipt';
import { canonicalInboxBefore } from '@/lib/inbox-navigation';
import { Dialog } from '../../../_ui/Dialog';
import { deleteOwnStory } from './story-delete-action';

const CURRENT_STORIES = '/stories';
const CURRENT_ARCHIVE = '/stories/archive';

/**
 * A photo frame: the largest web-sized rendition, covering the frame — or, under data saver, the medium one, which
 * still fills a phone-sized frame at about a quarter of the bytes.
 */
function StoryPhoto({ media }: { media: MediaView }) {
  const { t } = useLocale();
  const saving = useDataSaver();
  const renditions = media.renditions ?? [];
  const chosen =
    (saving ? undefined : renditions.find((rendition) => rendition.variant === 'LARGE')) ??
    renditions.find((rendition) => rendition.variant === 'MEDIUM') ??
    renditions.find((rendition) => rendition.variant === 'SMALL') ??
    renditions[renditions.length - 1];
  if (media.status !== 'READY' || !chosen) {
    return <p className="relative text-sm text-text-muted">{t('stories.processingPhoto')}</p>;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={chosen.url}
      alt={media.altText ?? ''}
      className="absolute inset-0 h-full w-full object-cover"
    />
  );
}

/**
 * Steps through one author's live stories.
 *
 * Each frame is marked viewed as it is shown — the real `POST /stories/{id}/views`, which is what
 * populates the author's viewer list. Advancing past the last frame returns to the tray. Photo frames show
 * the photo; video frames play (the tap zones sit beside the player's controls, not over them).
 */
export function StoryViewer({
  frames,
  viewerId,
  reportOptions = [],
  exitHref = '/stories',
  heading,
}: {
  frames: StoryView[];
  viewerId?: string;
  reportOptions?: ReasonOption[];
  /** Where advancing past the last frame goes — the tray by default, the profile for a highlight. */
  exitHref?: string;
  /** Shown above the author's name, e.g. a highlight's title. */
  heading?: string;
}) {
  const router = useRouter();
  const { t } = useLocale();
  const [index, setIndex] = useState(0);
  const [viewersSelection, setViewersSelection] = useState<{
    owner: string;
    storyId: string;
    createdAt: string;
  } | null>(null);
  const viewersSelectionRef = useRef<typeof viewersSelection>(null);
  const closeViewers = () => {
    viewersSelectionRef.current = null;
    setViewersSelection(null);
  };

  const frame = frames[index];
  const activeViewer = useReactionViewer();
  const originalViewer = useRef(viewerId);
  const previouslyCurrent = useRef(activeViewer === viewerId && storyArchiveOwner(viewerId));
  const scopeRetired = useRef(false);
  if (
    originalViewer.current !== viewerId ||
    (storyArchiveOwner(originalViewer.current) &&
      activeViewer !== undefined &&
      activeViewer !== originalViewer.current) ||
    (previouslyCurrent.current && activeViewer !== originalViewer.current)
  )
    scopeRetired.current = true;
  if (!scopeRetired.current && activeViewer === viewerId && storyArchiveOwner(viewerId))
    previouslyCurrent.current = true;
  const alive = useRef(false);
  const [mounted, setMounted] = useState(false);
  const currentFrame = useRef(frame?.id);
  currentFrame.current = frame?.id;
  if (
    viewersSelectionRef.current &&
    (viewersSelectionRef.current.storyId !== frame?.id ||
      viewersSelectionRef.current.createdAt !== frame?.createdAt ||
      viewersSelectionRef.current.owner !== viewerId)
  )
    viewersSelectionRef.current = null;
  const currentViewer = useRef(activeViewer);
  currentViewer.current = activeViewer;
  const deleteLock = useRef(false);
  type Selection = Pick<StoryView, 'id' | 'authorId' | 'createdAt' | 'kind'>;
  const selectionRef = useRef<Selection | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [deleteState, setDeleteState] = useState<'idle' | 'pending' | 'confirmed' | 'review'>(
    'idle',
  );
  useEffect(() => {
    alive.current = true;
    setMounted(true);
    return () => {
      alive.current = false;
      selectionRef.current = null;
      viewersSelectionRef.current = null;
    };
  }, []);
  const canDelete =
    mounted &&
    !scopeRetired.current &&
    !deleteLock.current &&
    storyArchiveOwner(viewerId) &&
    activeViewer === viewerId &&
    frame?.authorId === viewerId &&
    storyArchiveOwner(frame.id) &&
    Number.isSafeInteger(frame.viewCount) &&
    frame.viewCount != null &&
    frame.viewCount >= 0 &&
    Boolean(canonicalInboxBefore(frame.createdAt));
  const chooseViewers = () => {
    if (
      !canDelete ||
      !alive.current ||
      scopeRetired.current ||
      deleteLock.current ||
      selectionRef.current ||
      viewersSelectionRef.current ||
      !frame ||
      currentFrame.current !== frame.id ||
      currentViewer.current !== viewerId ||
      !viewerId
    )
      return;
    const selected = { owner: viewerId, storyId: frame.id, createdAt: frame.createdAt };
    viewersSelectionRef.current = selected;
    setViewersSelection(selected);
  };
  const chooseDelete = () => {
    if (
      !canDelete ||
      viewersSelectionRef.current ||
      !alive.current ||
      scopeRetired.current ||
      deleteLock.current ||
      !frame ||
      currentFrame.current !== frame.id ||
      currentViewer.current !== viewerId
    )
      return;
    const next: Selection = {
      id: frame.id,
      authorId: frame.authorId,
      createdAt: frame.createdAt,
      kind: frame.kind,
    };
    selectionRef.current = next;
    setSelection(next);
  };
  const cancelDelete = () => {
    if (deleteLock.current) return;
    selectionRef.current = null;
    setSelection(null);
  };
  const confirmDelete = () => {
    if (
      !selection ||
      selectionRef.current !== selection ||
      !alive.current ||
      scopeRetired.current ||
      deleteLock.current ||
      currentViewer.current !== selection.authorId ||
      currentFrame.current !== selection.id ||
      selection.authorId !== viewerId
    )
      return;
    const captured = selection;
    deleteLock.current = true;
    selectionRef.current = null;
    setSelection(null);
    setDeleteState('pending');
    void (async () => {
      try {
        const receipt = await deleteOwnStory({
          owner: captured.authorId,
          storyId: captured.id,
          createdAt: captured.createdAt,
          kind: captured.kind,
        });
        if (alive.current && !scopeRetired.current)
          setDeleteState(receipt.kind === 'confirmed' ? 'confirmed' : 'review');
      } catch {
        if (alive.current && !scopeRetired.current) setDeleteState('review');
      }
    })();
  };
  const { track } = useAnalytics();
  // When the current frame appeared, and whether it has already counted as completed.
  const shownAt = useRef(0);
  const completed = useRef<string | null>(null);

  // Mark the visible frame viewed. Keyed on the frame id so each is marked once as it appears.
  useEffect(() => {
    if (frame && !deleteLock.current && !scopeRetired.current) {
      void markStoryViewed(frame.id, true);
      shownAt.current = performance.now();
      track('story_viewed', { storyId: frame.id, authorId: frame.authorId, position: index });
    }
  }, [frame, index, track]);

  /** A frame is complete when its video played to the end, or when the viewer moved on from a still frame. */
  const complete = (story: StoryView, position: number) => {
    if (deleteLock.current || scopeRetired.current || completed.current === story.id) {
      return;
    }
    completed.current = story.id;
    track('story_completed', {
      storyId: story.id,
      watchedMs: Math.round(performance.now() - shownAt.current),
      segmentIndex: position,
    });
  };

  if (scopeRetired.current || deleteState !== 'idle') {
    const pending = deleteState === 'pending' && !scopeRetired.current;
    const confirmed = deleteState === 'confirmed' && !scopeRetired.current;
    return (
      <div
        role={pending || confirmed ? 'status' : 'alert'}
        className="nx-card mx-auto max-w-message space-y-12 p-24 text-center"
      >
        <p>
          {t(
            scopeRetired.current
              ? 'stories.storyScopeChanged'
              : pending
                ? 'stories.deletingStory'
                : confirmed
                  ? 'stories.storyDeleted'
                  : 'stories.storyDeleteUnconfirmed',
          )}
        </p>
        {!pending ? (
          <div className="flex flex-wrap justify-center gap-8">
            <a href={CURRENT_STORIES} className="nx-btn-primary">
              {t('stories.backToStories')}
            </a>
            <a href={CURRENT_ARCHIVE} className="nx-btn-secondary">
              {t('stories.archive.title')}
            </a>
          </div>
        ) : null}
      </div>
    );
  }
  if (!frame) {
    return null;
  }

  function next() {
    if (
      deleteLock.current ||
      scopeRetired.current ||
      selectionRef.current ||
      viewersSelectionRef.current
    )
      return;
    if (frame && frame.kind !== 'VIDEO') {
      complete(frame, index);
    }
    if (index + 1 < frames.length) {
      setIndex(index + 1);
    } else {
      router.push(exitHref);
    }
  }

  function prev() {
    if (
      deleteLock.current ||
      scopeRetired.current ||
      selectionRef.current ||
      viewersSelectionRef.current
    )
      return;
    if (index > 0) setIndex(index - 1);
  }

  const background = frame.background?.startsWith('#') ? frame.background : undefined;
  const hasVideoPlayer = frame.kind === 'VIDEO' && Boolean(frame.media);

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

      {heading ? <h2 className="text-base font-semibold text-text">{heading}</h2> : null}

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

        {frame.kind === 'TEXT' || !frame.media ? (
          <div className="relative">
            <p className="whitespace-pre-wrap text-xl font-semibold text-text">
              {frame.textBody ??
                (frame.kind === 'VIDEO' ? t('stories.videoStory') : t('stories.photoStory'))}
            </p>
          </div>
        ) : frame.kind === 'VIDEO' ? (
          <VideoPlayer
            key={frame.id}
            media={frame.media}
            className="absolute inset-0 z-10 h-full w-full"
            autoPlay
            analyticsItemId={frame.id}
            onProgress={(fraction) => {
              if (fraction >= 0.98) {
                complete(frame, index);
              }
            }}
          />
        ) : (
          <StoryPhoto media={frame.media} />
        )}
        {frame.kind !== 'TEXT' && frame.media && frame.textBody ? (
          <p className="absolute inset-x-12 bottom-48 z-20 rounded-md bg-overlay px-8 py-4 text-sm text-text-on-accent">
            {frame.textBody}
          </p>
        ) : null}

        {/*
          The video player owns its frame and its controls. Use the visible navigation below it
          instead of placing keyboard stops behind the video. Still frames keep their tap zones,
          in reading order so "back" remains on the right in RTL.
        */}
        {!hasVideoPlayer ? (
          <>
            <button
              type="button"
              onClick={prev}
              disabled={index === 0}
              aria-label={t('stories.previousStory')}
              className="absolute inset-y-0 start-0 w-1/3 focus-visible:shadow-focus"
            />
            <button
              type="button"
              onClick={next}
              aria-label={t('stories.nextStory')}
              className="absolute inset-y-0 end-0 w-2/3 focus-visible:shadow-focus"
            />
          </>
        ) : null}

        {/* After the tap zones and above them, so a mention or a poll answer is pressable. */}
        <StoryStickers
          key={`stickers-${frame.id}`}
          storyId={frame.id}
          authorId={frame.authorId}
          stickers={frame.stickers}
        />
      </div>

      {/*
        Reactions and replies, for somebody else's story that is still live. `viewCount` is only sent to the
        author, so its absence is what says this frame is not the viewer's own.
      */}
      {frame.viewCount == null && new Date(frame.expiresAt).getTime() > Date.now() ? (
        <StoryInteractions story={frame} />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <button type="button" onClick={prev} disabled={index === 0} className="nx-btn-ghost px-12">
          {t('common.previous')}
        </button>
        {/* An exact current own frame is necessary before exposing private viewers. */}
        {canDelete ? (
          <button
            type="button"
            onClick={chooseViewers}
            className="nx-btn-ghost px-12 text-xs"
            aria-haspopup="dialog"
          >
            {t('stories.viewers')}
          </button>
        ) : null}
        {viewerId &&
        frame.authorId !== viewerId &&
        frame.viewCount == null &&
        new Date(frame.expiresAt).getTime() > Date.now() ? (
          <ReportDialog
            key={`${viewerId}:${frame.id}`}
            targetType="STORY"
            targetId={frame.id}
            expectedViewerId={viewerId}
            targetLabel={t('reportHistory.storyTarget')}
            sourceSurface="STORY_VIEWER"
            reasons={reportOptions}
            compact
          />
        ) : null}
        {canDelete ? (
          <button
            type="button"
            onClick={chooseDelete}
            className="nx-btn-ghost px-12 text-sm text-danger"
            aria-haspopup="dialog"
          >
            {t('stories.deleteStory')}
          </button>
        ) : null}
        <button type="button" onClick={next} className="nx-btn-ghost px-12">
          {index + 1 < frames.length ? t('common.next') : t('common.done')}
        </button>
      </div>
      {selection ? (
        <Dialog
          open
          title={t('stories.deleteStoryTitle')}
          description={t('stories.deleteStoryDetail')}
          onClose={cancelDelete}
          size="sm"
        >
          <div className="flex flex-wrap justify-end gap-8">
            <button type="button" className="nx-btn-secondary" onClick={cancelDelete}>
              {t('common.cancel')}
            </button>
            <button type="button" className="nx-btn-danger" onClick={confirmDelete}>
              {t('stories.deleteStoryConfirm')}
            </button>
          </div>
        </Dialog>
      ) : null}
      {canDelete &&
      viewersSelectionRef.current === viewersSelection &&
      viewersSelection?.owner === viewerId &&
      viewersSelection.storyId === frame.id &&
      viewersSelection.createdAt === frame.createdAt ? (
        <StoryViewersDialog
          key={`${viewersSelection.owner}:${viewersSelection.storyId}:${viewersSelection.createdAt}`}
          {...viewersSelection}
          open
          onClose={closeViewers}
        />
      ) : null}
    </div>
  );
}
