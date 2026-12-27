'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { appendOwnStoryArchive } from '@/lib/story-archive-receipt';
import { readOwnStoryArchive, readOwnHighlights, readOwnHighlight } from './story-archive-reads';
import { createOwnHighlight } from './highlight-create-action';
import { addOwnHighlightSelection } from './highlight-add-action';
import { removeOwnHighlightStory, type HighlightRemoveReceipt } from './highlight-remove-action';
import {
  updateOwnHighlightField,
  type HighlightUpdateField,
  type HighlightUpdateReceipt,
} from './highlight-update-action';
import { useLocale } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { absoluteTime } from '@/lib/format';
import type { Audience, StoryHighlightView, StoryView } from '@/lib/types';
import { Dialog } from '../../../_ui/Dialog';
import { StoryThumb } from '../../../_stories/StoryThumb';
import {
  deleteOwnHighlight,
  type HighlightDeleteSelection,
  type HighlightDeleteReceipt,
} from './highlight-delete-action';
import { reorderOwnHighlights, type HighlightReorderReceipt } from './highlight-reorder-action';

const AUDIENCES: { value: Audience; label: MessageKey }[] = [
  { value: 'PUBLIC', label: 'composer.audiences.PUBLIC' },
  { value: 'FOLLOWERS', label: 'composer.audiences.FOLLOWERS' },
  { value: 'FRIENDS', label: 'composer.audiences.FRIENDS' },
  { value: 'CLOSE_FRIENDS', label: 'composer.audiences.CLOSE_FRIENDS' },
];

/** The same ceiling the server enforces (`StoryHighlightRules.TITLE_MAX`). */
const TITLE_MAX = 40;
// Review must be a fresh ordinary document read, not a hash or stale Flight patch.
const CURRENT_ARCHIVE = '/stories/archive';

/**
 * The archive grid with selection, and the caller's highlights with every management action the API offers:
 * create from a selection, add to an existing one, rename, change audience, reorder, edit its stories, delete.
 *
 * Every write goes to the server and the list is replaced with what it returns, so the order and counts shown
 * are the server's rather than a local guess.
 */
export function ArchiveManager({
  ownerId,
  initialStories,
  initialCursor,
  initialHighlights,
  profileHref,
}: {
  ownerId: string;
  initialStories: StoryView[];
  initialCursor?: string;
  initialHighlights: StoryHighlightView[] | null;
  profileHref?: string;
}) {
  const { t, formatLocale } = useLocale();
  const [stories, setStories] = useState<StoryView[]>(initialStories);
  const [cursor, setCursor] = useState<string | undefined>(initialCursor);
  const [pageError, setPageError] = useState<string | null>(null);
  const [loadingMore, startLoadingMore] = useTransition();
  const [archiveDenied, setArchiveDenied] = useState<string | null>(null);
  const loadingPage = useRef(false);

  const [highlights, setHighlights] = useState<StoryHighlightView[] | null>(initialHighlights);
  const [highlightsError, setHighlightsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const viewer = useReactionViewer();
  const originalOwner = useRef(ownerId);
  const retired = useRef(false);
  const alive = useRef(false);
  const [mounted, setMounted] = useState(false);
  if (viewer !== originalOwner.current || ownerId !== originalOwner.current) retired.current = true;
  useEffect(() => {
    alive.current = true;
    setMounted(true);
    return () => {
      alive.current = false;
    };
  }, []);
  const selectionLock = useRef(false);
  const [selectionBusy, setSelectionBusy] = useState(false);
  const [selectionReview, setSelectionReview] = useState(false);
  const [createEpoch, setCreateEpoch] = useState(0);
  const ownerCurrent = () => alive.current && !retired.current;
  const canAct = () => ownerCurrent() && !selectionLock.current;
  const retire = () => {
    if (!ownerCurrent()) return;
    retired.current = true;
    setArchiveDenied(t('stories.archive.loadError'));
  };
  const beginScopedWrite = () => {
    if (!canAct() || saving) return false;
    selectionLock.current = true;
    setSelectionBusy(true);
    setStatus(null);
    return true;
  };
  const finishScopedChange = (
    receipt:
      | HighlightRemoveReceipt
      | HighlightUpdateReceipt
      | HighlightReorderReceipt
      | HighlightDeleteReceipt,
    success: MessageKey,
    unknown: MessageKey,
  ) => {
    if (!ownerCurrent()) return;
    setSelectionBusy(false);
    if (receipt.kind === 'retired') {
      retire();
      return;
    }
    if (receipt.kind === 'confirmed') {
      setHighlights(receipt.items);
      setHighlightsError(receipt.items === null ? t('stories.highlights.loadError') : null);
      setStatus(t(success));
      selectionLock.current = false;
    } else if (receipt.kind === 'rejected') {
      setStatus(t('stories.highlights.saveFailed'));
      selectionLock.current = false;
    } else {
      setSelectionReview(true);
      setStatus(t(unknown));
    }
  };
  const finishRemoval = (receipt: HighlightRemoveReceipt) =>
    finishScopedChange(
      receipt,
      'stories.highlights.removed',
      'stories.highlights.removeUnconfirmed',
    );
  const finishUpdate = (receipt: HighlightUpdateReceipt) =>
    finishScopedChange(receipt, 'stories.highlights.saved', 'stories.highlights.updateUnconfirmed');
  const finishReorder = (receipt: HighlightReorderReceipt) =>
    finishScopedChange(
      receipt,
      'stories.highlights.reordered',
      'stories.highlights.reorderUnconfirmed',
    );
  const finishDelete = (receipt: HighlightDeleteReceipt) =>
    finishScopedChange(
      receipt,
      'stories.highlights.deleted',
      'stories.highlights.deleteUnconfirmed',
    );
  const seenCursors = useRef(new Set(initialCursor ? [initialCursor] : []));

  const loadMore = () => {
    if (!canAct() || !cursor || loadingMore || loadingPage.current || archiveDenied) return;
    const requestedCursor = cursor;
    loadingPage.current = true;
    setPageError(null);
    startLoadingMore(async () => {
      try {
        const result = await readOwnStoryArchive(ownerId, requestedCursor);
        if (!canAct()) return;
        if (result.kind === 'retired' || (result.kind === 'ready' && result.owner !== ownerId)) {
          retire();
          return;
        }
        if (result.kind !== 'ready') {
          setPageError(t('stories.archive.loadError'));
          return;
        }
        const next = appendOwnStoryArchive(stories, result.value.items);
        if (
          !next ||
          (result.value.nextCursor && seenCursors.current.has(result.value.nextCursor))
        ) {
          setPageError(t('stories.archive.loadError'));
          return;
        }
        if (result.value.nextCursor) seenCursors.current.add(result.value.nextCursor);
        setStories(next);
        setCursor(result.value.nextCursor ?? undefined);
      } catch {
        // A rejected read action did not return an outcome. Keep the last confirmed selection and
        // exact cursor, without replaying it automatically or letting it reach the route boundary.
        if (canAct()) setPageError(t('stories.archive.loadError'));
      } finally {
        loadingPage.current = false;
      }
    });
  };

  const loadingHighlights = useRef(false);
  const refreshHighlights = () => {
    if (!canAct() || loadingHighlights.current) return;
    loadingHighlights.current = true;
    setHighlightsError(null);
    startSaving(async () => {
      try {
        const result = await readOwnHighlights(ownerId);
        if (!canAct()) return;
        if (result.kind === 'retired' || (result.kind === 'ready' && result.owner !== ownerId)) {
          retire();
          return;
        }
        if (result.kind !== 'ready') {
          setHighlights(null);
          setHighlightsError(t('stories.highlights.loadError'));
          return;
        }
        setHighlights(result.value);
      } catch {
        if (canAct()) {
          setHighlights(null);
          setHighlightsError(t('stories.highlights.loadError'));
        }
      } finally {
        loadingHighlights.current = false;
      }
    });
  };

  const toggle = (storyId: string) => {
    if (!canAct()) return;
    setSelected((current) =>
      current.includes(storyId) ? current.filter((id) => id !== storyId) : [...current, storyId],
    );
  };

  const addSelectionTo = (highlightId: string) => {
    if (
      !canAct() ||
      saving ||
      selected.length < 1 ||
      selected.length > 100 ||
      !selected.every((id) =>
        stories.some((story) => story.id === id && story.authorId === ownerId),
      ) ||
      !highlights?.some((item) => item.id === highlightId && item.ownerId === ownerId)
    )
      return;
    const storyIds = [...selected];
    selectionLock.current = true;
    setSelectionBusy(true);
    setStatus(null);
    void (async () => {
      try {
        const result = await addOwnHighlightSelection({ owner: ownerId, highlightId, storyIds });
        if (!ownerCurrent()) return;
        if (result.kind === 'retired') {
          retire();
          return;
        }
        if (result.kind === 'confirmed') {
          if (result.confirmedCount !== storyIds.length) {
            setSelectionReview(true);
            setStatus(t('stories.highlights.addUnconfirmed'));
            return;
          }
          setHighlights(result.items);
          setHighlightsError(result.items === null ? t('stories.highlights.loadError') : null);
          setSelected([]);
          setDialogOpen(false);
          setCreateEpoch((epoch) => epoch + 1);
          setStatus(t('stories.highlights.added'));
          selectionLock.current = false;
        } else if (result.kind === 'rejected') {
          setStatus(t('stories.highlights.saveFailed'));
          selectionLock.current = false;
        } else {
          setSelectionReview(true);
          const count =
            result.kind === 'review' &&
            typeof result.confirmedCount === 'number' &&
            Number.isSafeInteger(result.confirmedCount) &&
            result.confirmedCount >= 0 &&
            result.confirmedCount <= storyIds.length
              ? result.confirmedCount
              : null;
          setStatus(
            count === null
              ? t('stories.highlights.addUnconfirmed')
              : t('stories.highlights.addPartial', { count, total: storyIds.length }),
          );
        }
      } catch {
        if (ownerCurrent()) {
          setSelectionReview(true);
          setStatus(t('stories.highlights.addUnconfirmed'));
        }
      } finally {
        if (ownerCurrent()) setSelectionBusy(false);
      }
    })();
  };

  const createFromSelection = (title: string, audience: Audience) => {
    if (
      !canAct() ||
      saving ||
      selected.length < 1 ||
      selected.length > 100 ||
      !selected.every((id) =>
        stories.some((story) => story.id === id && story.authorId === ownerId),
      )
    )
      return;
    const storyIds = [...selected];
    selectionLock.current = true;
    setSelectionBusy(true);
    setStatus(null);
    void (async () => {
      try {
        const result = await createOwnHighlight({ owner: ownerId, title, audience, storyIds });
        if (!ownerCurrent()) return;
        if (result.kind === 'retired') {
          retire();
          return;
        }
        if (result.kind === 'confirmed') {
          // The independent current list can be unavailable even after a confirmed creation.
          setHighlights(result.items);
          setHighlightsError(result.items === null ? t('stories.highlights.loadError') : null);
          setSelected([]);
          setDialogOpen(false);
          setCreateEpoch((epoch) => epoch + 1);
          setStatus(t('stories.highlights.created'));
          selectionLock.current = false;
        } else if (result.kind === 'rejected') {
          setStatus(t('stories.highlights.saveFailed'));
          selectionLock.current = false;
        } else {
          setSelectionReview(true);
          setStatus(t('stories.highlights.createUnconfirmed'));
        }
      } catch {
        if (ownerCurrent()) {
          setSelectionReview(true);
          setStatus(t('stories.highlights.createUnconfirmed'));
        }
      } finally {
        if (ownerCurrent()) setSelectionBusy(false);
      }
    })();
  };

  if (archiveDenied || retired.current) {
    return (
      <div role="alert" className="nx-card p-24 text-center">
        <p className="text-base text-text">{archiveDenied ?? t('stories.archive.loadError')}</p>
        <a href={CURRENT_ARCHIVE} className="nx-btn-secondary mt-8">
          {t('common.retry')}
        </a>
      </div>
    );
  }

  return (
    <fieldset
      disabled={!mounted || selectionBusy || selectionReview}
      className="min-w-0 space-y-24 border-0 p-0"
    >
      <p aria-live="polite" className="sr-only">
        {status ?? ''}
      </p>

      <HighlightsManager
        ownerId={ownerId}
        ownerCurrent={ownerCurrent}
        beginScopedWrite={beginScopedWrite}
        finishRemoval={finishRemoval}
        finishUpdate={finishUpdate}
        finishReorder={finishReorder}
        finishDelete={finishDelete}
        canAct={canAct}
        onRetired={retire}
        highlights={highlights}
        error={highlightsError}
        busy={saving || selectionBusy || selectionReview}
        profileHref={profileHref}
        onRetry={refreshHighlights}
      />

      <section aria-labelledby="archive-stories" className="space-y-12">
        <div className="flex flex-wrap items-center justify-between gap-8">
          <h2 id="archive-stories" className="text-lg">
            {t('stories.archive.storiesHeading')}
          </h2>
          {selected.length > 0 ? (
            <div className="flex items-center gap-8">
              <span className="text-sm text-text-muted">
                {t('stories.archive.selected', { count: selected.length })}
              </span>
              <button
                type="button"
                className="nx-btn-ghost px-12 text-sm"
                onClick={() => setSelected([])}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="nx-btn-primary"
                aria-haspopup="dialog"
                onClick={() => setDialogOpen(true)}
              >
                {t('stories.archive.addToHighlight')}
              </button>
            </div>
          ) : (
            <p className="text-sm text-text-muted">{t('stories.archive.selectHint')}</p>
          )}
        </div>

        {status && !dialogOpen ? (
          <div
            role={selectionReview ? 'alert' : 'status'}
            className="space-y-4 rounded-md bg-surface-hover px-12 py-8 text-sm text-text"
          >
            <p>{status}</p>
            {selectionReview ? (
              <a
                href={CURRENT_ARCHIVE}
                target="_blank"
                rel="noreferrer"
                className="nx-focusable underline"
              >
                {t('stories.highlights.reviewArchive')}
              </a>
            ) : null}
          </div>
        ) : null}

        {stories.length === 0 && !cursor ? (
          <div className="nx-card p-32 text-center">
            <h3 className="text-lg">{t('stories.archive.emptyTitle')}</h3>
            <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
              {t('stories.archive.emptyBody')}
            </p>
            <Link href="/stories/new" className="nx-btn-primary mt-16">
              {t('stories.addStory')}
            </Link>
          </div>
        ) : (
          <ul className="grid grid-cols-3 gap-8 sm:grid-cols-4 md:grid-cols-5">
            {stories.map((story) => {
              const isSelected = selected.includes(story.id);
              const date = absoluteTime(story.createdAt, formatLocale);
              return (
                <li key={story.id}>
                  <button
                    type="button"
                    onClick={() => toggle(story.id)}
                    aria-pressed={isSelected}
                    aria-label={t('stories.archive.storyLabel', { date })}
                    className={`nx-focusable relative block w-full overflow-hidden rounded-md ${
                      isSelected ? 'ring-2 ring-accent' : ''
                    }`}
                  >
                    <StoryThumb
                      kind={story.kind}
                      media={story.media}
                      background={story.background}
                      text={story.kind === 'TEXT' ? story.textBody : null}
                      className="aspect-[9/16] w-full"
                    />
                    <span className="absolute inset-x-0 bottom-0 bg-overlay px-4 py-2 text-2xs text-text-on-accent">
                      {date}
                    </span>
                    {isSelected ? (
                      <span
                        aria-hidden="true"
                        className="absolute end-4 top-4 flex size-20 items-center justify-center rounded-full bg-accent text-2xs text-text-on-accent"
                      >
                        ✓
                      </span>
                    ) : null}
                  </button>
                  {mounted && !selectionBusy && !selectionReview && story.authorId === ownerId ? (
                    <a
                      href={`/stories/view/${story.id}`}
                      aria-label={
                        t('stories.archive.viewStoryLabel', { date }) +
                        (story.kind === 'TEXT' && story.textBody ? ': ' + story.textBody : '')
                      }
                      className="nx-focusable mt-4 flex min-h-tap items-center justify-center rounded-sm px-4 text-center text-xs font-medium text-accent-text hover:bg-surface-hover"
                    >
                      {t('stories.archive.viewStory')}
                    </a>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {pageError ? (
          <div role="alert" className="space-y-4 text-center text-sm text-text">
            <p>{pageError}</p>
            <a href={CURRENT_ARCHIVE} className="nx-focusable underline">
              {t('stories.archive.title')}
            </a>
          </div>
        ) : null}
        {cursor ? (
          <div className="text-center">
            <button
              type="button"
              className="nx-btn-secondary"
              aria-disabled={loadingMore}
              aria-busy={loadingMore}
              onClick={loadMore}
            >
              {t(loadingMore ? 'common.loading' : pageError ? 'common.retry' : 'stories.loadMore')}
            </button>
          </div>
        ) : null}
      </section>

      <AddToHighlightDialog
        key={createEpoch}
        open={dialogOpen}
        onClose={() => {
          if (!selectionBusy) setDialogOpen(false);
        }}
        highlights={highlights ?? []}
        count={selected.length}
        busy={saving || selectionBusy}
        reviewRequired={selectionReview}
        status={status}
        onAdd={addSelectionTo}
        onCreate={createFromSelection}
      />
    </fieldset>
  );
}

function AddToHighlightDialog({
  reviewRequired,
  status,
  open,
  onClose,
  highlights,
  count,
  busy,
  onAdd,
  onCreate,
}: {
  reviewRequired: boolean;
  status: string | null;
  open: boolean;
  onClose: () => void;
  highlights: StoryHighlightView[];
  count: number;
  busy: boolean;
  onAdd: (highlightId: string) => void;
  onCreate: (title: string, audience: Audience) => void;
}) {
  const { t } = useLocale();
  const titleId = useId();
  const audienceId = useId();
  const [title, setTitle] = useState('');
  const [audience, setAudience] = useState<Audience>('FOLLOWERS');

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('stories.archive.addToHighlight')}
      description={t('stories.archive.selected', { count })}
    >
      <div className="space-y-16">
        {status ? (
          <div role="alert" className="space-y-4 text-sm text-text">
            <p>{status}</p>
            {reviewRequired ? (
              <a
                href={CURRENT_ARCHIVE}
                target="_blank"
                rel="noreferrer"
                className="nx-focusable underline"
              >
                {t('stories.highlights.reviewArchive')}
              </a>
            ) : null}
          </div>
        ) : null}
        {highlights.length > 0 ? (
          <ul className="space-y-4" aria-label={t('stories.highlights.existing')}>
            {highlights.map((highlight) => (
              <li key={highlight.id}>
                <button
                  type="button"
                  disabled={busy || reviewRequired}
                  onClick={() => onAdd(highlight.id)}
                  className="nx-focusable flex w-full items-center gap-8 rounded-md p-8 text-start hover:bg-surface-hover"
                >
                  <StoryThumb
                    kind={highlight.cover?.kind ?? 'TEXT'}
                    media={highlight.cover?.media}
                    background={highlight.cover?.background}
                    className="size-40 rounded-full"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-text">
                    {highlight.title}
                  </span>
                  <span className="text-xs text-text-muted">
                    {t('stories.highlights.count', { count: highlight.storyCount })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        <form
          className="space-y-12 border-t border-border pt-12"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && !reviewRequired && title.trim()) onCreate(title.trim(), audience);
          }}
        >
          <h3 className="text-sm font-semibold text-text">{t('stories.highlights.newTitle')}</h3>
          <div>
            <label htmlFor={titleId} className="nx-label">
              {t('stories.highlights.name')}
            </label>
            <input
              id={titleId}
              className="nx-input"
              value={title}
              disabled={busy || reviewRequired}
              maxLength={TITLE_MAX}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={audienceId} className="nx-label">
              {t('stories.whoCanSee')}
            </label>
            <select
              id={audienceId}
              className="nx-input"
              value={audience}
              disabled={busy || reviewRequired}
              onChange={(event) => setAudience(event.target.value as Audience)}
            >
              {AUDIENCES.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.label)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="nx-btn-primary"
              disabled={busy || reviewRequired || title.trim().length === 0}
            >
              {busy ? t('common.loading') : t('stories.highlights.create')}
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}

function HighlightsManager({
  ownerCurrent,
  beginScopedWrite,
  finishRemoval,
  finishUpdate,
  finishReorder,
  finishDelete,
  ownerId,
  canAct,
  onRetired,
  highlights,
  error,
  busy,
  profileHref,
  onRetry,
}: {
  ownerCurrent: () => boolean;
  beginScopedWrite: () => boolean;
  finishRemoval: (receipt: HighlightRemoveReceipt) => void;
  finishUpdate: (receipt: HighlightUpdateReceipt) => void;
  finishReorder: (receipt: HighlightReorderReceipt) => void;
  finishDelete: (receipt: HighlightDeleteReceipt) => void;
  ownerId: string;
  canAct: () => boolean;
  onRetired: () => void;
  highlights: StoryHighlightView[] | null;
  error: string | null;
  busy: boolean;
  profileHref?: string;
  onRetry: () => void;
}) {
  const { t } = useLocale();
  const [reorderReview, setReorderReview] = useState(false);

  const move = (index: number, delta: number) => {
    if (busy || !canAct() || !highlights) return;
    const target = index + delta;
    if (target < 0 || target >= highlights.length) return;
    const baseline = highlights.map((row) => row.id),
      desired = [...baseline];
    const [moved] = desired.splice(index, 1);
    if (!moved) return;
    desired.splice(target, 0, moved);
    if (!beginScopedWrite()) return;
    void (async () => {
      let result: HighlightReorderReceipt;
      try {
        result = await reorderOwnHighlights({ owner: ownerId, baseline, desired });
      } catch {
        result = { kind: 'review' };
      }
      if (!ownerCurrent()) return;
      if (
        result.kind === 'confirmed' &&
        (result.items.length !== desired.length ||
          result.items.some(
            (row, i) => row.ownerId !== ownerId || row.id !== desired[i] || row.position !== i,
          ))
      )
        result = { kind: 'review' };
      setReorderReview(result.kind === 'review');
      finishReorder(result);
    })();
  };

  return (
    <section aria-labelledby="archive-highlights" className="space-y-12">
      <div className="flex flex-wrap items-center justify-between gap-8">
        <h2 id="archive-highlights" className="text-lg">
          {t('stories.highlights.title')}
        </h2>
        {profileHref ? (
          <Link href={profileHref} className="nx-btn-ghost px-12 text-sm">
            {t('stories.highlights.viewOnProfile')}
          </Link>
        ) : null}
      </div>

      {reorderReview ? (
        <div role="alert" className="nx-card space-y-4 p-12 text-sm text-text">
          <p>{t('stories.highlights.reorderUnconfirmed')}</p>
          <a
            href={CURRENT_ARCHIVE}
            target="_blank"
            rel="noreferrer"
            className="nx-focusable underline"
          >
            {t('stories.highlights.reviewArchive')}
          </a>
        </div>
      ) : null}
      {error || highlights === null ? (
        <div role="alert" className="nx-card space-y-8 p-16 text-center">
          <p className="text-sm text-text">{error ?? t('stories.highlights.loadError')}</p>
          <button type="button" className="nx-btn-secondary" onClick={onRetry} disabled={busy}>
            {t('common.retry')}
          </button>
        </div>
      ) : highlights.length === 0 ? (
        <p className="nx-card p-16 text-sm text-text-muted">
          {t('stories.highlights.emptyManage')}
        </p>
      ) : (
        <ul className="space-y-8">
          {highlights.map((highlight, index) => (
            <HighlightRow
              key={highlight.id}
              ownerId={ownerId}
              ownerCurrent={ownerCurrent}
              beginScopedWrite={beginScopedWrite}
              finishRemoval={finishRemoval}
              finishUpdate={finishUpdate}
              finishDelete={finishDelete}
              canAct={canAct}
              onRetired={onRetired}
              highlight={highlight}
              first={index === 0}
              last={index === highlights.length - 1}
              busy={busy}
              onMove={(delta) => move(index, delta)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function HighlightRow({
  ownerCurrent,
  beginScopedWrite,
  finishRemoval,
  finishUpdate,
  finishDelete,
  ownerId,
  canAct,
  onRetired,
  highlight,
  first,
  last,
  busy,
  onMove,
}: {
  ownerCurrent: () => boolean;
  beginScopedWrite: () => boolean;
  finishRemoval: (receipt: HighlightRemoveReceipt) => void;
  finishUpdate: (receipt: HighlightUpdateReceipt) => void;
  finishDelete: (receipt: HighlightDeleteReceipt) => void;
  ownerId: string;
  canAct: () => boolean;
  onRetired: () => void;
  highlight: StoryHighlightView;
  first: boolean;
  last: boolean;
  busy: boolean;
  onMove: (delta: number) => void;
}) {
  const { t, formatLocale } = useLocale();
  const titleId = useId();
  const audienceId = useId();
  const [title, setTitle] = useState(highlight.title);
  const titleBase = useRef(highlight.title);
  const [deleteDraft, setDeleteDraft] = useState<HighlightDeleteSelection | null>(null);
  const [deleteReview, setDeleteReview] = useState(false);
  const [editing, setEditing] = useState(false);
  const [items, setItems] = useState<StoryView[] | null>(null);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [removeReview, setRemoveReview] = useState(false);
  const [updateReview, setUpdateReview] = useState(false);
  const [audienceDraft, setAudienceDraft] = useState<Audience | null>(null);
  const [pending, startTransition] = useTransition();
  const disabled = busy || pending;

  const save = (field: HighlightUpdateField, value: string) => {
    if (disabled || !canAct()) return;
    const expected =
      field === 'title'
        ? titleBase.current
        : field === 'audience'
          ? (highlight.audience ?? null)
          : (highlight.cover?.storyId ?? null);
    if (
      value === expected ||
      (field === 'coverStoryId' &&
        !items?.some((row) => row.id === value && row.authorId === ownerId)) ||
      !beginScopedWrite()
    )
      return;
    if (field === 'audience') setAudienceDraft(value as Audience);
    void (async () => {
      let result: HighlightUpdateReceipt;
      try {
        result = await updateOwnHighlightField({
          owner: ownerId,
          highlightId: highlight.id,
          field,
          expected,
          value,
        });
      } catch {
        result = { kind: 'review' };
      }
      if (!ownerCurrent()) return;
      if (result.kind === 'confirmed') {
        const row = result.detail.highlight;
        const actual =
          field === 'title'
            ? row.title
            : field === 'audience'
              ? (row.audience ?? null)
              : (row.cover?.storyId ?? null);
        if (
          row.id !== highlight.id ||
          row.ownerId !== ownerId ||
          actual !== value ||
          (field === 'coverStoryId' &&
            !result.detail.stories.some(
              (story) => story.id === value && story.authorId === ownerId,
            ))
        )
          result = { kind: 'review' };
      }
      if (result.kind === 'confirmed') {
        const current =
          result.items?.find((item) => item.id === highlight.id) ?? result.detail.highlight;
        // A cover/audience save must not erase an unrelated unsaved rename draft.
        if (field === 'title' || title === titleBase.current) {
          titleBase.current = current.title;
          setTitle(current.title);
        }
        setAudienceDraft(null);
        setItems(result.detail.stories);
        setItemsError(null);
        setUpdateReview(false);
      } else if (result.kind === 'rejected') {
        setAudienceDraft(null);
      } else if (result.kind === 'review') {
        setUpdateReview(true);
      }
      finishUpdate(result);
    })();
  };

  const loadingItems = useRef(false);
  const loadItems = () => {
    if (!canAct() || loadingItems.current) return;
    loadingItems.current = true;
    setItems(null);
    setItemsError(null);
    startTransition(async () => {
      try {
        const result = await readOwnHighlight(ownerId, highlight.id);
        if (!canAct()) return;
        if (result.kind === 'retired' || (result.kind === 'ready' && result.owner !== ownerId)) {
          onRetired();
          return;
        }
        if (result.kind !== 'ready') {
          setItemsError(t('stories.highlights.loadError'));
          return;
        }
        setItems(result.value.stories);
      } catch {
        if (canAct()) setItemsError(t('stories.highlights.loadError'));
      } finally {
        loadingItems.current = false;
      }
    });
  };

  const remove = (storyId: string) => {
    if (
      disabled ||
      !canAct() ||
      !items?.some((story) => story.id === storyId && story.authorId === ownerId) ||
      !beginScopedWrite()
    )
      return;
    void (async () => {
      let result: HighlightRemoveReceipt;
      try {
        result = await removeOwnHighlightStory({
          owner: ownerId,
          highlightId: highlight.id,
          storyId,
        });
      } catch {
        result = { kind: 'review' };
      }
      if (!ownerCurrent()) return;
      if (
        result.kind === 'confirmed' &&
        (result.detail.highlight.id !== highlight.id ||
          result.detail.highlight.ownerId !== ownerId ||
          result.detail.stories.some((row) => row.id === storyId || row.authorId !== ownerId))
      ) {
        result = { kind: 'review' };
      }
      if (result.kind === 'confirmed') {
        setItems(result.detail.stories);
        setItemsError(null);
        setRemoveReview(false);
      } else if (result.kind === 'review') {
        setRemoveReview(true);
      }
      finishRemoval(result);
    })();
  };

  const chooseDelete = () => {
    if (disabled || !canAct() || !highlight.audience) return;
    setDeleteDraft({
      title: highlight.title,
      audience: highlight.audience,
      storyCount: highlight.storyCount,
      coverStoryId: highlight.cover?.storyId ?? null,
      updatedAt: highlight.updatedAt,
    });
  };
  const destroy = () => {
    if (disabled || !canAct() || !deleteDraft || !beginScopedWrite()) return;
    const expected = { ...deleteDraft };
    void (async () => {
      let result: HighlightDeleteReceipt;
      try {
        result = await deleteOwnHighlight({ owner: ownerId, highlightId: highlight.id, expected });
      } catch {
        result = { kind: 'review' };
      }
      if (!ownerCurrent()) return;
      if (
        result.kind === 'confirmed' &&
        result.items.some((row) => row.ownerId !== ownerId || row.id === highlight.id)
      )
        result = { kind: 'review' };
      if (result.kind === 'confirmed' || result.kind === 'rejected') setDeleteDraft(null);
      if (result.kind === 'review') setDeleteReview(true);
      finishDelete(result);
    })();
  };

  return (
    <li className="nx-card space-y-12 p-12">
      <div className="flex flex-wrap items-center gap-12">
        <StoryThumb
          kind={highlight.cover?.kind ?? 'TEXT'}
          media={highlight.cover?.media}
          background={highlight.cover?.background}
          className="size-48 rounded-full"
        />
        <form
          className="flex min-w-0 flex-1 items-end gap-8"
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim() && title.trim() !== highlight.title) save('title', title.trim());
          }}
        >
          <div className="min-w-0 flex-1">
            <label htmlFor={titleId} className="nx-label">
              {t('stories.highlights.name')}
            </label>
            <input
              id={titleId}
              className="nx-input"
              value={title}
              maxLength={TITLE_MAX}
              onChange={(event) => {
                if (title === highlight.title) titleBase.current = highlight.title;
                setTitle(event.target.value);
              }}
            />
          </div>
          <button
            type="submit"
            className="nx-btn-secondary"
            disabled={disabled || !title.trim() || title.trim() === highlight.title}
          >
            {t('stories.highlights.rename')}
          </button>
        </form>
        <div>
          <label htmlFor={audienceId} className="nx-label">
            {t('stories.whoCanSee')}
          </label>
          <select
            id={audienceId}
            className="nx-input"
            value={audienceDraft ?? highlight.audience ?? 'FOLLOWERS'}
            disabled={disabled}
            onChange={(event) => save('audience', event.target.value)}
          >
            {AUDIENCES.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.label)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-8">
        <span className="text-xs text-text-muted">
          {t('stories.highlights.count', { count: highlight.storyCount })}
        </span>
        <Link href={`/stories/highlights/${highlight.id}`} className="nx-btn-ghost px-12 text-sm">
          {t('stories.highlights.play')}
        </Link>
        <button
          type="button"
          className="nx-btn-ghost px-12 text-sm"
          disabled={disabled || first}
          onClick={() => onMove(-1)}
          aria-label={t('stories.highlights.moveEarlier', { title: highlight.title })}
        >
          ↑
        </button>
        <button
          type="button"
          className="nx-btn-ghost px-12 text-sm"
          disabled={disabled || last}
          onClick={() => onMove(1)}
          aria-label={t('stories.highlights.moveLater', { title: highlight.title })}
        >
          ↓
        </button>
        <button
          type="button"
          className="nx-btn-ghost px-12 text-sm"
          aria-expanded={editing}
          onClick={() => {
            const next = !editing;
            setEditing(next);
            if (next && items === null) loadItems();
          }}
        >
          {t('stories.highlights.editStories')}
        </button>
        {deleteDraft ? (
          <>
            <p className="text-xs text-text-muted">
              {t('stories.highlights.confirmDeleteBody', { title: deleteDraft.title })}
            </p>
            <button type="button" className="nx-btn-danger" disabled={disabled} onClick={destroy}>
              {t('stories.highlights.confirmDelete')}
            </button>
            <button
              type="button"
              className="nx-btn-ghost px-12 text-sm"
              disabled={disabled}
              onClick={() => setDeleteDraft(null)}
            >
              {t('common.cancel')}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="nx-btn-ghost px-12 text-sm text-danger"
            disabled={disabled}
            onClick={chooseDelete}
          >
            {t('stories.highlights.delete')}
          </button>
        )}
      </div>

      {deleteReview ? (
        <div role="alert" className="space-y-4 text-sm text-text">
          <p>{t('stories.highlights.deleteUnconfirmed')}</p>
          <a
            href={CURRENT_ARCHIVE}
            target="_blank"
            rel="noreferrer"
            className="nx-focusable underline"
          >
            {t('stories.highlights.reviewArchive')}
          </a>
        </div>
      ) : null}
      {updateReview ? (
        <div role="alert" className="space-y-4 text-sm text-text">
          <p>{t('stories.highlights.updateUnconfirmed')}</p>
          <a
            href={CURRENT_ARCHIVE}
            target="_blank"
            rel="noreferrer"
            className="nx-focusable underline"
          >
            {t('stories.highlights.reviewArchive')}
          </a>
        </div>
      ) : null}
      {removeReview ? (
        <div role="alert" className="space-y-4 text-sm text-text">
          <p>{t('stories.highlights.removeUnconfirmed')}</p>
          <a
            href={CURRENT_ARCHIVE}
            target="_blank"
            rel="noreferrer"
            className="nx-focusable underline"
          >
            {t('stories.highlights.reviewArchive')}
          </a>
        </div>
      ) : null}
      {editing ? (
        itemsError ? (
          <div role="alert" className="space-y-8 text-center">
            <p className="text-sm text-text">{itemsError}</p>
            <button type="button" className="nx-btn-secondary" onClick={loadItems}>
              {t('common.retry')}
            </button>
          </div>
        ) : items === null ? (
          <div className="flex gap-8" aria-busy="true">
            <span className="sr-only">{t('common.loading')}</span>
            <div className="nx-skeleton h-64 w-40" />
            <div className="nx-skeleton h-64 w-40" />
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm text-text-muted">{t('stories.highlights.emptyOwn')}</p>
        ) : (
          <ul className="flex flex-wrap gap-8">
            {items.map((story) => (
              <li
                key={story.id}
                className="w-80 space-y-4"
                aria-label={
                  t('stories.archive.storyLabel', {
                    date: absoluteTime(story.createdAt, formatLocale),
                  }) + (story.kind === 'TEXT' && story.textBody ? ': ' + story.textBody : '')
                }
              >
                <StoryThumb
                  kind={story.kind}
                  media={story.media}
                  background={story.background}
                  text={story.kind === 'TEXT' ? story.textBody : null}
                  className="aspect-[9/16] w-full rounded-md"
                />
                <time
                  dateTime={story.createdAt}
                  title={absoluteTime(story.createdAt, formatLocale)}
                  className="block truncate text-2xs text-text-muted"
                >
                  {absoluteTime(story.createdAt, formatLocale)}
                </time>
                <button
                  type="button"
                  className="nx-btn-ghost w-full px-4 text-2xs"
                  disabled={disabled || highlight.cover?.storyId === story.id}
                  onClick={() => save('coverStoryId', story.id)}
                >
                  {highlight.cover?.storyId === story.id
                    ? t('stories.highlights.isCover')
                    : t('stories.highlights.makeCover')}
                </button>
                <button
                  type="button"
                  className="nx-btn-ghost w-full px-4 text-2xs text-danger"
                  disabled={disabled}
                  onClick={() => remove(story.id)}
                >
                  {t('stories.highlights.removeStory')}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </li>
  );
}
