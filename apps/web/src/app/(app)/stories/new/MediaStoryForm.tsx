'use client';

import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { useCallback, useRef, useState, useTransition } from 'react';
import { SingleMediaPicker, type PickedMedia } from '../../SingleMediaPicker';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import type { StickerPayloadDraft } from '@/lib/story-stickers';
import { createMediaStory } from '../../stories-actions';
import { StickerComposer } from './StickerComposer';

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
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const submitState = useRef<'idle' | 'pending' | 'unconfirmed'>('idle');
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
    if (!picked || uploading || !stickersValid || pending || submitState.current !== 'idle') {
      return;
    }
    submitState.current = 'pending';
    setError(null);
    startTransition(async () => {
      try {
        const result = await createMediaStory({
          mediaAssetId: picked.assetId,
          video: picked.video,
          caption,
          audience,
          altText: picked.alt,
          stickers,
        });
        if (result?.error) {
          submitState.current = 'idle';
          setError(result.error);
          return;
        }
      } catch (caught) {
        // The successful action redirects. Keep Next's redirect/access control errors intact.
        unstable_rethrow(caught);
      }

      // A lost action response is not proof that nothing was posted. Leave the draft and stop
      // this form from submitting again while the author checks Stories.
      submitState.current = 'unconfirmed';
      setUnconfirmed(true);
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
      <StickerComposer onChange={onStickers} />
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {unconfirmed ? (
        <div role="alert" className="space-y-4 text-sm text-danger">
          <p>{t('stories.shareUnconfirmed')}</p>
          <Link
            href="/stories"
            prefetch={false}
            target="_blank"
            rel="noopener noreferrer"
            className="nx-focusable underline"
          >
            {t('stories.checkSharedStory')}
          </Link>
        </div>
      ) : null}
      <div className="flex justify-end">
        <button
          type="button"
          className="nx-btn-primary"
          disabled={!picked || pending || uploading || !stickersValid || unconfirmed}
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
