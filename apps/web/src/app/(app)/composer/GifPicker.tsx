'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import type { GifResult } from '@/lib/types';
import { Dialog } from '../../_ui/Dialog';
import { searchGifs } from '../media-actions';

type Results =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: GifResult[]; nextCursor: string | null; loadingMore: boolean };

/**
 * Adds a GIF: from a file, always; from the search provider, only when the server has one (`capabilities.gifSearch`).
 *
 * With no provider the dialog is the upload button and a plain sentence saying search is not set up here — no
 * search box that could only ever come back empty. With one, the box searches (debounced, through the API so the
 * provider key never reaches the browser), an empty box shows trending, and picking a result hands its id to the
 * composer, which asks the API to import it as the author's own media.
 *
 * Previews are the provider's small thumbnails, loaded from its CDN; the posted GIF is served from our storage.
 */
export function GifPicker({
  open,
  onClose,
  searchEnabled,
  provider,
  onChooseFile,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  searchEnabled: boolean;
  /** `tenor` / `giphy`, for the attribution the provider requires. */
  provider: string | null;
  /** Opens the file chooser for a `.gif`. */
  onChooseFile: () => void;
  onPick: (gif: GifResult) => void;
}) {
  const t = useT();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Results>({ status: 'idle' });
  const seq = useRef(0);

  const load = useCallback(
    async (q: string, cursor: string | null) => {
      const mine = ++seq.current;
      if (cursor === null) {
        setResults({ status: 'loading' });
      } else {
        setResults((current) =>
          current.status === 'ready' ? { ...current, loadingMore: true } : current,
        );
      }
      const answer = await searchGifs(q, cursor);
      // A slow answer for "ca" must not overwrite the answer for "cat".
      if (mine !== seq.current) {
        return;
      }
      if (!answer.ok || !answer.page) {
        setResults({ status: 'error', message: answer.error ?? t('gifPicker.loadError') });
        return;
      }
      const page = answer.page;
      setResults((current) => ({
        status: 'ready',
        items:
          cursor !== null && current.status === 'ready'
            ? [...current.items, ...page.items]
            : page.items,
        nextCursor: page.nextCursor ?? null,
        loadingMore: false,
      }));
    },
    [t],
  );

  // Debounced at 350 ms: every request spends the deployment's provider quota and the caller's hourly budget.
  useEffect(() => {
    if (!open || !searchEnabled) {
      return;
    }
    const timer = window.setTimeout(() => void load(query.trim(), null), query ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [open, searchEnabled, query, load]);

  const choose = (gif: GifResult) => {
    onPick(gif);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('gifPicker.title')}
      description={searchEnabled ? t('gifPicker.help') : t('gifPicker.uploadOnly')}
      size="lg"
    >
      <div className="space-y-12">
        <button
          type="button"
          className="nx-btn-secondary"
          onClick={() => {
            onClose();
            onChooseFile();
          }}
        >
          {t('gifPicker.upload')}
        </button>

        {searchEnabled ? (
          <>
            <div>
              <label htmlFor={searchId} className="nx-label">
                {t('gifPicker.searchLabel')}
              </label>
              <input
                id={searchId}
                type="search"
                value={query}
                maxLength={100}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('gifPicker.searchPlaceholder')}
                className="nx-input"
                autoComplete="off"
              />
            </div>
            <p className="text-xs text-text-muted" aria-live="polite">
              {query.trim() ? t('gifPicker.results') : t('gifPicker.trending')}
            </p>

            {results.status === 'loading' || results.status === 'idle' ? (
              <div className="grid grid-cols-3 gap-8" aria-busy="true">
                <span className="sr-only">{t('gifPicker.loading')}</span>
                {[0, 1, 2, 3, 4, 5].map((cell) => (
                  <div key={cell} className="nx-skeleton aspect-square w-full" />
                ))}
              </div>
            ) : results.status === 'error' ? (
              <div role="alert" className="space-y-8">
                <p className="text-sm text-text">{results.message}</p>
                <button
                  type="button"
                  className="nx-btn-secondary"
                  onClick={() => void load(query.trim(), null)}
                >
                  {t('common.retry')}
                </button>
              </div>
            ) : results.items.length === 0 ? (
              <p className="text-sm text-text-muted">{t('gifPicker.empty')}</p>
            ) : (
              <>
                <ul className="grid max-h-[50vh] grid-cols-3 gap-8 overflow-y-auto">
                  {results.items.map((gif) => {
                    const label = gif.title?.trim() ? gif.title : t('gifPicker.untitled');
                    return (
                      <li key={gif.id}>
                        <button
                          type="button"
                          onClick={() => choose(gif)}
                          className="nx-focusable block w-full overflow-hidden rounded-md bg-surface-sunken"
                          aria-label={t('gifPicker.select', { title: label })}
                        >
                          {/* The provider's own thumbnail, from its CDN; see the component comment. */}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={gif.previewUrl}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            width={gif.previewWidth || undefined}
                            height={gif.previewHeight || undefined}
                            className="aspect-square h-full w-full object-cover"
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {results.nextCursor ? (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      className="nx-btn-ghost"
                      disabled={results.loadingMore}
                      onClick={() => void load(query.trim(), results.nextCursor)}
                    >
                      <span aria-live="polite">
                        {results.loadingMore ? t('gifPicker.loading') : t('common.more')}
                      </span>
                    </button>
                  </div>
                ) : null}
              </>
            )}

            {provider ? (
              <p className="text-2xs text-text-muted">
                {t('gifPicker.poweredBy', {
                  provider:
                    provider === 'giphy' ? 'GIPHY' : provider === 'tenor' ? 'Tenor' : provider,
                })}
              </p>
            ) : null}
          </>
        ) : null}

        <div className="flex justify-end border-t border-border pt-12">
          <button type="button" className="nx-btn-ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
