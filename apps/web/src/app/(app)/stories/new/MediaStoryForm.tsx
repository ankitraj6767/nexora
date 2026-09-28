'use client';

import { useCallback, useState, useTransition } from 'react';
import { SingleMediaPicker, type PickedMedia } from '../../SingleMediaPicker';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { createMediaStory } from '../../stories-actions';

const AUDIENCES: { value: string; label: MessageKey }[] = [
  { value: 'PUBLIC', label: 'composer.audiences.PUBLIC' },
  { value: 'FOLLOWERS', label: 'composer.audiences.FOLLOWERS' },
  { value: 'FRIENDS', label: 'composer.audiences.FRIENDS' },
  { value: 'CLOSE_FRIENDS', label: 'composer.audiences.CLOSE_FRIENDS' },
];

/** A photo story, or a video story when the server can transcode. */
export function MediaStoryForm({ allowVideo }: { allowVideo: boolean }) {
  const t = useT();
  const [picked, setPicked] = useState<PickedMedia | null>(null);
  const [uploading, setUploading] = useState(false);
  const [caption, setCaption] = useState('');
  const [audience, setAudience] = useState('FOLLOWERS');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const onChange = useCallback((next: PickedMedia | null, busy: boolean) => {
    setPicked(next);
    setUploading(busy);
  }, []);

  const share = () => {
    if (!picked) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await createMediaStory({
        mediaAssetId: picked.assetId,
        video: picked.video,
        caption,
        audience,
        altText: picked.alt,
      });
      // On success the action redirects; anything returned is an error.
      if (result.error) {
        setError(result.error);
      }
    });
  };

  return (
    <div className="space-y-16">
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
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end">
        <button
          type="button"
          className="nx-btn-primary"
          disabled={!picked || pending || uploading}
          onClick={share}
        >
          <span aria-live="polite">
            {pending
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
