'use client';

import { useActionState, useState } from 'react';
import { createTextStory, type CreateStoryState } from '../../stories-actions';

const BACKGROUNDS = ['#6360E8', '#16A886', '#F85639', '#D97706', '#3D39B4', '#171B27'];

const AUDIENCES = [
  { value: 'PUBLIC', label: 'Public' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
];

/**
 * Create a text story.
 *
 * Text only in the web client: image and video stories need the signed-URL upload flow, which is not
 * wired here, so offering them would be a button that cannot complete. The background is chosen from
 * the design token accents and previewed live.
 */
export function CreateStoryForm() {
  const [state, action, pending] = useActionState<CreateStoryState, FormData>(createTextStory, {});
  const [text, setText] = useState('');
  const [background, setBackground] = useState<string>('#6360E8');

  return (
    <form action={action} className="space-y-16" noValidate>
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      {/* Live preview of the frame. */}
      <div
        className="flex aspect-[9/16] max-h-80 items-center justify-center rounded-xl p-24 text-center"
        style={{ backgroundColor: background }}
      >
        <p className="whitespace-pre-wrap text-xl font-semibold text-text-on-accent">
          {text || 'Your story'}
        </p>
      </div>

      <input type="hidden" name="background" value={background} />

      <div>
        <label htmlFor="textBody" className="nx-label">
          Text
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
        <legend className="nx-label">Background</legend>
        <div className="flex flex-wrap gap-8">
          {BACKGROUNDS.map((colour) => (
            <button
              key={colour}
              type="button"
              onClick={() => setBackground(colour)}
              aria-label={`Background ${colour}`}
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
          Who can see it
        </label>
        <select id="audience" name="audience" className="nx-input" defaultValue="FOLLOWERS">
          {AUDIENCES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          className="nx-btn-primary"
          disabled={pending || text.trim().length === 0}
        >
          {pending ? 'Posting…' : 'Share to story'}
        </button>
      </div>
    </form>
  );
}
