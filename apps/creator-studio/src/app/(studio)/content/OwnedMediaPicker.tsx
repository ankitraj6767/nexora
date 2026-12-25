'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { loadOwnedPostMedia } from './actions';
import type { OwnedMediaChoice } from './owned-media';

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
  max,
  onChange,
  disabled = false,
}: {
  selected: readonly OwnedMediaChoice[];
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
  const loadingGate = useRef(false);

  async function load(cursor: string | null, replace: boolean) {
    if (loadingGate.current) return;
    loadingGate.current = true;
    setLoading(true);
    setError(null);
    try {
      const result = await loadOwnedPostMedia(cursor);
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
      setError('We could not reach your media library. Your selections are still here.');
    } finally {
      loadingGate.current = false;
      setLoading(false);
    }
  }

  function toggle(choice: OwnedMediaChoice) {
    if (disabled) return;
    if (selected.some((item) => item.assetId === choice.assetId)) {
      onChange(selected.filter((item) => item.assetId !== choice.assetId));
    } else if (selected.length < max) {
      onChange([...selected, choice]);
    }
  }

  return (
    <fieldset className="space-y-8" disabled={disabled}>
      <legend className="nx-label">
        Media attachments ({selected.length}/{max})
      </legend>
      {selected.length > 0 ? (
        <ul className="flex flex-wrap gap-8" aria-label="Selected media">
          {selected.map((choice) => (
            <li
              key={choice.assetId}
              className="flex max-w-full items-center gap-8 rounded-md border border-border p-8"
            >
              <span className="max-w-40 truncate text-xs text-text">{label(choice)}</span>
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
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            if (!open && !loaded) void load(null, true);
          }}
        >
          {open ? 'Close media picker' : 'Choose media from library'}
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
      {open ? (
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
                const checked = selected.some((item) => item.assetId === choice.assetId);
                return (
                  <li key={choice.assetId}>
                    <label className="flex h-full cursor-pointer flex-col gap-4 rounded-md border border-border p-4">
                      <div className="flex aspect-video items-center justify-center overflow-hidden rounded bg-surface-sunken">
                        {choice.thumbnail ? (
                          // eslint-disable-next-line @next/next/no-img-element -- short-lived owner-authorized rendition
                          <img
                            src={choice.thumbnail}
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
                          disabled={!checked && selected.length >= max}
                          onChange={() => toggle(choice)}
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
