'use client';

import { useEffect, useId, useState } from 'react';
import type { FeelingOption } from '@/lib/types';
import { feelingLabelKey } from '@/lib/feelings';
import { useT } from '@/i18n/client';

/**
 * The composer's optional extras: where the author is, how they feel, and when to publish.
 *
 * Each is a disclosure button (with `aria-expanded`) that opens its own small panel, so the composer stays one
 * text box until somebody asks for more. Every field posts with the form under the names `createPost` reads:
 * `locationName`, `locationLat`/`locationLon`, `feeling` and `scheduledFor`.
 *
 * <h2>Location</h2>
 * A place name is enough (`CreatePostRequest.location.name`). "Use my location" asks the browser once and
 * attaches coordinates rounded to three decimals here as well as on the server — about 110 m, a neighbourhood
 * rather than a doorstep. Nothing is sent until the post is.
 *
 * <h2>Feeling</h2>
 * A key from `GET /meta/feelings`, labelled from this app's own catalogue; the server's emoji is the glyph.
 *
 * <h2>Schedule</h2>
 * Scheduling is a creator-account permission. `GET /users/me` says whether this account holds it
 * (`canSchedulePosts`), and the option is not rendered when it does not — a button the server will refuse is not
 * an option. When the server does not say (an older API), it is offered and a refusal is explained (see
 * `createPost`). The browser turns the author's local date and time into an instant. A poll cannot be scheduled — the server refuses it — so the option is disabled while
 * one is attached, with the reason beside it.
 */
export function ComposerExtras({
  feelings,
  pollOpen,
  canSchedule,
  onSchedulingChange,
  onDraftEdit,
}: {
  feelings: FeelingOption[];
  pollOpen: boolean;
  /** False when the account may not schedule posts; the option is then not rendered at all. */
  canSchedule: boolean;
  onSchedulingChange: (scheduling: boolean) => void;
  onDraftEdit: () => void;
}) {
  const t = useT();
  const id = useId();
  const [locationOpen, setLocationOpen] = useState(false);
  const [place, setPlace] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [feelingOpen, setFeelingOpen] = useState(false);
  const [feeling, setFeeling] = useState('');
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [when, setWhen] = useState('');

  const scheduledIso =
    canSchedule && scheduleOpen && !pollOpen && when !== '' ? localToIso(when) : null;
  const scheduling = scheduledIso !== null;
  useEffect(() => onSchedulingChange(scheduling), [scheduling, onSchedulingChange]);

  function locate() {
    if (!('geolocation' in navigator)) {
      setGeoError(t('composer.locateUnsupported'));
      return;
    }
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        const next = {
          lat: Math.round(position.coords.latitude * 1000) / 1000,
          lon: Math.round(position.coords.longitude * 1000) / 1000,
        };
        if (next.lat !== coords?.lat || next.lon !== coords?.lon) onDraftEdit();
        setCoords(next);
      },
      () => {
        setLocating(false);
        setGeoError(t('composer.locateFailed'));
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 },
    );
  }

  const toggleClass = (active: boolean) =>
    `nx-btn-ghost px-8 py-4 text-sm ${active ? 'text-accent-text' : ''}`;

  return (
    <div className="mt-8 space-y-8">
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          className={toggleClass(locationOpen)}
          aria-expanded={locationOpen}
          aria-controls={`${id}-location`}
          onClick={() => {
            if (place.trim() || coords) onDraftEdit();
            setLocationOpen((open) => !open);
          }}
        >
          {t('composer.addLocation')}
        </button>
        {feelings.length > 0 ? (
          <button
            type="button"
            className={toggleClass(feelingOpen)}
            aria-expanded={feelingOpen}
            aria-controls={`${id}-feeling`}
            onClick={() => {
              if (feeling) onDraftEdit();
              setFeelingOpen((open) => !open);
            }}
          >
            {t('composer.addFeeling')}
          </button>
        ) : null}
        {canSchedule ? (
          <>
            <button
              type="button"
              className={toggleClass(scheduleOpen)}
              aria-expanded={scheduleOpen}
              aria-controls={`${id}-schedule`}
              onClick={() => {
                if (when) onDraftEdit();
                setScheduleOpen((open) => !open);
              }}
              disabled={pollOpen}
              aria-describedby={pollOpen ? `${id}-schedule-poll` : undefined}
            >
              {t('composer.schedule')}
            </button>
            {pollOpen ? (
              <span id={`${id}-schedule-poll`} className="text-2xs text-text-subtle">
                {t('composer.scheduleNoPoll')}
              </span>
            ) : null}
          </>
        ) : null}
      </div>

      {locationOpen ? (
        <div id={`${id}-location`} className="rounded-md border border-border p-12">
          <label htmlFor={`${id}-place`} className="nx-label">
            {t('composer.location')}
          </label>
          <div className="flex flex-wrap items-center gap-8">
            <input
              id={`${id}-place`}
              type="text"
              name="locationName"
              value={place}
              onChange={(event) => setPlace(event.target.value)}
              maxLength={160}
              placeholder={t('composer.locationPlaceholder')}
              className="nx-input min-w-0 flex-1"
            />
            <button
              type="button"
              className="nx-btn-secondary px-12 text-xs"
              onClick={locate}
              disabled={locating}
            >
              <span aria-live="polite">
                {locating ? t('composer.locating') : t('composer.useMyLocation')}
              </span>
            </button>
          </div>
          {coords ? (
            <p className="mt-8 flex flex-wrap items-center gap-8 text-xs text-text-muted">
              <span>{t('composer.coordsAttached')}</span>
              <button
                type="button"
                className="nx-btn-ghost min-h-0 px-8 py-2 text-xs"
                onClick={() => {
                  onDraftEdit();
                  setCoords(null);
                }}
              >
                {t('common.remove')}
              </button>
              <input type="hidden" name="locationLat" value={coords.lat} />
              <input type="hidden" name="locationLon" value={coords.lon} />
            </p>
          ) : null}
          {geoError ? (
            <p role="alert" className="mt-8 text-xs text-danger">
              {geoError}
            </p>
          ) : null}
        </div>
      ) : null}

      {feelingOpen && feelings.length > 0 ? (
        <div id={`${id}-feeling`} className="rounded-md border border-border p-12">
          <label htmlFor={`${id}-feeling-select`} className="nx-label">
            {t('composer.feeling')}
          </label>
          <select
            id={`${id}-feeling-select`}
            name="feeling"
            value={feeling}
            onChange={(event) => setFeeling(event.target.value)}
            className="nx-input"
          >
            <option value="">{t('composer.noFeeling')}</option>
            {feelings.map((option) => {
              const label = feelingLabelKey(option.key);
              return label ? (
                <option key={option.key} value={option.key}>
                  {option.emoji} {t(label)}
                </option>
              ) : null;
            })}
          </select>
        </div>
      ) : null}

      {canSchedule && scheduleOpen && !pollOpen ? (
        <div id={`${id}-schedule`} className="rounded-md border border-border p-12">
          <label htmlFor={`${id}-when`} className="nx-label">
            {t('composer.scheduleWhen')}
          </label>
          <input
            id={`${id}-when`}
            type="datetime-local"
            data-draft-edit
            value={when}
            min={toLocalInput(new Date(Date.now() + 5 * 60_000))}
            max={toLocalInput(new Date(Date.now() + 90 * 86_400_000))}
            onChange={(event) => setWhen(event.target.value)}
            className="nx-input w-auto"
            aria-describedby={`${id}-when-hint`}
          />
          <p id={`${id}-when-hint`} className="mt-4 text-xs text-text-muted">
            {t('composer.scheduleHint')}
          </p>
          {scheduledIso ? <input type="hidden" name="scheduledFor" value={scheduledIso} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/** `2025-03-01T18:30` in the browser's own zone → an ISO instant, or null for an unparseable value. */
function localToIso(value: string): string | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A Date as a `datetime-local` value, in the browser's own zone. */
function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
