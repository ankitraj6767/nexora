'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { loadOwnedPostMedia } from './actions';
import { isUuid } from './post-receipt';
import {
  activeOwnedThumbnail,
  nextOwnedThumbnailExpiry,
  type OwnedMediaChoice,
} from './owned-media';

function label(choice: OwnedMediaChoice): string {
  const kind = choice.kind === 'IMAGE' ? 'Image' : choice.kind === 'VIDEO' ? 'Video' : 'GIF';
  const date = choice.createdAt
    ? new Date(choice.createdAt).toLocaleDateString('en', { dateStyle: 'medium', timeZone: 'UTC' })
    : 'date unavailable';
  return `${kind} · ${date}${choice.altText ? ` · ${choice.altText}` : ''}`;
}

/** A read-only chooser for the creator's own READY, unused assets. Unselecting never deletes an upload. */
export function OwnedMediaPicker({
  selected,
  owner,
  max,
  onChange,
  disabled = false,
}: {
  selected: readonly OwnedMediaChoice[];
  owner?: string;
  max: number;
  onChange: (value: OwnedMediaChoice[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<OwnedMediaChoice[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [libraryOwner, setLibraryOwner] = useState(owner);
  const scope = useRef({ owner, generation: 0 });
  if (scope.current.owner !== owner)
    scope.current = { owner, generation: scope.current.generation + 1 };
  const generation = scope.current.generation;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const scopeMatches = () =>
    mounted.current && scope.current.owner === owner && scope.current.generation === generation;
  const currentOpen = isUuid(owner) && libraryOwner === owner && open;
  const latestLibrary = useRef<{ open: boolean; choices: readonly OwnedMediaChoice[] }>({
    open: false,
    choices: [],
  });
  latestLibrary.current = { open: currentOpen, choices: currentOpen ? choices : [] };
  useEffect(() => {
    setLibraryOwner(owner);
    setOpen(false);
    setChoices([]);
    setNextCursor(null);
    setLoaded(false);
    setError(null);
    setLoading(false);
  }, [owner]);
  useEffect(() => {
    if (!currentOpen) return;
    const now = Date.now(),
      next = nextOwnedThumbnailExpiry(choices, now);
    if (next === null) return;
    const timer = setTimeout(
      () => setPreviewRevision((value) => value + 1),
      Math.min(next - now, 2147483647),
    );
    return () => clearTimeout(timer);
  }, [currentOpen, choices, previewRevision]);
  const loadingGate = useRef<number | null>(null);
  // The parent keys the Composer by actor. If a picker is ever reused across owners while
  // the same selected array remains, keep that local draft intact but do not show or mix it.
  const selectionOwner = useRef({ owner, selected });
  if (selectionOwner.current.selected !== selected) selectionOwner.current = { owner, selected };
  const selectionCurrent = selectionOwner.current.owner === owner;
  const selectionScope = useRef({ selected, disabled, owner });
  selectionScope.current = { selected, disabled, owner };
  function commitSelection(next: OwnedMediaChoice[]) {
    if (
      !scopeMatches() ||
      !selectionCurrent ||
      disabled ||
      selectionScope.current.disabled ||
      selectionScope.current.owner !== owner ||
      selectionScope.current.selected !== selected
    )
      return;
    selectionScope.current = { selected: next, disabled, owner };
    onChange(next);
  }
  function move(assetId: string, offset: -1 | 1) {
    const index = selected.findIndex((item) => item.assetId === assetId);
    const destination = index + offset;
    if (index < 0 || destination < 0 || destination >= selected.length) return;
    const next = [...selected];
    const item = next[index],
      adjacent = next[destination];
    if (!item || !adjacent) return;
    next[index] = adjacent;
    next[destination] = item;
    commitSelection(next);
  }

  async function load(cursor: string | null, replace: boolean) {
    if (!scopeMatches() || !isUuid(owner) || disabled || loadingGate.current === generation) return;
    loadingGate.current = generation;
    setLoading(true);
    setError(null);
    try {
      const result = await loadOwnedPostMedia(owner, cursor);
      if (!scopeMatches()) return;
      if (result.retired || (result.page && result.ownerId !== owner)) {
        latestLibrary.current = { ...latestLibrary.current, choices: [] };
        setChoices([]);
        setNextCursor(null);
        setLoaded(false);
        setError(result.error ?? 'Your media library identity could not be confirmed.');
        return;
      }
      if (!result.page) {
        setError(result.error ?? 'We could not confirm your media library.');
        return;
      }
      const page = result.page;
      setChoices((current) => {
        const byId = new Map<string, OwnedMediaChoice>();
        if (!replace) current.forEach((item) => byId.set(item.assetId, item));
        page.choices.forEach((item) => byId.set(item.assetId, item));
        return [...byId.values()];
      });
      setNextCursor(page.nextCursor);
      setLoaded(true);
    } catch {
      if (scopeMatches()) {
        latestLibrary.current = { ...latestLibrary.current, choices: [] };
        setChoices([]);
        setNextCursor(null);
        setLoaded(false);
        setError('We could not reach your media library. Your selections are still here.');
      }
    } finally {
      if (scopeMatches()) {
        loadingGate.current = null;
        setLoading(false);
      }
    }
  }

  function toggle(choice: OwnedMediaChoice, fromLibrary = false) {
    if (
      disabled ||
      !scopeMatches() ||
      !selectionCurrent ||
      (fromLibrary &&
        (!latestLibrary.current.open || !latestLibrary.current.choices.includes(choice)))
    )
      return;
    if (selected.some((item) => item.assetId === choice.assetId)) {
      commitSelection(selected.filter((item) => item.assetId !== choice.assetId));
    } else if (selected.length < max) {
      commitSelection([...selected, choice]);
    }
  }

  return (
    <fieldset className="space-y-8" disabled={disabled}>
      <legend className="nx-label">
        Media attachments{' '}
        {selectionCurrent ? `(${selected.length}/${max})` : '(draft needs review)'}
      </legend>
      {!selectionCurrent ? (
        <p className="text-sm text-text-muted">
          The previous draft is retained. Reopen your current composer before selecting media.
        </p>
      ) : null}
      {selectionCurrent && selected.length > 0 ? (
        <ul className="flex flex-wrap gap-8" aria-label="Selected media">
          {selected.map((choice, index) => (
            <li
              key={choice.assetId}
              className="flex max-w-full items-center gap-8 rounded-md border border-border p-8"
            >
              <span className="max-w-40 truncate text-xs text-text">
                {index + 1}. {label(choice)}
              </span>
              <button
                type="button"
                className="nx-btn-ghost text-xs"
                disabled={disabled || index === 0}
                aria-label={`Move attachment ${index + 1} earlier`}
                onClick={() => move(choice.assetId, -1)}
              >
                Move earlier
              </button>
              <button
                type="button"
                className="nx-btn-ghost text-xs"
                disabled={disabled || index === selected.length - 1}
                aria-label={`Move attachment ${index + 1} later`}
                onClick={() => move(choice.assetId, 1)}
              >
                Move later
              </button>
              <button
                type="button"
                className="nx-btn-ghost text-xs"
                aria-label={`Remove ${label(choice)}`}
                onClick={() => toggle(choice)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-8">
        <button
          type="button"
          className="nx-btn-secondary"
          aria-expanded={currentOpen}
          disabled={!isUuid(owner)}
          onClick={() => {
            if (!scopeMatches()) return;
            setOpen(!currentOpen);
            if (!currentOpen && !loaded) void load(null, true);
          }}
        >
          {currentOpen ? 'Close media picker' : 'Choose media from library'}
        </button>
        <Link
          href="/library"
          target="_blank"
          rel="noopener noreferrer"
          className="nx-focusable text-sm underline"
        >
          Open media library
        </Link>
      </div>
      {!isUuid(owner) ? (
        <p className="text-sm text-text-muted">
          Your current library identity needs verification. Your draft choices are retained.
        </p>
      ) : null}
      {currentOpen ? (
        <div className="space-y-8 rounded-md border border-border p-12">
          <p className="text-sm text-text-muted">
            Choose from your ready, unused images, videos and GIFs. Removing a selection does not
            delete its file.
          </p>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          {loading ? (
            <p role="status" className="text-sm text-text-muted">
              Loading your media…
            </p>
          ) : null}
          {loaded && choices.length === 0 && !loading ? (
            <p className="text-sm text-text-muted">
              {nextCursor
                ? 'No eligible files on this page. You can load older uploads.'
                : 'No ready, unused files available here.'}
            </p>
          ) : null}
          {choices.length > 0 ? (
            <ul
              className="grid max-h-96 grid-cols-2 gap-8 overflow-y-auto sm:grid-cols-3"
              aria-label="Available owned media"
            >
              {choices.map((choice) => {
                const thumbnail = activeOwnedThumbnail(choice);
                const checked =
                  selectionCurrent && selected.some((item) => item.assetId === choice.assetId);
                return (
                  <li key={choice.assetId}>
                    <label className="flex h-full cursor-pointer flex-col gap-4 rounded-md border border-border p-4">
                      <div className="flex aspect-video items-center justify-center overflow-hidden rounded bg-surface-sunken">
                        {thumbnail ? (
                          // eslint-disable-next-line @next/next/no-img-element -- short-lived owner-authorized rendition
                          <img
                            src={thumbnail}
                            alt={choice.altText ?? ''}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="text-xs text-text-muted">{choice.kind}</span>
                        )}
                      </div>
                      <span className="flex items-start gap-4 text-xs text-text">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!selectionCurrent || (!checked && selected.length >= max)}
                          onChange={() => toggle(choice, true)}
                        />
                        <span className="line-clamp-2">{label(choice)}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-8">
            {nextCursor ? (
              <button
                type="button"
                className="nx-btn-secondary"
                disabled={loading}
                onClick={() => void load(nextCursor, false)}
              >
                Load older uploads
              </button>
            ) : null}
            <button
              type="button"
              className="nx-btn-ghost"
              disabled={loading}
              onClick={() => void load(null, true)}
            >
              Refresh media choices
            </button>
          </div>
        </div>
      ) : null}
    </fieldset>
  );
}
