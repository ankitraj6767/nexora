'use client';

import { useState, useTransition } from 'react';
import type { EventVisibility } from '@/lib/types';
import { visibilityExplanation, visibilityLabel } from '@/lib/events';
import { createEvent } from '../event-actions';

/** A community the caller may host in: an active, unbanned membership. Resolved by the page. */
export interface HostableCommunity {
  id: string;
  name: string;
  slug: string;
}

/**
 * `COMMUNITY` is offered only when the caller has somewhere to host it.
 *
 * The server refuses a `COMMUNITY` event without a `communityId`, and refuses a `communityId` with any other
 * visibility. So the radio appears only when the page found at least one hostable community, and the picker and
 * the id travel only with that visibility. Offering the radio to somebody in no communities would fail every
 * submission.
 */
const BASE_VISIBILITIES: EventVisibility[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
];

/**
 * How far ahead the date input allows. Mirrors the server's two-year horizon, which exists because a date two
 * years out is almost always a typo in the year.
 */
const HORIZON_DAYS = 730;

/**
 * Formats a `Date` for a `datetime-local` input, which wants local wall-clock time with no zone.
 *
 * `toISOString()` is deliberately not used: it converts to UTC, so a user east of Greenwich would see the
 * minimum date jump backwards by their offset and could then pick a time the server rejects as past.
 */
function toLocalInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * The event creation form.
 *
 * <h2>Times are entered as local wall-clock and sent as an instant, with the zone alongside</h2>
 * `datetime-local` gives "2026-09-04T19:00" with no offset, which is exactly what a host means when they type
 * 7pm. `new Date(value)` interprets that in the browser's zone and `toISOString()` turns it into the instant the
 * server stores, while `Intl.DateTimeFormat().resolvedOptions().timeZone` sends the zone that "7pm" was meant in
 * so the event can be *displayed* in it later.
 *
 * Both halves are needed and neither is redundant. The instant alone would be correct and unreadable — every
 * attendee would see it converted to their own zone, which for a physical venue is a number nobody can use. The
 * zone alone would be ambiguous across a DST boundary.
 *
 * <h2>Nothing is clamped client-side</h2>
 * `min`/`max` on the input are a courtesy; the server re-validates and refuses a past start with
 * `startsAt`/`IN_THE_PAST` rather than nudging it forwards. A silently corrected date is one somebody has
 * already told people about.
 *
 * <h2>An online event must carry a link</h2>
 * The server refuses `online: true` with a blank url, so the field becomes required the moment the box is
 * checked. Enforced here as well as there because the server's message names a field the user cannot see unless
 * the input is on screen.
 */
export function CreateEventForm({
  communities,
  initialCommunityId,
}: {
  communities: HostableCommunity[];
  initialCommunityId?: string;
}) {
  const visibilities: EventVisibility[] =
    communities.length > 0
      ? [...BASE_VISIBILITIES.slice(0, 4), 'COMMUNITY', 'PRIVATE']
      : BASE_VISIBILITIES;

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<EventVisibility>(
    initialCommunityId ? 'COMMUNITY' : 'PUBLIC',
  );
  const [communityId, setCommunityId] = useState(initialCommunityId ?? '');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [online, setOnline] = useState(false);
  const [onlineUrl, setOnlineUrl] = useState('');
  const [locationName, setLocationName] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const now = new Date();
  const min = toLocalInputValue(now);
  const max = toLocalInputValue(new Date(now.getTime() + HORIZON_DAYS * 24 * 60 * 60 * 1000));

  const endsBeforeStart =
    startsAt !== '' && endsAt !== '' && new Date(endsAt) <= new Date(startsAt);
  const missingUrl = online && onlineUrl.trim() === '';
  const missingCommunity = visibility === 'COMMUNITY' && communityId === '';
  const submittable =
    title.trim() !== '' && startsAt !== '' && !endsBeforeStart && !missingUrl && !missingCommunity;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (isPending || !submittable) {
          return;
        }
        setError(null);
        startTransition(async () => {
          // Redirects to the new event on success, so a returned result only ever means failure.
          const result = await createEvent({
            title,
            description,
            visibility,
            // Only with COMMUNITY: the server refuses a community id paired with any other visibility.
            ...(visibility === 'COMMUNITY' ? { communityId } : {}),
            startsAt: new Date(startsAt).toISOString(),
            ...(endsAt ? { endsAt: new Date(endsAt).toISOString() } : {}),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            online,
            onlineUrl,
            locationName,
          });
          setError(result.error ?? 'We could not create that event.');
        });
      }}
      className="space-y-16"
    >
      <div className="nx-card space-y-16 p-16">
        <div>
          <label htmlFor="event-title" className="nx-label">
            Name
          </label>
          <input
            id="event-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={160}
            required
            placeholder="Saturday morning ride"
            className="nx-input"
          />
        </div>

        <div>
          <label htmlFor="event-description" className="nx-label">
            Details (optional)
          </label>
          <textarea
            id="event-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={4}
            maxLength={5000}
            aria-describedby="event-description-hint"
            className="nx-input resize-none"
          />
          <p id="event-description-hint" className="mt-4 text-2xs text-text-subtle">
            Anybody who can see the event can read this.
          </p>
        </div>
      </div>

      <div className="nx-card space-y-16 p-16">
        <div>
          <label htmlFor="event-starts" className="nx-label">
            Starts
          </label>
          <input
            id="event-starts"
            type="datetime-local"
            value={startsAt}
            onChange={(event) => setStartsAt(event.target.value)}
            min={min}
            max={max}
            required
            aria-describedby="event-starts-hint"
            className="nx-input"
          />
          <p id="event-starts-hint" className="mt-4 text-2xs text-text-subtle">
            In your timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone}). Attendees see
            this time and the zone, not their own local time.
          </p>
        </div>

        <div>
          <label htmlFor="event-ends" className="nx-label">
            Ends (optional)
          </label>
          <input
            id="event-ends"
            type="datetime-local"
            value={endsAt}
            onChange={(event) => setEndsAt(event.target.value)}
            min={startsAt || min}
            max={max}
            aria-describedby={endsBeforeStart ? 'event-ends-error' : undefined}
            aria-invalid={endsBeforeStart || undefined}
            className="nx-input"
          />
          {endsBeforeStart ? (
            <p id="event-ends-error" role="alert" className="mt-4 text-2xs text-danger">
              The end has to be after the start.
            </p>
          ) : null}
        </div>
      </div>

      <div className="nx-card space-y-16 p-16">
        <label className="flex cursor-pointer items-start gap-8">
          <input
            type="checkbox"
            checked={online}
            onChange={(event) => setOnline(event.target.checked)}
            className="nx-focusable mt-2 size-16 shrink-0 rounded-sm accent-accent"
          />
          <span>
            <span className="block text-sm font-medium text-text">This event is online</span>
            <span className="block text-2xs text-text-muted">
              The joining link is shown only to people who say they are going, and to you.
            </span>
          </span>
        </label>

        {online ? (
          <div>
            <label htmlFor="event-url" className="nx-label">
              Joining link
            </label>
            <input
              id="event-url"
              type="url"
              value={onlineUrl}
              onChange={(event) => setOnlineUrl(event.target.value)}
              maxLength={500}
              required
              placeholder="https://meet.example.com/saturday-ride"
              aria-describedby="event-url-hint"
              className="nx-input"
            />
            <p id="event-url-hint" className="mt-4 text-2xs text-text-subtle">
              People who are only “interested” do not get this link — a link given to everybody who
              clicked a button is a link given to everybody.
            </p>
          </div>
        ) : null}

        <div>
          <label htmlFor="event-location" className="nx-label">
            {online ? 'Venue, if there is also one in person (optional)' : 'Where (optional)'}
          </label>
          <input
            id="event-location"
            value={locationName}
            onChange={(event) => setLocationName(event.target.value)}
            maxLength={200}
            placeholder="Cubbon Park, main gate"
            aria-describedby="event-location-hint"
            className="nx-input"
          />
          <p id="event-location-hint" className="mt-4 text-2xs text-text-subtle">
            A place name, not an exact address. Everybody who can see the event can read it.
          </p>
        </div>
      </div>

      <fieldset className="nx-card space-y-8 p-16">
        <legend className="nx-label">Who can see it</legend>
        {visibilities.map((option) => (
          <label
            key={option}
            className="flex cursor-pointer items-start gap-8 rounded-md border border-border p-12 transition-colors duration-fast hover:bg-surface-hover"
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
              <span className="block text-sm font-medium text-text">{visibilityLabel(option)}</span>
              <span className="block text-2xs text-text-muted">
                {visibilityExplanation(option)}
              </span>
            </span>
          </label>
        ))}

        {visibility === 'COMMUNITY' ? (
          <div className="pt-8">
            <label htmlFor="event-community" className="nx-label">
              Community
            </label>
            <select
              id="event-community"
              value={communityId}
              onChange={(event) => setCommunityId(event.target.value)}
              required
              aria-describedby="event-community-hint"
              className="nx-input"
            >
              <option value="">Choose a community</option>
              {communities.map((community) => (
                <option key={community.id} value={community.id}>
                  {community.name}
                </option>
              ))}
            </select>
            <p id="event-community-hint" className="mt-4 text-2xs text-text-subtle">
              Only communities you are a member of are listed.
            </p>
          </div>
        ) : null}
      </fieldset>

      <div className="flex items-center gap-8">
        <button type="submit" disabled={isPending || !submittable} className="nx-btn-primary">
          {isPending ? 'Creating…' : 'Create event'}
        </button>
        <p className="text-2xs text-text-subtle">
          You will be its host, and counted as going. Up to 20 events a day.
        </p>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </form>
  );
}
