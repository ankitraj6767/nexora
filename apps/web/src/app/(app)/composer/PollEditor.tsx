'use client';

import { useState } from 'react';
import { useT } from '@/i18n/client';

/**
 * The poll section of the composer. Its inputs are ordinary named fields of the composer's form, read by
 * `createPost` (`pollEnabled`, `pollQuestion`, `pollOption`×n, `pollDuration`, `pollMultiple`).
 *
 * Limits are the server's: 2 options minimum (`PollService.MIN_OPTIONS`), `pollOptionsMax` maximum (from
 * `/meta/config`, passed in), 120 characters an option, 300 for the question, and a duration between five
 * minutes and seven days (`PollEntity`). The durations offered sit inside that window, defaulting to the
 * server's own default of one day.
 */
const DURATIONS = [
  { seconds: 3600, label: 'composer.pollDurations.hour' },
  { seconds: 86400, label: 'composer.pollDurations.day' },
  { seconds: 259200, label: 'composer.pollDurations.threeDays' },
  { seconds: 604800, label: 'composer.pollDurations.week' },
] as const;

const MIN_OPTIONS = 2;

export function PollEditor({
  maxOptions,
  onDraftEdit,
  onRemove,
}: {
  maxOptions: number;
  onDraftEdit: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const [options, setOptions] = useState<string[]>(['', '']);
  // A successful action can reset uncontrolled fields before its receipt arrives. Any new
  // questions/choices belong to the editor until the parent explicitly resets this draft.
  const [question, setQuestion] = useState('');
  const [duration, setDuration] = useState('86400');
  const [multiple, setMultiple] = useState(false);
  const ceiling = Math.max(MIN_OPTIONS, maxOptions);

  return (
    <fieldset className="mt-12 space-y-8 rounded-md border border-border p-12">
      <legend className="px-4 text-sm font-semibold text-text">{t('composer.pollLegend')}</legend>
      <input type="hidden" name="pollEnabled" value="on" />
      <div>
        <label htmlFor="poll-question" className="nx-label">
          {t('composer.pollQuestion')}
        </label>
        <input
          id="poll-question"
          name="pollQuestion"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={300}
          className="nx-input"
        />
      </div>
      <ol className="space-y-8">
        {options.map((value, index) => (
          <li key={index} className="flex items-end gap-8">
            <div className="min-w-0 flex-1">
              <label htmlFor={`poll-option-${index}`} className="nx-label">
                {t('composer.pollOption', { n: index + 1 })}
              </label>
              <input
                id={`poll-option-${index}`}
                name="pollOption"
                value={value}
                maxLength={120}
                required={index < MIN_OPTIONS}
                onChange={(event) =>
                  setOptions((current) =>
                    current.map((option, position) =>
                      position === index ? event.target.value : option,
                    ),
                  )
                }
                className="nx-input"
              />
            </div>
            {options.length > MIN_OPTIONS ? (
              <button
                type="button"
                className="nx-btn-ghost px-8"
                aria-label={t('composer.pollRemoveOption', { n: index + 1 })}
                onClick={() => {
                  onDraftEdit();
                  setOptions((current) => current.filter((_, position) => position !== index));
                }}
              >
                <span aria-hidden="true">✕</span>
              </button>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-8">
        <button
          type="button"
          className="nx-btn-ghost px-8 py-4 text-sm"
          disabled={options.length >= ceiling}
          onClick={() => {
            onDraftEdit();
            setOptions((current) => [...current, '']);
          }}
        >
          {t('composer.pollAddOption')}
        </button>
        <span className="text-xs text-text-muted">{t('composer.pollLimit', { max: ceiling })}</span>
      </div>
      <div className="flex flex-wrap items-center gap-16">
        <div>
          <label htmlFor="poll-duration" className="nx-label">
            {t('composer.pollDuration')}
          </label>
          <select
            id="poll-duration"
            name="pollDuration"
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
            className="nx-input w-auto"
          >
            {DURATIONS.map((duration) => (
              <option key={duration.seconds} value={duration.seconds}>
                {t(duration.label)}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-8 text-sm text-text">
          <input
            type="checkbox"
            name="pollMultiple"
            checked={multiple}
            onChange={(event) => setMultiple(event.target.checked)}
            className="nx-focusable h-16 w-16 accent-accent"
          />
          {t('composer.pollMultiple')}
        </label>
      </div>
      <button
        type="button"
        className="nx-btn-ghost px-8 py-4 text-sm text-danger"
        onClick={onRemove}
      >
        {t('composer.removePoll')}
      </button>
    </fieldset>
  );
}
