'use client';

import { useEffect, useState } from 'react';
import type { MediaView } from '@/lib/types';
import { documentOriginal } from '@/lib/message-document-receipt';
import { useT } from '@/i18n/client';
import { PostMedia } from '../../PostMedia';

/**
 * A message's attachments.
 *
 * Photos, GIFs and video render through `PostMedia`, the same component posts use — so a photo opens in the
 * shared full-screen `Lightbox` with arrow-key navigation across the album, and video gets the same player.
 *
 * A voice note (`AUDIO`) and a document (`DOCUMENT`) always travel alone (`MessageAttachments`) and carry a single
 * `ORIGINAL` rendition once processed. A voice note is a native `<audio controls>` player — keyboard-operable and
 * announced by every screen reader — and a document is a link. Either shows its processing or failed state rather
 * than a broken control, and the signed URL is used as given (it expires in minutes; the thread is re-read per
 * visit).
 */
export function MessageMedia({ media, own }: { media: MediaView[]; own: boolean }) {
  const t = useT();
  const single = media.length === 1 ? media[0] : undefined;
  const [loopback, setLoopback] = useState(false);
  useEffect(() => {
    setLoopback(['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname));
  }, []);

  if (single && (single.kind === 'AUDIO' || single.kind === 'DOCUMENT')) {
    const original =
      single.kind === 'DOCUMENT'
        ? documentOriginal(single, loopback)
        : (single.renditions?.find((rendition) => rendition.variant === 'ORIGINAL') ??
          single.renditions?.[0]);
    const ready = single.status === 'READY' && original;
    const failed =
      single.status === 'FAILED' ||
      single.status === 'REJECTED' ||
      (single.kind === 'DOCUMENT' && single.status === 'READY' && !original);

    if (!ready) {
      return (
        <p className={`mt-4 text-xs italic ${own ? 'text-text-on-accent/80' : 'text-text-muted'}`}>
          {failed
            ? single.kind === 'AUDIO'
              ? t('messages.voiceFailed')
              : t('messages.documentFailed')
            : single.kind === 'AUDIO'
              ? t('messages.voiceProcessing')
              : t('messages.documentProcessing')}
        </p>
      );
    }

    if (single.kind === 'AUDIO') {
      return (
        // A voice note has no caption track to offer: nothing transcribes it, and an empty <track> would
        // advertise captions that do not exist.
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <audio
          controls
          preload="metadata"
          src={original.url}
          aria-label={t('messages.voiceNote')}
          className="mt-4 w-[240px] max-w-full sm:w-[300px]"
        >
          {/* Only reached by a browser without <audio>; the link still lets the note be played elsewhere. */}
          <a href={original.url}>{t('messages.voiceNote')}</a>
        </audio>
      );
    }

    return (
      <a
        href={original.url}
        target="_blank"
        rel="noopener noreferrer"
        className={`nx-focusable mt-4 inline-flex items-center gap-6 rounded-sm text-sm underline ${
          own ? 'text-text-on-accent' : 'text-accent-text'
        }`}
      >
        <span aria-hidden="true">📄</span>
        {t('messages.openDocument')}
      </a>
    );
  }

  return (
    <div className="w-[240px] max-w-full sm:w-[320px]">
      <PostMedia media={media} all={true} />
    </div>
  );
}
