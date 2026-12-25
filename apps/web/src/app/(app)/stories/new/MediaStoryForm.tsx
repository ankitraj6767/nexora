'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { SingleMediaPicker, type PickedMedia } from '../../SingleMediaPicker';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import type { StickerPayloadDraft } from '@/lib/story-stickers';
import { createMediaStory } from '../../stories-actions';
import { StickerComposer } from './StickerComposer';
import { useStoryPublication } from './useStoryPublication';

const AUDIENCES: { value: string; label: MessageKey }[] = [
  { value: 'PUBLIC', label: 'composer.audiences.PUBLIC' },
  { value: 'FOLLOWERS', label: 'composer.audiences.FOLLOWERS' },
  { value: 'FRIENDS', label: 'composer.audiences.FRIENDS' },
  { value: 'CLOSE_FRIENDS', label: 'composer.audiences.CLOSE_FRIENDS' },
];

/** A photo story, or a video story when the server can transcode. */
export function MediaStoryForm({
  allowVideo,
  viewerId,
}: {
  allowVideo: boolean;
  viewerId: string;
}) {
  const t = useT();
  const [picked, setPicked] = useState<PickedMedia | null>(null);
  const [uploading, setUploading] = useState(false);
  const [caption, setCaption] = useState('');
  const [audience, setAudience] = useState('FOLLOWERS');
  const publication = useStoryPublication();
  const [stickers, setStickers] = useState<StickerPayloadDraft[]>([]);
  const [stickersValid, setStickersValid] = useState(true);

  const onChange = useCallback((next: PickedMedia | null, busy: boolean) => {
    setPicked(next);
    setUploading(busy);
  }, []);

  const onStickers = useCallback((next: StickerPayloadDraft[], valid: boolean) => {
    setStickers(next);
    setStickersValid(valid);
  }, []);

  const share = () => {
    if (!picked || uploading || !stickersValid || publication.locked) return;
    publication.submit(() =>
      createMediaStory({
        expectedViewerId: viewerId,
        mediaAssetId: picked.assetId,
        video: picked.video,
        caption,
        audience,
        altText: picked.alt,
        stickers,
      }),
    );
  };

  return (
    <div className="space-y-16">
      <fieldset disabled={publication.locked} className="min-w-0 space-y-16">
        <SingleMediaPicker
          photos={true}
          videos={allowVideo}
          label={allowVideo ? t('stories.choosePhotoOrVideo') : t('stories.choosePhoto')}
          onChange={onChange}
        />
        <div>
          <label htmlFor="story-caption" className="nx-label">
            {t('stories.captionOptional')}
          </label>
          <input
            id="story-caption"
            className="nx-input"
            maxLength={280}
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
          />
        </div>
        <div>
          <label htmlFor="story-audience" className="nx-label">
            {t('stories.whoCanSee')}
          </label>
          <select
            id="story-audience"
            className="nx-input"
            value={audience}
            onChange={(event) => setAudience(event.target.value)}
          >
            {AUDIENCES.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.label)}
              </option>
            ))}
          </select>
        </div>
        <StickerComposer onChange={onStickers} />
      </fieldset>
      {publication.error ? (
        <p role="alert" className="text-sm text-danger">
          {publication.error}
        </p>
      ) : null}
      {publication.unconfirmed ? (
        <a
          href="/stories"
          target="_blank"
          rel="noopener noreferrer"
          className="nx-focusable underline text-sm"
        >
          {t('stories.checkSharedStory')}
        </a>
      ) : null}
      {publication.confirmed ? (
        <Link href="/stories" prefetch={false} className="nx-focusable underline text-sm">
          {t('stories.backToStories')}
        </Link>
      ) : null}
      <div className="flex justify-end">
        <button
          type="button"
          className="nx-btn-primary"
          disabled={!picked || publication.locked || uploading || !stickersValid}
          onClick={share}
        >
          <span aria-live="polite">
            {publication.pending
              ? t('composer.posting')
              : uploading
                ? t('composer.uploading')
                : t('stories.share')}
          </span>
        </button>
      </div>
    </div>
  );
}
