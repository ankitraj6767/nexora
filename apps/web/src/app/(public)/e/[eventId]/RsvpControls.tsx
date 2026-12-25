'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import type { EventView, RsvpStatus } from '@/lib/types';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { respondToEvent } from '@/app/(app)/events/event-actions';
import { authorizedEventJoinUrl, exactEventRsvpReceipt } from '@/lib/event-rsvp-receipt';
import { useReactionViewer } from '@/app/_post/reactions';

const CHOICES: { value: RsvpStatus; label: MessageKey; hint: MessageKey }[] = [
  { value: 'GOING', label: 'events.rsvp.going', hint: 'events.rsvp.goingHint' },
  { value: 'INTERESTED', label: 'events.rsvp.interested', hint: 'events.rsvp.interestedHint' },
  { value: 'NOT_GOING', label: 'events.rsvp.notGoing', hint: 'events.rsvp.notGoingHint' },
];

type RsvpOperation = { eventId: string; viewerId: string; href: string; status: RsvpStatus };

function sameEventOwner(
  scope: RsvpOperation,
  eventId: string,
  viewerId: string | undefined,
): boolean {
  return scope.eventId === eventId && scope.viewerId === viewerId;
}

function sameView(scope: RsvpOperation, eventId: string, viewerId: string | undefined): boolean {
  return (
    sameEventOwner(scope, eventId, viewerId) &&
    typeof window !== 'undefined' &&
    scope.href === window.location.href
  );
}

/**
 * The RSVP control.
 *
 * <h2>The answer is optimistic; the joining link is not</h2>
 * Which button looks selected updates immediately, because that is the user's own choice and a round trip to see
 * it register feels broken. The **joining link does not** — it is revealed by re-rendering from the server's
 * response, never by the client deciding that `GOING` means the link is now available.
 *
 * That split is deliberate and it is the whole reason this component holds the returned `EventView`. The link is
 * withheld server-side from anybody who has not committed, so a client that revealed it on the strength of its
 * own optimistic state would either show a link it does not have (rendering `undefined`) or, worse, keep showing
 * a stale one after the user changed their answer to "can't go". Neither is a display bug: an event's joining
 * link is the thing the audience rules exist to protect.
 *
 * <h2>Answering the same way twice is not an error</h2>
 * The server is idempotent here, so a double-tap is a no-op rather than a failure. The control still guards
 * against re-submitting while pending, because two in-flight answers can land out of order and the loser would
 * overwrite the winner.
 */
export function RsvpControls({ event, viewerId }: { event: EventView; viewerId: string }) {
  const t = useT();
  const activeOwner = useReactionViewer();
  const ownerMatches = activeOwner === viewerId;
  const [, startTransition] = useTransition();
  const [error, setError] = useState<{
    scope: RsvpOperation;
    source: EventView;
    message: string;
    blocked: boolean;
  } | null>(null);
  const [confirmed, setConfirmed] = useState<{
    scope: RsvpOperation;
    source: EventView;
    event: EventView;
  } | null>(null);
  const [pending, setPending] = useState<RsvpOperation | null>(null);
  const inFlight = useRef<RsvpOperation | null>(null);
  const retiredSource = useRef<EventView | null>(null);
  const latest = useRef({ event, viewerId, activeOwner });
  if (!ownerMatches || (latest.current.viewerId !== viewerId && latest.current.event === event)) {
    retiredSource.current = event;
  } else if (retiredSource.current !== event) {
    retiredSource.current = null;
  }
  const scopeReady = ownerMatches && retiredSource.current !== event;
  latest.current = { event, viewerId, activeOwner };

  // Do not revive an older projection if a previous object is encountered after a fresh read.
  if (
    confirmed &&
    (!scopeReady ||
      confirmed.source !== event ||
      !sameEventOwner(confirmed.scope, event.id, viewerId))
  )
    setConfirmed(null);
  if (
    error &&
    (!scopeReady || error.source !== event || !sameEventOwner(error.scope, event.id, viewerId))
  )
    setError(null);

  const confirmedHere =
    scopeReady &&
    confirmed &&
    sameEventOwner(confirmed.scope, event.id, viewerId) &&
    confirmed.source === event
      ? confirmed
      : null;
  const errorHere =
    scopeReady && error && sameEventOwner(error.scope, event.id, viewerId) && error.source === event
      ? error
      : null;
  const current = confirmedHere?.event ?? event;
  const isPending = scopeReady && pending !== null && sameEventOwner(pending, event.id, viewerId);
  const optimisticRsvp = scopeReady
    ? isPending
      ? pending?.status
      : current.viewerRsvp
    : undefined;
  // A private link is unavailable during any unsettled write and following any uncertain/denied
  // receipt. A fresh authorized event read (or exact eligible receipt) is the only recovery.
  const joinUrl = scopeReady && !isPending && !errorHere ? authorizedEventJoinUrl(current) : null;

  useEffect(
    () => () => {
      if (inFlight.current?.eventId === event.id && inFlight.current?.viewerId === viewerId)
        inFlight.current = null;
    },
    [event.id, viewerId],
  );

  function respond(status: RsvpStatus) {
    if (
      !scopeReady ||
      errorHere?.blocked ||
      inFlight.current?.eventId === event.id ||
      current.viewerRsvp === status
    )
      return;
    const operation = { eventId: event.id, viewerId, href: window.location.href, status };
    inFlight.current = operation;
    setPending(operation);
    setError(null);
    startTransition(async () => {
      const sameOwnerEvent = () =>
        inFlight.current === operation &&
        latest.current.viewerId === operation.viewerId &&
        latest.current.activeOwner === operation.viewerId &&
        retiredSource.current !== latest.current.event &&
        sameEventOwner(operation, latest.current.event.id, latest.current.viewerId);
      const stillCurrent = () =>
        sameOwnerEvent() && sameView(operation, latest.current.event.id, latest.current.viewerId);
      const uncertain = () => {
        if (sameOwnerEvent())
          setError({
            scope: operation,
            source: latest.current.event,
            blocked: true,
            message: t('events.rsvp.unconfirmed'),
          });
      };
      try {
        const result = await respondToEvent(
          operation.eventId,
          operation.status,
          operation.viewerId,
        );
        if (!stillCurrent()) {
          uncertain();
          return;
        }
        if (result.ok && exactEventRsvpReceipt(result.event, operation.eventId, operation.status)) {
          setConfirmed({ scope: operation, source: latest.current.event, event: result.event });
          return;
        }
        const blocked =
          result.ok ||
          result.code === 'EVENT_RSVP_UNCONFIRMED' ||
          result.code === 'EVENT_RSVP_SCOPE_CHANGED';
        setError({
          scope: operation,
          source: latest.current.event,
          blocked,
          message: blocked
            ? t('events.rsvp.unconfirmed')
            : (result.error ?? t('events.rsvp.saveError')),
        });
      } catch {
        uncertain();
      } finally {
        if (inFlight.current === operation) {
          inFlight.current = null;
          setPending(null);
        }
      }
    });
  }

  return (
    <div className="space-y-12">
      <div
        role="group"
        aria-label={t('events.rsvp.yourAnswer')}
        className="flex flex-wrap gap-8"
        aria-describedby="rsvp-hint"
      >
        {CHOICES.map((choice) => {
          const selected = optimisticRsvp === choice.value;
          return (
            <button
              key={choice.value}
              type="button"
              onClick={() => respond(choice.value)}
              disabled={isPending || !scopeReady || errorHere?.blocked === true}
              // aria-pressed rather than a radio group: these are three buttons that each perform a write, and
              // a radio group would imply the answer is not saved until something is submitted.
              aria-pressed={selected}
              title={t(choice.hint)}
              className={selected ? 'nx-btn-primary' : 'nx-btn-secondary'}
            >
              {t(choice.label)}
            </button>
          );
        })}
      </div>

      <p id="rsvp-hint" className="text-2xs text-text-subtle">
        {isPending
          ? t('events.rsvp.savingAnswer')
          : !scopeReady || errorHere?.blocked
            ? null
            : optimisticRsvp
              ? t(
                  CHOICES.find((choice) => choice.value === optimisticRsvp)?.hint ??
                    'events.rsvp.saved',
                )
              : t('events.rsvp.notAnswered')}
      </p>

      {/*
        The joining link, and the three states it has.

        Present: the viewer manages the event or has committed. Withheld: an online event they have not committed
        to — said in prose, because a gap where a link should be reads as missing data rather than as a rule
        working. Absent entirely: the event is not online, so there is nothing to say.
      */}
      {current.online ? (
        joinUrl ? (
          <p className="text-sm">
            <span className="text-text-muted">{t('events.rsvp.joiningLink')}</span>
            <a
              href={joinUrl}
              rel="noreferrer noopener"
              target="_blank"
              className="nx-focusable rounded-sm font-medium text-accent-text underline"
            >
              {joinUrl}
            </a>
          </p>
        ) : !isPending && !errorHere && scopeReady ? (
          <p className="text-xs text-text-muted">{t('events.rsvp.linkLater')}</p>
        ) : null
      ) : null}

      {errorHere || !scopeReady ? (
        <div role="alert" className="space-y-4 text-xs text-danger">
          <p>{errorHere?.message ?? t('events.rsvp.unconfirmed')}</p>
          <button
            type="button"
            className="nx-focusable underline"
            onClick={() => window.location.reload()}
          >
            {t('events.invite.reload')}
          </button>
        </div>
      ) : null}

      <p aria-live="polite" className="sr-only">
        {isPending
          ? t('events.rsvp.savingAnswer')
          : confirmedHere && !errorHere
            ? t('events.rsvp.saved')
            : ''}
      </p>
    </div>
  );
}
