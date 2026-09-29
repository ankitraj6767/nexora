'use client';

import { useActionState, useCallback, useState } from 'react';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import type { StickerPayloadDraft } from '@/lib/story-stickers';
import { createTextStory, type CreateStoryState } from '../../stories-actions';
import { StickerComposer } from './StickerComposer';

const BACKGROUNDS = ['#6360E8', '#16A886', '#F85639', '#D97706', '#3D39B4', '#171B27'];

const AUDIENCES: { value: string; label: MessageKey }[] = [
  { value: 'PUBLIC', label: 'composer.audiences.PUBLIC' },
  { value: 'FOLLOWERS', label: 'composer.audiences.FOLLOWERS' },
  { value: 'FRIENDS', label: 'composer.audiences.FRIENDS' },
  { value: 'CLOSE_FRIENDS', label: 'composer.audiences.CLOSE_FRIENDS' },
];

/**
 * Create a text story.
 *
 * Text only in the web client: image and video stories need the signed-URL upload flow, which is not
 * wired here, so offering them would be a button that cannot complete. The background is chosen from
 * the design token accents and previewed live.
 */
export function CreateStoryForm() {
  const t = useT();
  const [state, action, pending] = useActionState<CreateStoryState, FormData>(createTextStory, {});
  const [text, setText] = useState('');
  const [background, setBackground] = useState<string>('#6360E8');
  const [stickers, setStickers] = useState<StickerPayloadDraft[]>([]);
  const [stickersValid, setStickersValid] = useState(true);
  const onStickers = useCallback((next: StickerPayloadDraft[], valid: boolean) => {
    setStickers(next);
    setStickersValid(valid);
  }, []);

  return (
    <form action={action} className="space-y-16" noValidate>
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      {/* Live preview of the frame. Once there are stickers the sticker preview below shows the same frame,
          with the stickers on it to drag, so this one steps aside rather than showing the story twice. */}
      {stickers.length === 0 ? (
        <div
          className="flex aspect-[9/16] max-h-80 items-center justify-center rounded-xl p-24 text-center"
          style={{ backgroundColor: background }}
        >
          <p className="whitespace-pre-wrap text-xl font-semibold text-text-on-accent">
            {text || t('stories.yourStory')}
          </p>
        </div>
      ) : null}

      <input type="hidden" name="background" value={background} />
      <input type="hidden" name="stickers" value={JSON.stringify(stickers)} />

      <div>
        <label htmlFor="textBody" className="nx-label">
          {t('stories.text')}
        </label>
        <textarea
          id="textBody"
          name="textBody"
          rows={3}
          className="nx-input resize-y"
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={280}
        />
      </div>

      <fieldset>
        <legend className="nx-label">{t('stories.background')}</legend>
        <div className="flex flex-wrap gap-8">
          {BACKGROUNDS.map((colour) => (
            <button
              key={colour}
              type="button"
              onClick={() => setBackground(colour)}
              aria-label={t('stories.backgroundColour', { colour })}
              aria-pressed={background === colour}
              className={`size-32 rounded-full focus-visible:shadow-focus ${
                background === colour ? 'ring-2 ring-offset-2 ring-accent' : ''
              }`}
              style={{ backgroundColor: colour }}
            />
          ))}
        </div>
      </fieldset>

      <div>
        <label htmlFor="audience" className="nx-label">
          {t('stories.whoCanSee')}
        </label>
        <select id="audience" name="audience" className="nx-input" defaultValue="FOLLOWERS">
          {AUDIENCES.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      </div>

      <StickerComposer
        onChange={onStickers}
        backdrop={{ color: background, text: text || t('stories.yourStory') }}
      />

      <div className="flex justify-end">
        <button
          type="submit"
          className="nx-btn-primary"
          disabled={pending || text.trim().length === 0 || !stickersValid}
        >
          {pending ? t('composer.posting') : t('stories.share')}
        </button>
      </div>
    </form>
  );
}
