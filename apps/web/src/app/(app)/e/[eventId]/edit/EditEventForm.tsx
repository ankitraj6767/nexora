'use client';

import { useEffect, useRef, useState } from 'react';
import type { EventView, EventVisibility } from '@/lib/types';
import { visibilityExplanation, visibilityLabel } from '@/lib/events';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { eventEditBase, sameEventEditBase } from '@/lib/event-update-receipt';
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
export function EditEventForm({ event, viewerId }: { event: EventView; viewerId: string }) {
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
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const lock = useRef(false),
    terminal = useRef(false),
    mounted = useRef(false),
    retired = useRef(false);
  const initialScope = useRef(JSON.stringify([viewerId, event.id, event.hostId]));
  const baseRef = useRef(eventEditBase(event));
  const activeViewer = useReactionViewer();
  if (
    activeViewer !== viewerId ||
    initialScope.current !== JSON.stringify([viewerId, event.id, event.hostId]) ||
    event.canManage !== true ||
    event.state !== 'SCHEDULED'
  )
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const base = baseRef.current;
  const staleBase = !sameEventEditBase(eventEditBase(event), base);
  const frozen = pending || unconfirmed || confirmed || staleBase;

  useEffect(() => {
    const start = toLocalInputValue(new Date(base.startsAt));
    const end = base.endsAt ? toLocalInputValue(new Date(base.endsAt)) : '';
    setStartsAt(start);
    setInitialStarts(start);
    setEndsAt(end);
    setInitialEnds(end);
    setReady(true);
  }, [base]);

  if (retired.current) return null;
  if (!ready) {
    return <div className="nx-card nx-skeleton h-96" aria-busy="true" />;
  }

  // A native date control can temporarily be empty while it is being edited. Validate the draft
  // before constructing an ISO payload, so clearing a field never throws during render.
  const startInstant = new Date(startsAt);
  const endInstant = endsAt === '' ? null : new Date(endsAt);
  const startChanged = startsAt !== initialStarts;
  const endChanged = endsAt !== initialEnds;
  const validTimes =
    Number.isFinite(startInstant.getTime()) &&
    toLocalInputValue(startInstant) === startsAt &&
    (endInstant === null ||
      (Number.isFinite(endInstant.getTime()) && toLocalInputValue(endInstant) === endsAt));
  // Input controls render whole minutes. Preserve an untouched endpoint's exact original instant,
  // including seconds, instead of silently moving it while another field changes.
  const exactStart = startChanged && validTimes ? startInstant.toISOString() : base.startsAt;
  const exactEnd = endChanged
    ? endInstant && validTimes
      ? endInstant.toISOString()
      : null
    : base.endsAt;
  const endsBeforeStart =
    validTimes && exactEnd !== null && Date.parse(exactEnd) <= Date.parse(exactStart);
  const missingUrl = online && onlineUrl.trim() === '';
  const relocate =
    online !== base.online ||
    (online && onlineUrl.trim() !== (base.onlineUrl ?? '')) ||
    locationName.trim() !== (base.locationName ?? '');
  const timesChanged = startChanged || endChanged;
  const venueChanged = locationName.trim() !== (base.locationName ?? '');

  const changes = {
    ...(title.trim() !== base.title ? { title: title.trim() } : {}),
    ...(description.trim() !== (base.description ?? '') ? { description: description.trim() } : {}),
    ...(visibility !== base.visibility ? { visibility } : {}),
    ...(timesChanged && validTimes
      ? {
          startsAt: exactStart,
          ...(exactEnd ? { endsAt: exactEnd } : {}),
          // The host's event zone changes only if a new start wall-clock was chosen.
          timezone: startChanged ? Intl.DateTimeFormat().resolvedOptions().timeZone : base.timezone,
        }
      : {}),
    ...(relocate
      ? {
          relocate: true,
          online,
          ...(online ? { onlineUrl: onlineUrl.trim() } : {}),
          ...(locationName.trim() ? { locationName: locationName.trim() } : {}),
          ...(!venueChanged && base.locationLat !== null ? { locationLat: base.locationLat } : {}),
          ...(!venueChanged && base.locationLon !== null ? { locationLon: base.locationLon } : {}),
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
        if (!submittable || frozen || lock.current || terminal.current || retired.current) return;
        lock.current = true;
        setPending(true);
        setError(null);
        void (async () => {
          try {
            const result = await updateEvent(
              { eventId: event.id, expectedViewerId: viewerId, expectedHostId: event.hostId, base },
              changes,
            );
            if (!mounted.current || retired.current) return;
            if (result.ok) {
              terminal.current = true;
              setConfirmed(true);
              try {
                window.location.assign(`/e/${event.id}`);
              } catch {
                /* Confirmed current event link remains available. */
              }
            } else if (result.unconfirmed) {
              terminal.current = true;
              setUnconfirmed(true);
              setError(t('events.form.updateUnconfirmed'));
            } else setError(result.error ?? t('events.form.saveError'));
          } catch {
            if (mounted.current && !retired.current) {
              terminal.current = true;
              setUnconfirmed(true);
              setError(t('events.form.updateUnconfirmed'));
            }
          } finally {
            lock.current = false;
            if (mounted.current && !retired.current) setPending(false);
          }
        })();
      }}
    >
      <fieldset disabled={frozen} className="space-y-16 border-0 p-0">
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
          <p className="nx-card p-16 text-2xs text-text-subtle">
            {t('events.form.communityLocked')}
          </p>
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
      </fieldset>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {!unconfirmed && staleBase && !confirmed ? (
        <p role="alert" className="text-sm text-danger">
          {t('events.form.updateUnconfirmed')}
        </p>
      ) : null}
      {unconfirmed || (staleBase && !confirmed) ? (
        <a
          href={`/e/${event.id}`}
          target="_blank"
          rel="noreferrer"
          className="nx-focusable text-sm underline"
        >
          {t('events.host.reviewCancellation')}
        </a>
      ) : null}
      {confirmed ? (
        <div role="status">
          <a href={`/e/${event.id}`} className="nx-btn-primary">
            {t('events.form.updatedOpen')}
          </a>
        </div>
      ) : null}
      <div className="flex gap-8">
        <button
          type="button"
          className="nx-btn-ghost"
          onClick={() => window.location.assign(`/e/${event.id}`)}
          disabled={frozen}
        >
          {t('common.cancel')}
        </button>
        <button type="submit" className="nx-btn-primary" disabled={!submittable || frozen}>
          <span aria-live="polite">
            {pending ? t('common.saving') : t('events.form.saveChanges')}
          </span>
        </button>
      </div>
    </form>
  );
}
