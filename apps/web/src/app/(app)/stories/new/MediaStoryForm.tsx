'use client';

import { useCallback, useState, useTransition } from 'react';
import { SingleMediaPicker, type PickedMedia } from '../../SingleMediaPicker';
import { createMediaStory } from '../../stories-actions';

const AUDIENCES = [
  { value: 'PUBLIC', label: 'Public' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
];

/** A photo story, or a video story when the server can transcode. */
export function MediaStoryForm({ allowVideo }: { allowVideo: boolean }) {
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
        label={allowVideo ? 'Choose a photo or video' : 'Choose a photo'}
        onChange={onChange}
      />
      <div>
        <label htmlFor="story-caption" className="nx-label">
          Caption (optional)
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
          Who can see it
        </label>
        <select
          id="story-audience"
          className="nx-input"
          value={audience}
          onChange={(event) => setAudience(event.target.value)}
        >
          {AUDIENCES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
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
            {pending ? 'Posting…' : uploading ? 'Uploading…' : 'Share to story'}
          </span>
        </button>
      </div>
    </div>
  );
}
