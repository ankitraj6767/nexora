'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { EventView, EventVisibility } from '@/lib/types';
import { visibilityExplanation, visibilityLabel } from '@/lib/events';
import { useT } from '@/i18n/client';
import { updateEvent } from '../../../events/event-actions';

const VISIBILITIES: EventVisibility[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
];

/**
 * An event created in a community keeps its community for life (the column is not updatable), so it can move
 * back to `COMMUNITY` after being widened. An event with no community cannot gain one here.
 */
const COMMUNITY_EVENT_VISIBILITIES: EventVisibility[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'COMMUNITY',
  'PRIVATE',
];

function toLocalInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * Edits an event. Only what changed is sent.
 *
 * <h2>`relocate` is sent exactly when a venue field changed</h2>
 * The server ignores every venue field without it — so a form that forgot the flag would answer 200 and change
 * nothing. It is derived here from a comparison with the loaded values, never always-on: always sending it
 * would turn "I only fixed a typo in the title" into "clear the venue" whenever a field happened to be blank.
 *
 * <h2>Times are shown after mount</h2>
 * `datetime-local` wants wall-clock time in the editor's zone, and the server render runs in the server's zone.
 * Rendering the values on the server would show the wrong hour and then jump on hydration.
 */
export function EditEventForm({ event }: { event: EventView }) {
  const router = useRouter();
  const t = useT();
  const [ready, setReady] = useState(false);
  const [title, setTitle] = useState(event.title);
  const [description, setDescription] = useState(event.description ?? '');
  const [visibility, setVisibility] = useState<EventVisibility>(event.visibility);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [initialStarts, setInitialStarts] = useState('');
  const [initialEnds, setInitialEnds] = useState('');
  const [online, setOnline] = useState(event.online);
  const [onlineUrl, setOnlineUrl] = useState(event.onlineUrl ?? '');
  const [locationName, setLocationName] = useState(event.locationName ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const start = toLocalInputValue(new Date(event.startsAt));
    const end = event.endsAt ? toLocalInputValue(new Date(event.endsAt)) : '';
    setStartsAt(start);
    setInitialStarts(start);
    setEndsAt(end);
    setInitialEnds(end);
    setReady(true);
  }, [event.startsAt, event.endsAt]);

  if (!ready) {
    return <div className="nx-card nx-skeleton h-96" aria-busy="true" />;
  }

  // A native date control can temporarily be empty while it is being edited. Validate the draft
  // before constructing an ISO payload, so clearing a field never throws during render.
  const startInstant = new Date(startsAt);
  const endInstant = endsAt === '' ? null : new Date(endsAt);
  const validTimes =
    Number.isFinite(startInstant.getTime()) &&
    (endInstant === null || Number.isFinite(endInstant.getTime()));
  const endsBeforeStart = validTimes && endInstant !== null && endInstant <= startInstant;
  const missingUrl = online && onlineUrl.trim() === '';
  const relocate =
    online !== event.online ||
    onlineUrl.trim() !== (event.onlineUrl ?? '') ||
    locationName.trim() !== (event.locationName ?? '');
  const timesChanged = startsAt !== initialStarts || endsAt !== initialEnds;

  const changes = {
    ...(title.trim() !== event.title ? { title: title.trim() } : {}),
    ...(description.trim() !== (event.description ?? '')
      ? { description: description.trim() }
      : {}),
    ...(visibility !== event.visibility ? { visibility } : {}),
    ...(timesChanged && validTimes
      ? {
          startsAt: startInstant.toISOString(),
          ...(endInstant ? { endsAt: endInstant.toISOString() } : {}),
          // New wall-clock times were typed in this browser's zone, so that is the zone they mean.
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }
      : {}),
    ...(relocate
      ? {
          relocate: true,
          online,
          ...(online ? { onlineUrl: onlineUrl.trim() } : {}),
          ...(locationName.trim() ? { locationName: locationName.trim() } : {}),
        }
      : {}),
  };
  const dirty = Object.keys(changes).length > 0;
  const submittable = dirty && title.trim() !== '' && validTimes && !endsBeforeStart && !missingUrl;

  return (
    <form
      className="space-y-16"
      onSubmit={(submitEvent) => {
        submitEvent.preventDefault();
        if (!submittable || pending) {
          return;
        }
        setError(null);
        startTransition(async () => {
          const result = await updateEvent(event.id, changes);
          if (!result.ok) {
            setError(result.error ?? t('events.form.saveError'));
            return;
          }
          router.push(`/e/${event.id}`);
          router.refresh();
        });
      }}
    >
      <div className="nx-card space-y-16 p-16">
        <div>
          <label htmlFor="edit-title" className="nx-label">
            {t('events.form.name')}
          </label>
          <input
            id="edit-title"
            value={title}
            onChange={(change) => setTitle(change.target.value)}
            maxLength={160}
            required
            className="nx-input"
          />
        </div>
        <div>
          <label htmlFor="edit-description" className="nx-label">
            {t('events.form.detailsLabel')}
          </label>
          <textarea
            id="edit-description"
            value={description}
            onChange={(change) => setDescription(change.target.value)}
            rows={4}
            maxLength={5000}
            className="nx-input resize-none"
          />
        </div>
      </div>

      <div className="nx-card space-y-16 p-16">
        <div>
          <label htmlFor="edit-starts" className="nx-label">
            {t('events.form.starts')}
          </label>
          <input
            id="edit-starts"
            type="datetime-local"
            value={startsAt}
            onChange={(change) => setStartsAt(change.target.value)}
            required
            className="nx-input"
            aria-describedby="edit-starts-hint"
          />
          <p id="edit-starts-hint" className="mt-4 text-2xs text-text-subtle">
            {t('events.form.editStartsHint', {
              zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              eventZone: event.timezone,
            })}
          </p>
        </div>
        <div>
          <label htmlFor="edit-ends" className="nx-label">
            {t('events.form.ends')}
          </label>
          <input
            id="edit-ends"
            type="datetime-local"
            value={endsAt}
            onChange={(change) => setEndsAt(change.target.value)}
            min={startsAt}
            aria-invalid={endsBeforeStart || undefined}
            className="nx-input"
          />
          {endsBeforeStart ? (
            <p role="alert" className="mt-4 text-2xs text-danger">
              {t('events.form.endsBeforeStart')}
            </p>
          ) : null}
        </div>
      </div>

      <div className="nx-card space-y-16 p-16">
        <label className="flex cursor-pointer items-start gap-8">
          <input
            type="checkbox"
            checked={online}
            onChange={(change) => setOnline(change.target.checked)}
            className="nx-focusable mt-2 size-16 shrink-0 rounded-sm accent-accent"
          />
          <span className="text-sm font-medium text-text">{t('events.form.online')}</span>
        </label>
        {online ? (
          <div>
            <label htmlFor="edit-url" className="nx-label">
              {t('events.form.joiningLink')}
            </label>
            <input
              id="edit-url"
              type="url"
              value={onlineUrl}
              onChange={(change) => setOnlineUrl(change.target.value)}
              maxLength={500}
              required
              className="nx-input"
            />
          </div>
        ) : null}
        <div>
          <label htmlFor="edit-location" className="nx-label">
            {t('events.form.where')}
          </label>
          <input
            id="edit-location"
            value={locationName}
            onChange={(change) => setLocationName(change.target.value)}
            maxLength={200}
            className="nx-input"
          />
        </div>
      </div>

      {event.visibility === 'COMMUNITY' ? (
        <p className="nx-card p-16 text-2xs text-text-subtle">{t('events.form.communityLocked')}</p>
      ) : (
        <fieldset className="nx-card space-y-8 p-16">
          <legend className="nx-label">{t('events.form.whoCanSee')}</legend>
          {(event.communityId ? COMMUNITY_EVENT_VISIBILITIES : VISIBILITIES).map((option) => (
            <label
              key={option}
              className="flex cursor-pointer items-start gap-8 rounded-md border border-border p-12 hover:bg-surface-hover"
            >
              <input
                type="radio"
                name="visibility"
                value={option}
                checked={visibility === option}
                onChange={() => setVisibility(option)}
                className="nx-focusable mt-2 size-16 shrink-0 accent-accent"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-text">
                  {visibilityLabel(option)}
                </span>
                <span className="block text-2xs text-text-muted">
                  {visibilityExplanation(option)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-8">
        <button
          type="button"
          className="nx-btn-ghost"
          onClick={() => router.push(`/e/${event.id}`)}
          disabled={pending}
        >
          {t('common.cancel')}
        </button>
        <button type="submit" className="nx-btn-primary" disabled={!submittable || pending}>
          <span aria-live="polite">
            {pending ? t('common.saving') : t('events.form.saveChanges')}
          </span>
        </button>
      </div>
    </form>
  );
}
