'use client';

import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { CaptionTrackView } from '@/lib/types';
import { useLocale } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { putToStorage } from '@/lib/upload-client';
import {
  completeUpload,
  discardMedia,
  readMedia,
  requestUploadTicket,
} from '@/app/(app)/media-actions';
import { attachCaption, removeCaption } from './caption-actions';

/**
 * Captions for the author's own video(s) on this post.
 *
 * <h2>The upload is the ordinary media flow, then an attach</h2>
 * `POST /media/tickets {contentType: "text/vtt"}` → PUT to storage → `/complete`, then the server parses the file
 * asynchronously. Only a `READY` caption asset can be attached, so this polls the asset until it settles, and a
 * refusal comes back as `failureCode` `CAPTION_<reason>` — explained here in words, with the refused file
 * discarded so it does not linger. Then `POST /media/{videoId}/captions {captionAssetId, language, label}`.
 *
 * The page is refreshed after a change so the player on it picks up the new track list.
 */

/** The server's ceiling is configurable (512 KB by default) but never above 2 MB; it re-checks at the ticket. */
const HARD_MAX_BYTES = 2 * 1024 * 1024;
const POLL_INTERVAL_MS = 1500;
const POLL_ATTEMPTS = 40;

/** `CAPTION_<reason>` and the attach refusals, in words. Anything else shows the server's own message. */
const FAILURES: Record<string, MessageKey> = {
  CAPTION_MISSING_HEADER: 'captions.errors.missingHeader',
  CAPTION_HEADER_NOT_TERMINATED: 'captions.errors.headerNotTerminated',
  CAPTION_NOT_UTF8: 'captions.errors.notUtf8',
  CAPTION_NUL: 'captions.errors.notUtf8',
  CAPTION_BAD_TIMING: 'captions.errors.badTiming',
  CAPTION_END_BEFORE_START: 'captions.errors.endBeforeStart',
  CAPTION_OUT_OF_ORDER: 'captions.errors.outOfOrder',
  CAPTION_ARROW_IN_TEXT: 'captions.errors.arrowInText',
  CAPTION_ARROW_IN_NOTE: 'captions.errors.arrowInText',
  CAPTION_BAD_BLOCK: 'captions.errors.badBlock',
  CAPTION_LINE_TOO_LONG: 'captions.errors.lineTooLong',
  CAPTION_IDENTIFIER_TOO_LONG: 'captions.errors.lineTooLong',
  CAPTION_CUE_TOO_LONG: 'captions.errors.cueTooLong',
  CAPTION_TOO_MANY_CUES: 'captions.errors.tooManyCues',
  CAPTION_NO_CUES: 'captions.errors.noCues',
  CAPTION_EMPTY: 'captions.errors.noCues',
  CAPTION_REJECTED: 'captions.errors.rejected',
  MALWARE_DETECTED: 'captions.errors.rejected',
  SCANNER_UNAVAILABLE: 'captions.errors.scannerUnavailable',
  NOT_A_CAPTION: 'captions.errors.notVtt',
  TOO_MANY: 'captions.errors.tooManyTracks',
  INVALID: 'captions.errors.language',
  INVALID_CHARACTERS: 'captions.errors.labelCharacters',
  TOO_LONG: 'captions.errors.labelLength',
  REQUIRED: 'captions.errors.labelLength',
};

type Stage = { kind: 'uploading'; percent: number } | { kind: 'checking' } | { kind: 'attaching' };

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function CaptionsPanel({
  postId,
  videos,
}: {
  postId: string;
  /** Each READY video on the post, with its tracks (`null` when the list could not be read). */
  videos: { id: string; tracks: CaptionTrackView[] | null }[];
}) {
  const { t } = useLocale();
  return (
    <section aria-labelledby="captions-heading" className="nx-card p-16">
      <h2 id="captions-heading" className="text-base font-semibold text-text">
        {t('captions.title')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('captions.lead')}</p>
      <div className="mt-12 space-y-16">
        {videos.map((video, index) => (
          <VideoCaptions
            key={video.id}
            postId={postId}
            videoId={video.id}
            initial={video.tracks}
            heading={videos.length > 1 ? t('captions.forVideo', { n: index + 1 }) : null}
          />
        ))}
      </div>
    </section>
  );
}

function VideoCaptions({
  postId,
  videoId,
  initial,
  heading,
}: {
  postId: string;
  videoId: string;
  initial: CaptionTrackView[] | null;
  heading: string | null;
}) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [tracks, setTracks] = useState<CaptionTrackView[] | null>(initial);
  const [file, setFile] = useState<File | null>(null);
  const [language, setLanguage] = useState<string>(locale);
  const [label, setLabel] = useState('');
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const explain = (code: string | undefined, fallback: string | undefined) => {
    const key = code ? FAILURES[code] : undefined;
    return key ? t(key) : (fallback ?? t('captions.errors.generic'));
  };

  const busy = stage !== null || removing;

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (busy) {
      return;
    }
    setError(null);
    setNotice(null);
    if (!file) {
      setError(t('captions.chooseFile'));
      return;
    }
    const looksVtt = file.type === 'text/vtt' || file.name.toLowerCase().endsWith('.vtt');
    if (!looksVtt) {
      setError(t('captions.errors.notVtt'));
      return;
    }
    if (file.size === 0) {
      setError(t('captions.errors.noCues'));
      return;
    }
    if (file.size > HARD_MAX_BYTES) {
      setError(t('captions.tooLarge'));
      return;
    }
    if (label.trim() === '') {
      setError(t('captions.errors.labelLength'));
      return;
    }

    setStage({ kind: 'uploading', percent: 0 });
    const ticketResult = await requestUploadTicket('text/vtt', file.size);
    if (!ticketResult.ok || !ticketResult.ticket) {
      setStage(null);
      setError(explain(ticketResult.code, ticketResult.error));
      return;
    }
    const ticket = ticketResult.ticket;
    try {
      // Re-typed so the PUT carries the content type the ticket was signed for, whatever the OS called the file.
      await putToStorage(
        ticket.url,
        ticket.method,
        ticket.headers,
        new Blob([file], { type: 'text/vtt' }),
        (fraction) => setStage({ kind: 'uploading', percent: Math.round(fraction * 100) }),
      ).promise;
    } catch (cause) {
      setStage(null);
      setError(cause instanceof Error ? cause.message : t('captions.errors.generic'));
      void discardMedia(ticket.assetId);
      return;
    }

    setStage({ kind: 'checking' });
    const completed = await completeUpload(ticket.assetId);
    if (!completed.ok) {
      setStage(null);
      setError(explain(completed.code, completed.error));
      return;
    }
    let status = completed.media?.status;
    let failureCode = completed.media?.failureCode;
    for (let attempt = 0; status !== 'READY' && attempt < POLL_ATTEMPTS; attempt += 1) {
      if (status === 'REJECTED' || status === 'FAILED') {
        break;
      }
      await wait(POLL_INTERVAL_MS);
      const read = await readMedia(ticket.assetId);
      if (read.ok && read.media) {
        status = read.media.status;
        failureCode = read.media.failureCode;
      }
    }
    if (status === 'REJECTED' || status === 'FAILED') {
      setStage(null);
      setError(explain(failureCode, undefined));
      void discardMedia(ticket.assetId);
      return;
    }
    if (status !== 'READY') {
      setStage(null);
      setError(t('captions.timeout'));
      return;
    }

    setStage({ kind: 'attaching' });
    const attached = await attachCaption(postId, videoId, ticket.assetId, language, label);
    setStage(null);
    if (!attached.ok || !attached.track) {
      setError(explain(attached.code, attached.error));
      return;
    }
    const track = attached.track;
    setTracks((current) =>
      [...(current ?? []).filter((existing) => existing.language !== track.language), track].sort(
        (a, b) => a.language.localeCompare(b.language),
      ),
    );
    setNotice(t('captions.added', { label: track.label }));
    setFile(null);
    setLabel('');
    if (fileRef.current) {
      fileRef.current.value = '';
    }
    router.refresh();
  }

  async function remove(tag: string) {
    setError(null);
    setNotice(null);
    setRemoving(true);
    const result = await removeCaption(postId, videoId, tag);
    setRemoving(false);
    setConfirming(null);
    if (!result.ok) {
      setError(explain(result.code, result.error));
      return;
    }
    setTracks((current) => (current ?? []).filter((track) => track.language !== tag));
    setNotice(t('captions.removed'));
    router.refresh();
  }

  const stageText =
    stage === null
      ? null
      : stage.kind === 'uploading'
        ? t('captions.uploading', { percent: stage.percent })
        : stage.kind === 'checking'
          ? t('captions.checking')
          : t('captions.attaching');

  return (
    <div className="space-y-12">
      {heading ? <h3 className="text-sm font-medium text-text">{heading}</h3> : null}

      {tracks === null ? (
        <p className="text-xs text-text-muted">{t('captions.loadError')}</p>
      ) : tracks.length === 0 ? (
        <p className="text-xs text-text-muted">{t('captions.none')}</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {tracks.map((track) => (
            <li
              key={track.language}
              className="flex flex-wrap items-center justify-between gap-8 px-12 py-8"
            >
              <span className="min-w-0 text-sm text-text">
                {track.label}{' '}
                <span className="text-xs text-text-muted" lang="en">
                  ({track.language})
                </span>
              </span>
              {confirming === track.language ? (
                <span className="flex items-center gap-4">
                  <span className="text-xs text-text">{t('captions.removeConfirm')}</span>
                  <button
                    type="button"
                    className="nx-btn-secondary px-12 text-xs"
                    onClick={() => setConfirming(null)}
                    disabled={removing}
                  >
                    {t('captions.keep')}
                  </button>
                  <button
                    type="button"
                    className="nx-btn-danger px-12 text-xs"
                    onClick={() => void remove(track.language)}
                    disabled={removing}
                  >
                    <span aria-live="polite">
                      {removing ? t('captions.removing') : t('common.remove')}
                    </span>
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="nx-btn-ghost px-12 text-xs"
                  onClick={() => setConfirming(track.language)}
                  disabled={busy}
                  aria-label={t('captions.removeTrack', { label: track.label })}
                >
                  {t('common.remove')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={(event) => void add(event)} className="space-y-8" noValidate>
        <div>
          <label htmlFor={`${id}-file`} className="nx-label">
            {t('captions.file')}
          </label>
          <input
            ref={fileRef}
            id={`${id}-file`}
            type="file"
            accept=".vtt,text/vtt"
            className="nx-input"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            aria-describedby={`${id}-file-help`}
            disabled={busy}
          />
          <p id={`${id}-file-help`} className="mt-4 text-xs text-text-muted">
            {t('captions.fileHelp')}
          </p>
        </div>
        <div className="grid gap-8 sm:grid-cols-2">
          <div>
            <label htmlFor={`${id}-language`} className="nx-label">
              {t('captions.language')}
            </label>
            <input
              id={`${id}-language`}
              type="text"
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
              maxLength={35}
              autoCapitalize="none"
              spellCheck={false}
              className="nx-input"
              aria-describedby={`${id}-language-help`}
              disabled={busy}
              required
            />
            <p id={`${id}-language-help`} className="mt-4 text-xs text-text-muted">
              {t('captions.languageHelp')}
            </p>
          </div>
          <div>
            <label htmlFor={`${id}-label`} className="nx-label">
              {t('captions.label')}
            </label>
            <input
              id={`${id}-label`}
              type="text"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              maxLength={80}
              placeholder={t('captions.labelPlaceholder')}
              className="nx-input"
              aria-describedby={`${id}-label-help`}
              disabled={busy}
              required
            />
            <p id={`${id}-label-help`} className="mt-4 text-xs text-text-muted">
              {t('captions.labelHelp')}
            </p>
          </div>
        </div>

        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="text-xs text-text-muted">
            {notice}
          </p>
        ) : null}

        <div className="flex items-center justify-end gap-8">
          {stageText ? (
            <span aria-live="polite" className="text-xs text-text-muted">
              {stageText}
            </span>
          ) : null}
          <button
            type="submit"
            className="nx-btn-primary px-16 text-xs"
            disabled={busy || !file || label.trim() === '' || language.trim() === ''}
          >
            {t('captions.add')}
          </button>
        </div>
      </form>
    </div>
  );
}
